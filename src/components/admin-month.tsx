import Link from 'next/link';
import {AlertTriangle,CheckCircle2,Download,UserX,Timer,Receipt,ClipboardCheck,Clock3} from 'lucide-react';
import type {companyContext} from '@/server/authorization';
import {permissionsFor} from '@/server/authorization';
import {Card,Badge} from './ui';
import {RecordForm} from './record-form';
import {EstimateTable,MonthPicker,hours} from './month-view';
import {inconsistencies,isMonth,localTime,money,readiness,readinessLabels,ruleLabels,shiftMonth} from '@/modules/payroll/domain';
import {loadMonth,todayIn} from '@/modules/payroll/queries';
import {savePayrollItem,setPeriodState,voidPayrollItem} from '@/modules/payroll/actions';
import {adminCloseSession,adminRecordAttendance} from '@/modules/attendance/actions';

type Context=Awaited<ReturnType<typeof companyContext>>;
const itemKinds:Record<string,string>={BONUS:'Bono',ASSIGNMENT:'Asignación',OTHER_EARNING:'Otro haber',DISCOUNT:'Descuento',OTHER_DEDUCTION:'Otro descuento'};
const periodLabels:Record<string,string>={OPEN:'Abierto',REVIEW:'En revisión',CLOSED:'Cerrado',PAID:'Pagado'};
const monthName=(month:string)=>{const t=new Intl.DateTimeFormat('es-CL',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${month}-01T12:00:00Z`));return t.charAt(0).toUpperCase()+t.slice(1);};
const pendingHref:Record<string,string>={unconfirmed:'',incompleteDays:'asistencia',missingDays:'asistencia',overtime:'horas-extra',advances:'solicitudes?kind=ADVANCE',unpaidAdvances:'solicitudes?kind=ADVANCE',reimbursements:'solicitudes',otherRequests:'solicitudes',corrections:'asistencia',noContract:'trabajadores'};

/** Panel "qué necesito hacer": prioriza tareas sobre gráficos. */
export async function AdminHome({c}:{c:Context}){
 const permissions=await permissionsFor(c),base=`/empresas/${c.company.id}`,payroll=permissions.has('payroll.manage');
 const today=todayIn(c.company.timezone),month=today.slice(0,7);
 const [m,corrections]=await Promise.all([loadMonth(c,month),c.client.from('attendance_corrections').select('id',{count:'exact',head:true}).eq('company_id',c.company.id).eq('status','REQUESTED')]);
 if(corrections.error)throw new Error('DASHBOARD_UNAVAILABLE');
 const workday=m.settings.workdays.includes(((new Date(`${today}T12:00:00Z`).getUTCDay()+6)%7)+1);
 const active=m.rows.filter(r=>r.employee.status==='active');
 const noEntry=workday?active.filter(r=>{const d=r.days.find(x=>x.date===today);return !d||d.sessions===0&&d.status!=='LEAVE';}):[];
 const incomplete=m.rows.flatMap(r=>r.days.filter(d=>d.status==='INCOMPLETE').map(d=>({name:r.employee.display_name,date:d.date})));
 const pend=(kinds:string[])=>m.rows.reduce((a,r)=>a+r.novelties.filter(n=>kinds.includes(n.kind)&&['SUBMITTED','PENDING_REVIEW'].includes(n.status)).length,0);
 const todo:[typeof UserX,number,string,string][]=[
  [UserX,noEntry.length,`trabajador(es) sin entrada hoy`,'asistencia'],
  [Clock3,incomplete.length,'jornada(s) incompleta(s) este mes','asistencia'],
  [Timer,pend(['OVERTIME']),'solicitud(es) de horas extra pendientes','horas-extra'],
  [Receipt,pend(['EXPENSE','REIMBURSEMENT','ALLOWANCE','ADVANCE']),'adelanto(s), gasto(s) o reembolso(s) sin revisar','solicitudes'],
  [ClipboardCheck,corrections.count??0,'corrección(es) de asistencia por revisar','asistencia']
 ];
 const r=readiness(m.rows),open=todo.filter(t=>t[1]>0);
 return <>
  <Card><span className="eyebrow">HOY</span><h2>Qué necesitas hacer</h2>
   {open.length?<ul className="todo-list">{open.map(([Icon,count,label,href])=><li key={label}><Icon size={20}/><span><strong>{count}</strong> {label}</span><Link className="check-link" href={`${base}/${href}`}>Revisar</Link></li>)}</ul>:<p className="notice success">No hay pendientes para hoy. ¡Todo en orden!</p>}
   {noEntry.length>0&&<details><summary>Ver quiénes no han marcado entrada</summary><p>{noEntry.map(x=>x.employee.display_name).join(' · ')}</p></details>}
  </Card>
  {payroll&&<Card className="mt-6 closing-teaser"><div><span className="eyebrow">CIERRE {monthName(month).toUpperCase()}</span><p className="score-line"><strong>{r.score}%</strong> listo <Badge>{readinessLabels[r.state]}</Badge></p><p>{r.items.length?`${r.items.reduce((a,i)=>a+i.count,0)} pendientes`:'Sin pendientes'} · Remuneración estimada <strong>{money(r.total,c.company.currency)}</strong></p></div><Link className="button" href={`${base}/remuneraciones`}>Ir al cierre</Link></Card>}
 </>;
}

/** Cierre Inteligente: preparación, pendientes, estimación por trabajador, conceptos y exportación. */
export async function Closing({c,month:requested}:{c:Context;month?:string}){
 const permissions=await permissionsFor(c);
 if(!permissions.has('payroll.manage'))return <Card><h2>Sin acceso</h2><p>Tu rol no permite revisar remuneraciones.</p></Card>;
 const month=isMonth(requested)?requested:todayIn(c.company.timezone).slice(0,7),base=`/empresas/${c.company.id}`,currency=c.company.currency;
 const m=await loadMonth(c,month),r=readiness(m.rows),issues=inconsistencies(m.rows,m.settings,m.tz);
 const state=m.period?.state??'OPEN',locked=['CLOSED','PAID'].includes(state),names=new Map(m.rows.map(x=>[x.employee.id,x.employee.display_name]));
 const employees=m.rows.map(x=>({value:x.employee.id,label:x.employee.display_name}));
 const stateForm=(action:string,label:string)=><RecordForm companyId={c.company.id} kind="period.state" operationAction={setPeriodState} extra={{month,action}} fields={[]} label={label}/>;
 return <>
  <Card className="closing-head"><div className="closing-top"><div><span className="eyebrow">CIERRE INTELIGENTE</span><h2>{monthName(month)}</h2><p><Badge>Período {periodLabels[state]}</Badge></p></div><MonthPicker month={month}/></div>
   <div className="closing-grid">
    <div className={`score score-${r.state.toLowerCase()}`}><span className="score-number">{r.score}%</span><span>Preparación</span><strong>{readinessLabels[r.state]}</strong></div>
    <div><h3>{r.items.length?'Pendientes':'Todo listo'}</h3>{r.items.length?<ul className="todo-list compact">{r.items.map(i=><li key={i.key}><AlertTriangle size={18}/><span>{i.label}</span>{pendingHref[i.key]&&<Link className="check-link" href={`${base}/${pendingHref[i.key]}`}>Resolver</Link>}</li>)}</ul>:<p className="notice success"><CheckCircle2 size={16}/> No quedan pendientes. Puedes cerrar el mes.</p>}</div>
    <div className="closing-total"><span className="eyebrow">REMUNERACIÓN ESTIMADA</span><strong>{money(r.total,currency)}</strong><span>{m.rows.length} trabajador(es)</span>
     <a className="button" href={`/api/payroll-export?company=${c.company.id}&month=${month}`}><Download size={18}/>Exportar remuneraciones</a></div>
   </div>
   <p className="muted">La preparación es un indicador operativo, no un cálculo financiero: mide confirmaciones, jornadas completas, solicitudes resueltas, contratos y correcciones.</p>
   <div className="period-actions">
    {!locked&&permissions.has('payroll.close')&&<details><summary>Cerrar {monthName(month)}</summary><p>Al cerrar se bloquean cambios del período y los adelantos pagados quedan descontados.{r.score<100&&` Aún hay pendientes (${r.score}% listo).`}</p>{stateForm('close','Cerrar período')}</details>}
    {state==='OPEN'&&<details><summary>Marcar en revisión</summary><p>Los trabajadores ya no podrán crear solicitudes para este mes; Administración sí.</p>{stateForm('review','Pasar a revisión')}</details>}
    {state==='REVIEW'&&<details><summary>Volver a abrir para trabajadores</summary>{stateForm('back_to_open','Abrir nuevamente')}</details>}
    {state==='CLOSED'&&permissions.has('payroll.close')&&<details><summary>Reabrir período</summary><p>Reabrir permite corregir. Los adelantos vuelven a quedar como pagados sin descontar. Queda auditado.</p>{stateForm('reopen','Reabrir período')}</details>}
    <Link className="text-link" href={`?month=${shiftMonth(month,-1)}`}>← Mes anterior</Link>
   </div>
  </Card>
  <Card className="mt-6"><h2>Trabajadores</h2><div className="employee-rows">
   <div className="employee-row head"><span>Trabajador</span><span>Días</span><span>Horas</span><span>Horas extra</span><span>Mes</span><span>Total estimado</span></div>
   {m.rows.map(x=><details key={x.employee.id} className="employee-detail-row"><summary className="employee-row"><span><strong>{x.employee.display_name}</strong><small>{x.contract?.job_title??x.employee.job_title}</small></span><span>{x.summary.daysWorked}</span><span>{hours(x.summary.workedMinutes)}</span><span>{hours(x.estimate.overtimeMinutes)}</span><span>{x.confirmedAt?<span className="pill pill-ok">Confirmado</span>:<span className="pill pill-warn">Sin confirmar</span>}</span><span className="amount">{money(x.estimate.total,currency)}</span></summary>
    <div className="employee-body"><div>{x.estimate.warnings.map(w=><p key={w} className="notice">{w}</p>)}<EstimateTable estimate={x.estimate} currency={currency}/></div>
     <div><h3>Conceptos del mes</h3>{x.items.length?<ul className="item-list">{x.items.map(i=><li key={i.id} className={i.voided_at?'voided':''}><span>{itemKinds[i.kind]} · {i.description}</span><strong>{money(i.amount,currency)}</strong>{i.voided_at?<small>Anulado</small>:!locked&&<details><summary>Anular</summary><RecordForm companyId={c.company.id} kind="item.void" id={i.id} operationAction={voidPayrollItem} fields={[]} label="Anular concepto"/></details>}</li>)}</ul>:<p className="muted">Sin bonos ni descuentos.</p>}
      {!locked&&<details><summary>+ Agregar bono o descuento</summary><RecordForm companyId={c.company.id} kind="item.create" operationAction={savePayrollItem} extra={{month,employee_id:x.employee.id}} fields={[{name:'item_kind',label:'Tipo',required:true,options:Object.entries(itemKinds).map(([value,label])=>({value,label}))},{name:'amount',label:'Monto (pesos enteros)',type:'number',required:true},{name:'description',label:'Descripción',required:true,maxLength:300}]} label="Agregar concepto"/></details>}
     </div></div>
   </details>)}
   {!m.rows.length&&<p>No hay trabajadores activos en este período.</p>}
  </div>
  {!locked&&employees.length>0&&<details><summary>+ Agregar concepto a cualquier trabajador</summary><RecordForm companyId={c.company.id} kind="item.create" operationAction={savePayrollItem} extra={{month}} fields={[{name:'employee_id',label:'Trabajador',required:true,options:employees},{name:'item_kind',label:'Tipo',required:true,options:Object.entries(itemKinds).map(([value,label])=>({value,label}))},{name:'amount',label:'Monto (pesos enteros)',type:'number',required:true},{name:'description',label:'Descripción',required:true,maxLength:300}]} label="Agregar concepto"/></details>}
  </Card>
  <Card className="mt-6"><h2>Inconsistencias detectadas</h2>{issues.length?<ul className="issue-list">{issues.slice(0,200).map((i,n)=><li key={n} className={`sev-${i.severity}`}><strong>{ruleLabels[i.rule]}</strong><span>{names.get(i.employee_id)}{i.date?` · ${i.date}`:''}</span><small>{i.message}</small></li>)}</ul>:<p className="notice success">No se detectaron inconsistencias.</p>}<p className="muted">Reglas automáticas: entrada sin salida, jornada excesiva, doble marcación, horas extra sin asistencia, gastos o adelantos duplicados, contrato o sueldo faltante y días sin registro.</p></Card>
 </>;
}

/** Herramientas de Administración en Asistencia: agregar jornada y registrar salidas olvidadas. */
export async function AdminAttendanceTools({c}:{c:Context}){
 const permissions=await permissionsFor(c);if(!permissions.has('attendance.review'))return null;
 const [employees,projects,open]=await Promise.all([c.client.from('employees').select('id,display_name').eq('company_id',c.company.id).eq('status','active').order('display_name').limit(1000),c.client.from('projects').select('id,name').eq('company_id',c.company.id).eq('status','active').order('name').limit(500),c.client.from('attendance_sessions').select('id,employee_id,state,started_at').eq('company_id',c.company.id).neq('state','FINISHED').order('started_at').limit(200)]);
 if(employees.error||projects.error||open.error)throw new Error('ATTENDANCE_UNAVAILABLE');
 const tz=c.company.timezone,today=todayIn(tz),name=(id:string)=>employees.data.find(e=>e.id===id)?.display_name??'Trabajador';
 const date=(iso:string)=>new Intl.DateTimeFormat('es-CL',{timeZone:tz,dateStyle:'medium'}).format(new Date(iso));
 return <Card className="mt-6"><div className="card-head"><h2>Gestión de asistencia</h2></div>
  <details className="primary-details"><summary>+ Agregar asistencia</summary><p className="muted">Úsalo cuando alguien olvidó marcar, no tuvo señal o la app falló. Queda marcado como registro administrativo y nunca reemplaza marcaciones existentes. Si la salida es menor que la entrada, se entiende que terminó al día siguiente.</p>
   <RecordForm companyId={c.company.id} kind="attendance.admin" operationAction={adminRecordAttendance} fields={[{name:'employee_id',label:'Trabajador',required:true,options:employees.data.map(e=>({value:e.id,label:e.display_name}))},{name:'date',label:'Fecha',type:'date',required:true,value:today},{name:'clock_in',label:'Entrada',type:'time',required:true},{name:'clock_out',label:'Salida',type:'time',required:true},{name:'break_start',label:'Inicio colación (opcional)',type:'time'},{name:'break_end',label:'Fin colación (opcional)',type:'time'},{name:'project_id',label:'Proyecto',options:[{value:'',label:'Sin proyecto'},...projects.data.map(p=>({value:p.id,label:p.name}))]},{name:'note',label:'Observación',maxLength:300}]} label="Agregar asistencia"/></details>
  <h3>Jornadas abiertas ({open.data.length})</h3>{open.data.length?<ul className="item-list">{open.data.map(s=><li key={s.id}><span><strong>{name(s.employee_id)}</strong> · entrada {date(s.started_at)} {localTime(s.started_at,tz)}{s.state==='BREAK'&&' · en colación'}</span><details><summary>Registrar salida</summary><RecordForm companyId={c.company.id} kind="attendance.close" id={s.id} operationAction={adminCloseSession} fields={[{name:'date',label:'Fecha de salida',type:'date',required:true,value:today},{name:'time',label:'Hora de salida',type:'time',required:true}]} label="Registrar salida"/></details></li>)}</ul>:<p className="muted">No hay jornadas abiertas.</p>}
 </Card>;
}
