import Link from 'next/link';
import {CheckCircle2,AlertTriangle,Circle} from 'lucide-react';
import {dayLabels,localTime,money,type CheckItem,type Day,type Estimate} from '@/modules/payroll/domain';

const weekdayNames=['','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const tone:Record<string,string>={COMPLETE:'ok',INCOMPLETE:'warn',OPEN:'info',NOT_REGISTERED:'warn',LEAVE:'info',NON_WORKDAY:'muted',FUTURE:'muted'};
export const hours=(minutes:number)=>`${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;

export function MonthPicker({month,extra}:{month:string;extra?:Record<string,string>}){
 return <form method="get" className="filters">{Object.entries(extra??{}).map(([k,v])=><input key={k} type="hidden" name={k} value={v}/>)}<label>Mes<input type="month" name="month" defaultValue={month} required/></label><button className="button secondary">Ver mes</button></form>;
}
/** Lista diaria del mes, pensada para leerse en el celular. */
export function MonthDays({days,timezone,showRest=false}:{days:Day[];timezone:string;showRest?:boolean}){
 const visible=days.filter(d=>showRest||!['NON_WORKDAY','FUTURE'].includes(d.status)||d.sessions>0);
 return <ul className="day-list">{visible.map(d=><li key={d.date} className={`day-row tone-${tone[d.status]}`}>
  <span className="day-date"><strong>{weekdayNames[d.weekday]} {d.date.slice(8)}</strong></span>
  <span className="day-times">{d.firstIn?`${localTime(d.firstIn,timezone)} — ${d.lastOut?localTime(d.lastOut,timezone):'Sin salida'}`:'—'}{d.sessions>0&&<small>{hours(d.workedMinutes)}</small>}</span>
  <span className={`pill pill-${tone[d.status]}`}>{dayLabels[d.status]}</span>
  {(d.adminEntry||d.offline)&&<small className="day-note">{d.adminEntry?'Registrado por Administración':'Marcado sin conexión'}</small>}
 </li>)}{!visible.length&&<li className="muted">Aún no hay días para mostrar este mes.</li>}</ul>;
}
export function Checklist({items,base}:{items:CheckItem[];base:string}){
 return <ul className="checklist">{items.map(i=><li key={i.key} className={`check-${i.state}`}>{i.state==='ok'?<CheckCircle2 size={20}/>:i.state==='warn'?<AlertTriangle size={20}/>:<Circle size={20}/>}<span><strong>{i.label}</strong>{i.detail&&<small>{i.detail}</small>}</span>{i.href&&i.state!=='ok'&&<Link href={`${base}/${i.href}`} className="check-link">Revisar</Link>}</li>)}</ul>;
}
export function EstimateTable({estimate,currency,summary}:{estimate:Estimate;currency:string;summary?:{daysWorked:number;workedMinutes:number}}){
 return <table className="estimate-table"><tbody>
  {summary&&<><tr><td>Días trabajados</td><td>{summary.daysWorked}</td></tr><tr><td>Horas registradas</td><td>{hours(summary.workedMinutes)}</td></tr></>}
  {estimate.lines.map(l=><tr key={l.key} className={l.amount===0?'zero':''}><td>{l.label}{l.detail&&<small>{l.detail}</small>}</td><td className={l.amount<0?'negative':''}>{l.amount<0?'−':''}{money(Math.abs(l.amount),currency)}</td></tr>)}
  <tr className="total-row"><td>Total estimado</td><td>{money(estimate.total,currency)}</td></tr>
 </tbody></table>;
}
