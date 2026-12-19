import 'server-only';
import type {companyContext} from '@/server/authorization';
import {buildDays,summarizeDays,contractFor,estimate,localDate,monthWindow,settingsFrom,type Contract,type EmployeeMonth,type Event,type Novelty,type PayrollItem,type Session} from './domain';

type Context=Awaited<ReturnType<typeof companyContext>>;
type Result={data:unknown;error:unknown};
/** Supabase limita cada respuesta a 1000 filas: se pagina hasta el máximo indicado. */
async function all<T=Record<string,unknown>>(build:(from:number,to:number)=>PromiseLike<Result>,max=50000){
 const out:T[]=[];
 for(let from=0;from<max;from+=1000){const {data,error}=await build(from,from+999);if(error)throw new Error('MONTH_UNAVAILABLE');const rows=(data??[]) as T[];out.push(...rows);if(rows.length<1000)break;}
 return out;
}
const day=(v:unknown)=>v==null?null:String(v).slice(0,10);
export const todayIn=(timezone:string)=>localDate(Date.now(),timezone);

/** Carga y calcula el mes completo respetando RLS: un trabajador sólo recibe su propia información. */
export async function loadMonth(c:Context,month:string,options:{employeeId?:string}={}){
 const tz=c.company.timezone,{from,to,start,end}=monthWindow(month),company=c.company.id,one=options.employeeId;
 const {data:companyRow,error:companyError}=await c.client.from('companies').select('settings').eq('id',company).maybeSingle();
 if(companyError)throw new Error('MONTH_UNAVAILABLE');
 const settings=settingsFrom(companyRow?.settings);
 let employeesQuery=c.client.from('employees').select('id,display_name,job_title,status,user_id,ended_on').eq('company_id',company).or(`status.eq.active,ended_on.gte.${start}`).order('display_name');
 if(one)employeesQuery=employeesQuery.eq('id',one);
 const periodResult=await c.client.from('payroll_periods').select('id,state,month,closed_at,readiness_score,close_revision').eq('company_id',company).eq('month',start).maybeSingle();
 if(periodResult.error)throw new Error('MONTH_UNAVAILABLE');
 const period=periodResult.data as {id:string;state:string;month:string;closed_at:string|null;readiness_score:number|null;close_revision:number}|null;
 // eslint-disable-next-line @typescript-eslint/no-explicit-any -- los builders de Supabase tienen tipos demasiado profundos para un helper genérico
 const scoped=(q:any)=>one?q.eq('employee_id',one):q;
 const [employees,personal,contracts,sessions,events,corrections,novelties,items,confirmations]=await Promise.all([
  all<{id:string;display_name:string;job_title:string;status:string}>(f=>employeesQuery.range(f,f+999)),
  all<{employee_id:string;rut:string|null}>(f=>scoped(c.client.from('employee_personal_data').select('employee_id,rut').eq('company_id',company)).range(f,f+999)),
  all<Contract>(f=>scoped(c.client.from('employee_contracts').select('employee_id,job_title,starts_on,ends_on,base_salary,weekly_minutes,contract_type').eq('company_id',company).lt('starts_on',end).or(`ends_on.is.null,ends_on.gte.${start}`)).range(f,f+999)),
  all<Session>(f=>scoped(c.client.from('attendance_sessions').select('id,employee_id,state,started_at,ended_at').eq('company_id',company).gte('started_at',from).lt('started_at',to)).order('started_at').range(f,f+999)),
  all<Event&{id:string;employee_id:string}>(f=>scoped(c.client.from('attendance_events').select('id,employee_id,session_id,event_type,timestamp_server,sync_status,alerts').eq('company_id',company).gte('timestamp_server',from).lt('timestamp_server',new Date(Date.parse(to)+864e5).toISOString())).order('timestamp_server').range(f,f+999)),
  all<{event_id:string;employee_id:string;corrected_timestamp:string;status:string}>(f=>scoped(c.client.from('attendance_corrections').select('event_id,employee_id,corrected_timestamp,status').eq('company_id',company).in('status',['APPROVED','REQUESTED'])).range(f,f+999)),
  all<Novelty>(f=>scoped(c.client.from('novelties').select('id,employee_id,kind,status,occurs_on,ends_on,requested_amount,approved_amount,paid_amount,requested_minutes,approved_minutes,reimbursement_channel,description').eq('company_id',company).gte('occurs_on',start).lt('occurs_on',end)).range(f,f+999)),
  period?all<PayrollItem>(f=>scoped(c.client.from('payroll_items').select('id,employee_id,kind,amount,description,voided_at').eq('company_id',company).eq('period_id',period.id)).range(f,f+999)):Promise.resolve([]),
  period?all<{employee_id:string;confirmed_at:string}>(f=>scoped(c.client.from('employee_month_confirmations').select('employee_id,confirmed_at').eq('company_id',company).eq('period_id',period.id)).range(f,f+999)):Promise.resolve([])
 ]);
 const approvedTime=new Map(corrections.filter(x=>x.status==='APPROVED').map(x=>[x.event_id,x.corrected_timestamp]));
 const today=todayIn(tz),now=Date.now();
 const rows:EmployeeMonth[]=employees.map(e=>{
  const own=<T extends {employee_id:string}>(list:T[])=>list.filter(x=>x.employee_id===e.id);
  const mySessions=own(sessions).filter(s=>localDate(s.started_at,tz).startsWith(month));
  const ids=new Set(mySessions.map(s=>s.id));
  const myEvents=own(events).filter(x=>ids.has(x.session_id)).map(x=>({...x,timestamp_server:approvedTime.get(x.id)??x.timestamp_server}));
  const myNovelties=own(novelties).map(n=>({...n,occurs_on:day(n.occurs_on)!,ends_on:day(n.ends_on),requested_amount:Number(n.requested_amount),approved_amount:Number(n.approved_amount),paid_amount:Number(n.paid_amount)}));
  const myItems=own(items).map(i=>({...i,amount:Number(i.amount)}));
  const contract=contractFor(contracts.map(x=>({...x,starts_on:day(x.starts_on)!,ends_on:day(x.ends_on),base_salary:Number(x.base_salary)})),e.id,month);
  const days=buildDays({month,tz,today,now,sessions:mySessions,events:myEvents,workdays:settings.workdays,novelties:myNovelties});
  return {employee:{...e,rut:personal.find(p=>p.employee_id===e.id)?.rut??null},days,summary:summarizeDays(days),contract,
   estimate:estimate({month,contract,novelties:myNovelties,items:myItems,settings}),novelties:myNovelties,items:myItems,sessions:mySessions,
   confirmedAt:own(confirmations)[0]?.confirmed_at??null,
   pendingCorrections:own(corrections).filter(x=>x.status==='REQUESTED').length};
 });
 return {rows,period,settings,today,tz,month};
}
