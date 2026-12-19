// Cálculos deterministas del mes: días trabajados, estimación, checklist, cierre e inconsistencias.
// No usa IA ni calcula descuentos legales (AFP, salud, impuestos): es un indicador operativo.
import {workMilliseconds,type EventKind} from '@/modules/attendance/domain';

export type CompanySettings={overtime_surcharge_percent:number;workdays:number[];excessive_day_minutes:number;close_day:number};
export const defaultSettings:CompanySettings={overtime_surcharge_percent:50,workdays:[1,2,3,4,5],excessive_day_minutes:720,close_day:25};
export function settingsFrom(raw:unknown):CompanySettings{
 const v=(raw&&typeof raw==='object'?raw:{}) as Record<string,unknown>,n=(x:unknown,min:number,max:number,d:number)=>typeof x==='number'&&x>=min&&x<=max?x:d;
 const days=Array.isArray(v.workdays)?v.workdays.map(Number).filter(d=>Number.isInteger(d)&&d>=1&&d<=7):[];
 return {overtime_surcharge_percent:n(v.overtime_surcharge_percent,0,200,50),workdays:days.length?[...new Set(days)].sort():defaultSettings.workdays,excessive_day_minutes:n(v.excessive_day_minutes,60,1440,720),close_day:n(v.close_day,1,31,25)};
}

export type Session={id:string;employee_id:string;state:string;started_at:string;ended_at:string|null};
export type Event={session_id:string;event_type:EventKind;timestamp_server:string;sync_status:string;alerts:string[]};
export type Contract={employee_id:string;job_title:string;starts_on:string;ends_on:string|null;base_salary:number;weekly_minutes:number;contract_type:string};
export type Novelty={id:string;employee_id:string;kind:string;status:string;occurs_on:string;ends_on:string|null;requested_amount:number;approved_amount:number;paid_amount:number;requested_minutes:number;approved_minutes:number;reimbursement_channel:string;description:string};
export type PayrollItem={id:string;employee_id:string;kind:string;amount:number;description:string;voided_at:string|null};
export type DayStatus='COMPLETE'|'INCOMPLETE'|'OPEN'|'NOT_REGISTERED'|'LEAVE'|'NON_WORKDAY'|'FUTURE';
export type Day={date:string;weekday:number;status:DayStatus;firstIn:string|null;lastOut:string|null;workedMinutes:number;sessions:number;adminEntry:boolean;offline:boolean};

export const dayLabels:Record<DayStatus,string>={COMPLETE:'Completo',INCOMPLETE:'Incompleto',OPEN:'En curso',NOT_REGISTERED:'No registrado',LEAVE:'Permiso o ausencia',NON_WORKDAY:'Día no laboral',FUTURE:'Pendiente'};
const fmtCache=new Map<string,Intl.DateTimeFormat>();
function fmt(tz:string,kind:'date'|'time'){const key=tz+kind;let f=fmtCache.get(key);if(!f){f=kind==='date'?new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}):new Intl.DateTimeFormat('es-CL',{timeZone:tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});fmtCache.set(key,f);}return f;}
export const localDate=(iso:string|number|Date,tz:string)=>fmt(tz,'date').format(new Date(iso));
export const localTime=(iso:string,tz:string)=>fmt(tz,'time').format(new Date(iso));
export const isMonth=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export function monthDates(month:string){const [y,m]=month.split('-').map(Number),count=new Date(Date.UTC(y,m,0)).getUTCDate();return Array.from({length:count},(_,i)=>`${month}-${String(i+1).padStart(2,'0')}`);}
/** ISO weekday 1=lunes … 7=domingo. */
export const weekday=(date:string)=>((new Date(`${date}T12:00:00Z`).getUTCDay()+6)%7)+1;
/** Ventana UTC amplia que contiene todo el mes local en cualquier zona horaria. */
export function monthWindow(month:string){const start=new Date(`${month}-01T00:00:00Z`),end=new Date(start);end.setUTCMonth(end.getUTCMonth()+1);return {from:new Date(start.getTime()-36e5*30).toISOString(),to:new Date(end.getTime()+36e5*30).toISOString(),start:`${month}-01`,end:end.toISOString().slice(0,10)};}
export const shiftMonth=(month:string,delta:number)=>{const d=new Date(`${month}-01T00:00:00Z`);d.setUTCMonth(d.getUTCMonth()+delta);return d.toISOString().slice(0,7);};

function leaveDates(novelties:Novelty[]){const set=new Set<string>();for(const n of novelties){if(!['LEAVE','ABSENCE'].includes(n.kind)||!['APPROVED','PARTIALLY_APPROVED'].includes(n.status))continue;const end=n.ends_on??n.occurs_on;for(let d=new Date(`${n.occurs_on}T12:00:00Z`);d.toISOString().slice(0,10)<=end;d.setUTCDate(d.getUTCDate()+1))set.add(d.toISOString().slice(0,10));}return set;}

export function buildDays({month,tz,today,now,sessions,events,workdays,novelties=[]}:{month:string;tz:string;today:string;now:number;sessions:Session[];events:Event[];workdays:number[];novelties?:Novelty[]}):Day[]{
 const bySession=new Map<string,Event[]>();for(const e of events){const list=bySession.get(e.session_id)??[];list.push(e);bySession.set(e.session_id,list);}
 const byDate=new Map<string,Session[]>();for(const s of sessions){const d=localDate(s.started_at,tz);const list=byDate.get(d)??[];list.push(s);byDate.set(d,list);}
 const leaves=leaveDates(novelties);
 return monthDates(month).map(date=>{
  const wd=weekday(date),list=(byDate.get(date)??[]).sort((a,b)=>a.started_at.localeCompare(b.started_at));
  if(!list.length){const status:DayStatus=leaves.has(date)?'LEAVE':date>=today?'FUTURE':workdays.includes(wd)?'NOT_REGISTERED':'NON_WORKDAY';return {date,weekday:wd,status,firstIn:null,lastOut:null,workedMinutes:0,sessions:0,adminEntry:false,offline:false};}
  let worked=0,open=false,admin=false,offline=false,lastOut:string|null=null;
  for(const s of list){const ev=(bySession.get(s.id)??[]).sort((a,b)=>a.timestamp_server.localeCompare(b.timestamp_server));
   const finished=s.state==='FINISHED';if(!finished)open=true;
   worked+=workMilliseconds(ev.length?ev:[{event_type:'CLOCK_IN',timestamp_server:s.started_at}],finished?0:(localDate(s.started_at,tz)===today?now:Date.parse(s.started_at)));
   if(ev.some(e=>e.sync_status==='ADMIN_ENTRY'))admin=true;if(ev.some(e=>e.sync_status==='OFFLINE_REVIEW'))offline=true;
   const out=ev.filter(e=>e.event_type==='CLOCK_OUT').at(-1)?.timestamp_server??s.ended_at;if(out)lastOut=out;}
  const status:DayStatus=open?(date<today?'INCOMPLETE':'OPEN'):'COMPLETE';
  return {date,weekday:wd,status,firstIn:list[0].started_at,lastOut:open?null:lastOut,workedMinutes:Math.round(worked/60000),sessions:list.length,adminEntry:admin,offline};
 });
}
export function summarizeDays(days:Day[]){
 const worked=days.filter(d=>d.sessions>0);
 return {daysWorked:worked.length,workedMinutes:worked.reduce((a,d)=>a+d.workedMinutes,0),incompleteDays:days.filter(d=>d.status==='INCOMPLETE').length,missingDays:days.filter(d=>d.status==='NOT_REGISTERED').length,leaveDays:days.filter(d=>d.status==='LEAVE').length,expectedDays:days.filter(d=>d.status!=='NON_WORKDAY').length};
}
export function contractFor(contracts:Contract[],employee:string,month:string){
 const {start,end}=monthWindow(month);
 return contracts.filter(c=>c.employee_id===employee&&c.starts_on<end&&(c.ends_on===null||c.ends_on>=start)).sort((a,b)=>b.starts_on.localeCompare(a.starts_on))[0]??null;
}
export const dailyExpectedMinutes=(contract:Contract|null,settings:CompanySettings)=>contract?Math.round(contract.weekly_minutes/settings.workdays.length):480;
export function detectedOvertime(days:Day[],contract:Contract|null,settings:CompanySettings){const expected=dailyExpectedMinutes(contract,settings);return new Map(days.filter(d=>d.sessions>0).map(d=>[d.date,Math.max(0,d.workedMinutes-(settings.workdays.includes(d.weekday)?expected:0))]));}
/** Valor hora habitual en Chile: sueldo mensual / 30 × 28 / (horas semanales × 4). */
export const hourlyValue=(contract:Contract)=>contract.weekly_minutes>0?contract.base_salary*28/(30*(contract.weekly_minutes/60)*4):0;

export type Line={key:string;label:string;amount:number;detail?:string};
export type Estimate={lines:Line[];total:number;paidDays:number;overtimeMinutes:number;overtimeValue:number;hourly:number;directPayments:number;warnings:string[];contract:Contract|null};
const approved=(n:Novelty)=>['APPROVED','PARTIALLY_APPROVED','PAID','DEDUCTED'].includes(n.status);
export const sumItems=(items:PayrollItem[],kind:string)=>items.filter(i=>i.kind===kind&&!i.voided_at).reduce((a,i)=>a+Number(i.amount),0);
export function estimate({month,contract,novelties,items,settings}:{month:string;contract:Contract|null;novelties:Novelty[];items:PayrollItem[];settings:CompanySettings}):Estimate{
 const dates=monthDates(month),warnings:string[]=[];
 let paidDays=0,base=0,hourly=0;
 if(!contract)warnings.push('No hay contrato vigente con sueldo registrado para este mes.');
 else{const covered=dates.filter(d=>d>=contract.starts_on&&(contract.ends_on===null||d<=contract.ends_on)).length;
  const absent=new Set<string>();for(const n of novelties)if(n.kind==='ABSENCE'&&approved(n)){const end=n.ends_on??n.occurs_on;for(const d of dates)if(d>=n.occurs_on&&d<=end&&d>=contract.starts_on&&(contract.ends_on===null||d<=contract.ends_on))absent.add(d);}
  paidDays=Math.max(0,(covered===dates.length?30:Math.round(covered/dates.length*30))-absent.size);
  base=Math.round(Number(contract.base_salary)*paidDays/30);hourly=hourlyValue(contract);
  if(!contract.base_salary)warnings.push('El contrato vigente no tiene sueldo base configurado.');}
 const ot=novelties.filter(n=>n.kind==='OVERTIME'&&approved(n)).reduce((a,n)=>a+n.approved_minutes,0);
 const otValue=Math.round(hourly*(1+settings.overtime_surcharge_percent/100)*ot/60);
 const payroll=(kinds:string[])=>novelties.filter(n=>kinds.includes(n.kind)&&approved(n)&&n.reimbursement_channel==='PAYROLL').reduce((a,n)=>a+Number(n.approved_amount),0);
 const direct=novelties.filter(n=>['EXPENSE','REIMBURSEMENT','ALLOWANCE'].includes(n.kind)&&approved(n)&&n.reimbursement_channel==='DIRECT_PAYMENT').reduce((a,n)=>a+Number(n.approved_amount),0);
 const advances=novelties.filter(n=>n.kind==='ADVANCE'&&!['CANCELLED','REJECTED'].includes(n.status)).reduce((a,n)=>a+Number(n.paid_amount),0);
 const h=(m:number)=>`${Math.floor(m/60)} h ${m%60} min`;
 const lines:Line[]=[
  {key:'base',label:'Sueldo base',amount:base,detail:contract?`${paidDays} de 30 días`:'Sin contrato'},
  {key:'overtime',label:'Horas extra aprobadas',amount:otValue,detail:ot?`${h(ot)} con recargo ${settings.overtime_surcharge_percent}%`:undefined},
  {key:'bonus',label:'Bonos',amount:sumItems(items,'BONUS')},
  {key:'assignment',label:'Asignaciones',amount:sumItems(items,'ASSIGNMENT')},
  {key:'allowance',label:'Viáticos',amount:payroll(['ALLOWANCE'])},
  {key:'reimbursement',label:'Reembolsos',amount:payroll(['EXPENSE','REIMBURSEMENT'])},
  {key:'other_earning',label:'Otros haberes',amount:sumItems(items,'OTHER_EARNING')},
  {key:'advance',label:'Adelantos pagados',amount:-advances},
  {key:'discount',label:'Descuentos',amount:-sumItems(items,'DISCOUNT')},
  {key:'other_deduction',label:'Otros descuentos',amount:-sumItems(items,'OTHER_DEDUCTION')}
 ];
 return {lines,total:lines.reduce((a,l)=>a+l.amount,0),paidDays,overtimeMinutes:ot,overtimeValue:otValue,hourly,directPayments:direct,warnings,contract};
}
export const money=(value:number,currency='CLP')=>new Intl.NumberFormat('es-CL',{style:'currency',currency,maximumFractionDigits:0}).format(value);
/** Explicación determinista en lenguaje simple; nunca incluye datos de otras personas. */
export function explain(e:Estimate,currency='CLP'){
 const parts=e.lines.filter(l=>l.amount!==0).map(l=>`${l.label}: ${l.amount>0?'+':'−'}${money(Math.abs(l.amount),currency)}${l.detail?` (${l.detail})`:''}`);
 const out=['Tu estimación considera:',...parts,`Total estimado: ${money(e.total,currency)}.`];
 if(e.contract&&e.paidDays<30)out.push(`El sueldo base se calcula proporcional: ${e.paidDays} de 30 días, según la vigencia del contrato y ausencias aprobadas.`);
 if(e.overtimeMinutes)out.push(`Tu valor hora es ${money(Math.round(e.hourly),currency)}; con recargo, cada hora extra vale ${money(Math.round(e.overtimeValue*60/e.overtimeMinutes),currency)}. Solo cuentan las horas aprobadas por Administración.`);
 if(e.directPayments)out.push(`Además, ${money(e.directPayments,currency)} en gastos aprobados se pagan directamente y no se suman al sueldo.`);
 out.push('Solicitudes pendientes o rechazadas no se incluyen. Los adelantos se descuentan solo si ya fueron pagados.','No incluye cotizaciones previsionales, salud ni impuestos: la liquidación definitiva puede variar.');
 return out;
}

const pendingStatuses=['SUBMITTED','PENDING_REVIEW'];
export type CheckItem={key:string;label:string;state:'ok'|'warn'|'todo';detail?:string;href?:string};
export function checklist({summary,novelties,pendingCorrections,confirmed}:{summary:ReturnType<typeof summarizeDays>;novelties:Novelty[];pendingCorrections:number;confirmed:boolean}):CheckItem[]{
 const pending=(kinds:string[])=>novelties.filter(n=>kinds.includes(n.kind)&&pendingStatuses.includes(n.status)).length;
 const drafts=novelties.filter(n=>n.status==='DRAFT').length,ot=pending(['OVERTIME']),adv=pending(['ADVANCE']),reimb=pending(['EXPENSE','REIMBURSEMENT','ALLOWANCE']);
 return [
  {key:'days',label:summary.incompleteDays?`${summary.incompleteDays} jornada(s) sin salida`:'Jornadas completas',state:summary.incompleteDays?'warn':'ok',detail:summary.incompleteDays?'Pide a Administración registrar la salida o solicita una corrección.':`${summary.daysWorked} día(s) trabajados`,href:'jornada'},
  {key:'missing',label:summary.missingDays?`${summary.missingDays} día(s) hábil(es) sin registro`:'Asistencia revisada',state:summary.missingDays?'warn':'ok',detail:summary.missingDays?'Si trabajaste esos días, avisa a Administración para que los agregue.':undefined,href:'jornada'},
  {key:'corrections',label:pendingCorrections?`${pendingCorrections} corrección(es) en revisión`:'Sin correcciones pendientes',state:pendingCorrections?'warn':'ok',href:'jornada'},
  {key:'overtime',label:ot?`${ot} solicitud(es) de horas extra pendientes`:'Horas extra al día',state:ot?'warn':'ok',detail:ot?'Administración debe aprobarlas antes del cierre.':undefined,href:'horas-extra'},
  {key:'advances',label:adv?`${adv} adelanto(s) pendientes`:'Adelantos registrados',state:adv?'warn':'ok',href:'solicitudes'},
  {key:'reimbursements',label:reimb?`${reimb} reembolso(s) o gasto(s) pendientes`:'Reembolsos registrados',state:reimb?'warn':'ok',href:'solicitudes'},
  ...(drafts?[{key:'drafts',label:`${drafts} borrador(es) sin enviar`,state:'warn' as const,detail:'Envíalos o cancélalos para que Administración los vea.',href:'solicitudes'}]:[]),
  {key:'confirm',label:confirmed?'Mes confirmado':'Confirmar mi información',state:confirmed?'ok':'todo',detail:confirmed?undefined:'Revisa todo y presiona Confirmar mi mes.'}
 ];
}

export type EmployeeMonth={employee:{id:string;display_name:string;job_title:string;status:string;rut?:string|null};days:Day[];summary:ReturnType<typeof summarizeDays>;contract:Contract|null;estimate:Estimate;novelties:Novelty[];items:PayrollItem[];confirmedAt:string|null;pendingCorrections:number;sessions:Session[]};
export type ReadinessState='LISTO'|'REQUIERE_REVISION'|'INCOMPLETO';
export const readinessLabels:Record<ReadinessState,string>={LISTO:'Listo para cerrar',REQUIERE_REVISION:'Requiere revisión',INCOMPLETO:'Incompleto'};
export function readiness(rows:EmployeeMonth[]){
 const count=(f:(r:EmployeeMonth)=>number)=>rows.reduce((a,r)=>a+f(r),0),pend=(r:EmployeeMonth,kinds:string[])=>r.novelties.filter(n=>kinds.includes(n.kind)&&pendingStatuses.includes(n.status)).length;
 const pending={unconfirmed:rows.filter(r=>!r.confirmedAt).length,incompleteDays:count(r=>r.summary.incompleteDays),missingDays:count(r=>r.summary.missingDays),overtime:count(r=>pend(r,['OVERTIME'])),advances:count(r=>pend(r,['ADVANCE'])),unpaidAdvances:count(r=>r.novelties.filter(n=>n.kind==='ADVANCE'&&['APPROVED','PARTIALLY_APPROVED'].includes(n.status)&&n.paid_amount<n.approved_amount).length),reimbursements:count(r=>pend(r,['EXPENSE','REIMBURSEMENT','ALLOWANCE'])),otherRequests:count(r=>pend(r,['LEAVE','ABSENCE','OTHER'])),corrections:count(r=>r.pendingCorrections),noContract:rows.filter(r=>!r.contract||!r.contract.base_salary).length};
 const checks=rows.flatMap(r=>[!!r.confirmedAt,r.summary.incompleteDays===0,r.summary.missingDays===0,r.novelties.every(n=>!pendingStatuses.includes(n.status)),!!r.contract?.base_salary,r.pendingCorrections===0]);
 const score=checks.length?Math.round(100*checks.filter(Boolean).length/checks.length):100;
 const state:ReadinessState=score===100?'LISTO':score<70?'INCOMPLETO':'REQUIERE_REVISION';
 const labels:[keyof typeof pending,string][]=[['unconfirmed','trabajador(es) sin confirmar su mes'],['incompleteDays','jornada(s) incompleta(s)'],['missingDays','día(s) hábil(es) sin registro'],['overtime','solicitud(es) de horas extra sin aprobación'],['advances','adelanto(s) por revisar'],['unpaidAdvances','adelanto(s) aprobado(s) sin pago registrado'],['reimbursements','reembolso(s) o gasto(s) por revisar'],['otherRequests','permiso(s) u otra(s) solicitud(es) por revisar'],['corrections','corrección(es) de asistencia pendiente(s)'],['noContract','trabajador(es) sin contrato o sueldo']];
 return {score,state,pending,items:labels.filter(([k])=>pending[k]>0).map(([k,label])=>({key:k,count:pending[k],label:`${pending[k]} ${label}`})),total:count(r=>r.estimate.total)};
}

export type Issue={rule:string;severity:'high'|'medium'|'low';employee_id:string;date?:string;message:string};
export const ruleLabels:Record<string,string>={OPEN_SESSION:'Entrada sin salida',EXCESSIVE_DAY:'Jornada excesiva',DOUBLE_MARK:'Doble marcación',OVERTIME_WITHOUT_ATTENDANCE:'Hora extra sin asistencia',DUPLICATE_EXPENSE:'Gasto duplicado',DUPLICATE_ADVANCE:'Adelanto duplicado',NO_CONTRACT:'Contrato faltante',NO_SALARY:'Sin sueldo configurado',PERIOD_INCOMPLETE:'Período incompleto'};
export function inconsistencies(rows:EmployeeMonth[],settings:CompanySettings,tz:string):Issue[]{
 const out:Issue[]=[];const live=(n:Novelty)=>!['CANCELLED','REJECTED'].includes(n.status);
 for(const r of rows){const id=r.employee.id;
  for(const d of r.days){if(d.status==='INCOMPLETE')out.push({rule:'OPEN_SESSION',severity:'high',employee_id:id,date:d.date,message:`Entrada ${d.firstIn?localTime(d.firstIn,tz):''} sin salida registrada.`});
   if(d.workedMinutes>settings.excessive_day_minutes)out.push({rule:'EXCESSIVE_DAY',severity:'medium',employee_id:id,date:d.date,message:`${Math.floor(d.workedMinutes/60)} h ${d.workedMinutes%60} min trabajadas en el día.`});}
  const byDay=new Map<string,Session[]>();for(const s of r.sessions){const k=localDate(s.started_at,tz);byDay.set(k,[...(byDay.get(k)??[]),s]);}
  for(const [date,list] of byDay){const sorted=list.sort((a,b)=>a.started_at.localeCompare(b.started_at));for(let i=1;i<sorted.length;i++){const prev=sorted[i-1].ended_at;if(prev&&Date.parse(sorted[i].started_at)-Date.parse(prev)<5*60000)out.push({rule:'DOUBLE_MARK',severity:'low',employee_id:id,date,message:'Dos jornadas con menos de 5 minutos de diferencia.'});}}
  const worked=new Set(r.days.filter(d=>d.sessions>0).map(d=>d.date));
  for(const n of r.novelties.filter(n=>n.kind==='OVERTIME'&&live(n)&&!worked.has(n.occurs_on)))out.push({rule:'OVERTIME_WITHOUT_ATTENDANCE',severity:'medium',employee_id:id,date:n.occurs_on,message:'Solicitud de horas extra en un día sin asistencia registrada.'});
  const seen=new Map<string,number>();for(const n of r.novelties.filter(n=>['EXPENSE','REIMBURSEMENT','ALLOWANCE'].includes(n.kind)&&live(n))){const k=`${n.occurs_on}|${n.requested_amount}`;seen.set(k,(seen.get(k)??0)+1);}
  for(const [k,c] of seen)if(c>1)out.push({rule:'DUPLICATE_EXPENSE',severity:'medium',employee_id:id,date:k.split('|')[0],message:`${c} gastos con el mismo monto y fecha.`});
  const adv=new Map<number,number>();for(const n of r.novelties.filter(n=>n.kind==='ADVANCE'&&live(n)))adv.set(Number(n.requested_amount),(adv.get(Number(n.requested_amount))??0)+1);
  for(const [amount,c] of adv)if(c>1)out.push({rule:'DUPLICATE_ADVANCE',severity:'medium',employee_id:id,message:`${c} adelantos por ${money(amount)} en el mismo mes.`});
  if(!r.contract)out.push({rule:'NO_CONTRACT',severity:'high',employee_id:id,message:'No tiene contrato vigente registrado para este mes.'});
  else if(!r.contract.base_salary)out.push({rule:'NO_SALARY',severity:'high',employee_id:id,message:'El contrato vigente no tiene sueldo base.'});
  if(r.summary.missingDays)out.push({rule:'PERIOD_INCOMPLETE',severity:'low',employee_id:id,message:`${r.summary.missingDays} día(s) hábil(es) sin asistencia ni permiso.`});
 }
 const order={high:0,medium:1,low:2};return out.sort((a,b)=>order[a.severity]-order[b.severity]||(a.date??'').localeCompare(b.date??''));
}
