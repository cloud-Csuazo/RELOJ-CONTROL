import Link from 'next/link';
import {Clock3,CalendarCheck,Timer,Inbox,ListChecks,Wallet,Plus,Info} from 'lucide-react';
import type {companyContext} from '@/server/authorization';
import {Card} from './ui';
import {JourneyCard} from './attendance';
import {RecordForm} from './record-form';
import {Checklist,EstimateTable,MonthDays,MonthPicker,hours} from './month-view';
import {checklist,detectedOvertime,explain,isMonth,money} from '@/modules/payroll/domain';
import {loadMonth,todayIn} from '@/modules/payroll/queries';
import {confirmMonth} from '@/modules/payroll/actions';

type Context=Awaited<ReturnType<typeof companyContext>>;
const disclaimer='Este monto es una estimación y puede variar respecto de la liquidación definitiva. No incluye cotizaciones previsionales, salud ni impuestos.';
async function ownMonth(c:Context,requested?:string){
 const own=await c.client.from('employees').select('id,display_name,status').eq('company_id',c.company.id).eq('user_id',c.user.id).maybeSingle();
 if(own.error)throw new Error('EMPLOYEE_UNAVAILABLE');
 if(!own.data)return null;
 const month=isMonth(requested)?requested:todayIn(c.company.timezone).slice(0,7);
 const data=await loadMonth(c,month,{employeeId:own.data.id}),row=data.rows[0];
 if(!row)return null;
 const items=checklist({summary:row.summary,novelties:row.novelties,pendingCorrections:row.pendingCorrections,confirmed:!!row.confirmedAt});
 return {own:own.data,data,row,items,month};
}
function Unlinked(){return <Card><h2>Tu ficha laboral está pendiente</h2><p>Administración debe vincular tu cuenta a una ficha activa. Mientras tanto no podrás marcar ni ver tu mes.</p></Card>;}

export async function WorkerHome({c}:{c:Context}){
 const m=await ownMonth(c);if(!m)return <Unlinked/>;
 const base=`/empresas/${c.company.id}`,{row,items,data}=m;
 const today=row.days.find(d=>d.date===data.today);
 const pending=row.novelties.filter(n=>['DRAFT','SUBMITTED','PENDING_REVIEW'].includes(n.status)).length;
 const open=items.filter(i=>i.state!=='ok').length;
 const date=new Intl.DateTimeFormat('es-CL',{timeZone:c.company.timezone,weekday:'long',day:'numeric',month:'long'}).format(new Date());
 const stats:[typeof Clock3,string,string,string?][]= [
  [Clock3,'Horas hoy',hours(today?.workedMinutes??0)],
  [CalendarCheck,'Días trabajados del mes',String(row.summary.daysWorked),'jornada'],
  [Timer,'Horas extra aprobadas',hours(row.estimate.overtimeMinutes),'horas-extra'],
  [Inbox,'Solicitudes pendientes',String(pending),'solicitudes'],
  [ListChecks,'Estado del mes',row.confirmedAt?'Confirmado':open?`${open} por revisar`:'Listo para confirmar','mi-mes'],
  [Wallet,'Sueldo estimado',money(row.estimate.total,c.company.currency),'remuneracion']
 ];
 return <>
  <p className="today-line">{date.charAt(0).toUpperCase()+date.slice(1)}</p>
  <JourneyCard c={c} own={m.own}/>
  <div className="stat-grid">{stats.map(([Icon,label,value,href])=>{const body=<><Icon size={20}/><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong></>;return href?<Link key={label} href={`${base}/${href}`} className="stat">{body}</Link>:<div key={label} className="stat">{body}</div>;})}</div>
  <div className="quick-actions"><Link className="button secondary" href={`${base}/horas-extra#nueva`}><Plus size={18}/>Horas extra</Link><Link className="button secondary" href={`${base}/solicitudes#nueva`}><Plus size={18}/>Nueva solicitud</Link></div>
  <Card className="mt-6"><div className="card-head"><h2>Mi mes</h2><Link href={`${base}/mi-mes`} className="text-link">Ver todo</Link></div><Checklist items={items.filter(i=>i.state!=='ok').slice(0,4)} base={base}/>{!open&&<p className="muted">Todo está al día.</p>}</Card>
 </>;
}

export async function MyAttendance({c,month}:{c:Context;month?:string}){
 const m=await ownMonth(c,month);if(!m)return <Unlinked/>;
 const s=m.row.summary;
 return <Card className="mt-6"><div className="card-head"><h2>Mi mes día a día</h2></div><MonthPicker month={m.month}/>
  <div className="mini-stats"><span><strong>{s.daysWorked}</strong> días trabajados</span><span><strong>{hours(s.workedMinutes)}</strong> acumuladas</span><span className={s.incompleteDays?'warn':''}><strong>{s.incompleteDays}</strong> incompletas</span><span className={s.missingDays?'warn':''}><strong>{s.missingDays}</strong> sin registro</span></div>
  <MonthDays days={m.row.days} timezone={c.company.timezone}/>
  <p className="muted">¿Olvidaste marcar? Solicita una corrección en la marcación del día o avisa a Administración para que agregue la asistencia.</p></Card>;
}

export async function MyOvertimeSummary({c,month}:{c:Context;month?:string}){
 const m=await ownMonth(c,month);if(!m)return <Unlinked/>;
 const detected=[...detectedOvertime(m.row.days,m.row.contract,m.data.settings).values()].reduce((a,b)=>a+b,0);
 const ot=m.row.novelties.filter(n=>n.kind==='OVERTIME'),requested=ot.filter(n=>!['CANCELLED','REJECTED'].includes(n.status)).reduce((a,n)=>a+n.requested_minutes,0);
 return <Card><h2>Mis horas extra de {m.month}</h2><div className="mini-stats"><span><strong>{hours(requested)}</strong> solicitadas</span><span><strong>{hours(detected)}</strong> detectadas por asistencia</span><span><strong>{hours(m.row.estimate.overtimeMinutes)}</strong> aprobadas</span><span><strong>{money(m.row.estimate.overtimeValue,c.company.currency)}</strong> valor estimado</span></div><p className="muted"><Info size={14}/> Las horas detectadas son las que superan tu jornada diaria según tus marcaciones. Solo se pagan las horas que Administración aprueba.</p></Card>;
}

export async function MySalary({c,month}:{c:Context;month?:string}){
 const m=await ownMonth(c,month);if(!m)return <Unlinked/>;
 const e=m.row.estimate,currency=c.company.currency;
 return <><Card><MonthPicker month={m.month}/><p className="eyebrow">TOTAL ESTIMADO</p><p className="hero-amount">{money(e.total,currency)}</p>{m.data.period?.state==='CLOSED'&&<p className="notice success">Este mes ya fue cerrado por Administración.</p>}{e.warnings.map(w=><p key={w} className="notice">{w}</p>)}<EstimateTable estimate={e} currency={currency} summary={m.row.summary}/><p className="muted disclaimer">{disclaimer}</p>
  <details className="explain"><summary>Explícame este cálculo</summary><ul>{explain(e,currency).map(line=><li key={line}>{line}</li>)}</ul></details></Card>
  {e.directPayments>0&&<Card className="mt-6"><h3>Pagos directos aprobados</h3><p>{money(e.directPayments,currency)} en gastos o viáticos aprobados se pagan aparte y no forman parte del sueldo.</p></Card>}</>;
}

export async function MyMonth({c,month}:{c:Context;month?:string}){
 const m=await ownMonth(c,month);if(!m)return <Unlinked/>;
 const base=`/empresas/${c.company.id}`,closed=['CLOSED','PAID'].includes(m.data.period?.state??'');
 const confirmedAt=m.row.confirmedAt?new Intl.DateTimeFormat('es-CL',{timeZone:c.company.timezone,dateStyle:'long',timeStyle:'short'}).format(new Date(m.row.confirmedAt)):null;
 return <Card><MonthPicker month={m.month}/><p className="muted">Revisa que tu mes esté completo. Así Administración no tiene que preguntarte uno por uno antes del cierre.</p><Checklist items={m.items} base={base}/>
  <div className="confirm-box">{confirmedAt&&<p className="notice success">Confirmaste este mes el {confirmedAt}. Si algo cambia puedes volver a confirmar.</p>}
  {closed?<p className="notice">El mes está cerrado. Si encuentras un error, avisa a Administración.</p>:<RecordForm companyId={c.company.id} kind="month.confirm" operationAction={confirmMonth} showReason={false} extra={{month:m.month}} fields={[{name:'note',label:'Comentario para Administración (opcional)',type:'textarea',maxLength:500}]} label={confirmedAt?'Confirmar nuevamente':'Confirmar mi mes'}/>}
  <p className="muted">Qué sucede después: Administración revisa los pendientes, aprueba y cierra el mes. Verás el resultado en Mi sueldo.</p></div></Card>;
}
