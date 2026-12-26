'use client';
import {useActionState,useState} from 'react';
import {RecordForm,type Field} from './record-form';
import {saveNovelty} from '@/modules/novelties/actions';
import {noveltyKinds} from '@/modules/novelties/domain';
export function NoveltyCreateForm({companyId,employees,projects,categories,canManage}:{companyId:string;employees:{id:string;display_name:string}[];projects:{id:string;name:string}[];categories:{id:string;name:string}[];canManage:boolean}){
 const [kind,setKind]=useState<keyof typeof noveltyKinds>('EXPENSE');
 const fields:Field[]=[...(canManage?[{name:'employee_id',label:'Trabajador',required:true,options:employees.map(e=>({value:e.id,label:e.display_name}))}]:[]),{name:'occurs_on',label:'Fecha',type:'date',required:true},{name:'project_id',label:'Proyecto',options:[{value:'',label:'Sin proyecto'},...projects.map(p=>({value:p.id,label:p.name}))]},{name:'description',label:'Motivo y descripción',type:'textarea',required:true,maxLength:2000}];
 if(kind==='OVERTIME')fields.push({name:'starts_at',label:'Inicio (hora del dispositivo)',type:'datetime-local',required:true},{name:'ends_at',label:'Término (hora del dispositivo)',type:'datetime-local',required:true},{name:'requested_minutes',label:'Minutos solicitados',type:'number',required:true});
 if(['EXPENSE','REIMBURSEMENT','ADVANCE','ALLOWANCE'].includes(kind))fields.push({name:'requested_amount',label:'Monto solicitado (pesos enteros)',required:true,type:'number'});
 if(['EXPENSE','REIMBURSEMENT','ALLOWANCE'].includes(kind))fields.push({name:'reimbursement_channel',label:'Devolución solicitada',options:[{value:'PAYROLL',label:'Cierre mensual'},{value:'DIRECT_PAYMENT',label:'Pago directo'}]},{name:'category_id',label:'Categoría',options:[{value:'',label:'Sin categoría'},...categories.map(c=>({value:c.id,label:c.name}))]},{name:'vendor',label:'Proveedor'});
 if(['LEAVE','ABSENCE'].includes(kind))fields.push({name:'ends_on',label:'Hasta',type:'date'});
 fields.push({name:'draft',label:'Envío',options:[{value:'false',label:'Enviar a revisión'},{value:'true',label:'Guardar borrador'}]});
 return <><label>Tipo de novedad<select value={kind} onChange={e=>setKind(e.target.value as keyof typeof noveltyKinds)}>{Object.entries(noveltyKinds).filter(([value])=>value!=='OVERTIME').map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><RecordForm key={kind} companyId={companyId} kind="novelty.create" operationAction={saveNovelty} showReason={false} extra={{type:kind}} fields={fields} label="Guardar novedad"/></>;
}


/** Convierte fecha y hora de la empresa a UTC. Rechaza horas inexistentes al cambiar horario de verano. */
function companyInstant(date:string,time:string,timeZone:string):Date|null {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return null;
 const [year,month,day]=date.split('-').map(Number),[hour,minute]=time.split(':').map(Number);
 const wanted=Date.UTC(year,month-1,day,hour,minute);
 let instant=wanted;
 const formatter=new Intl.DateTimeFormat('en-GB',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 for(let i=0;i<4;i++){
  const parts=Object.fromEntries(formatter.formatToParts(new Date(instant)).map(x=>[x.type,x.value]));
  const observed=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute));
  if(observed===wanted)return new Date(instant);
  instant+=wanted-observed;
 }
 return null;
}
function nextDay(date:string){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}

/** Acceso exclusivo; reutiliza create_novelty y su auditoría, sin crear tablas paralelas. */
export function OvertimeCreateForm({companyId,employees,projects,canManage,timezone,today}:{companyId:string;employees:{id:string;display_name:string}[];projects:{id:string;name:string}[];canManage:boolean;timezone:string;today:string}){
 const [state,action,pending]=useActionState(saveNovelty,{});
 const [day,setDay]=useState(today),[start,setStart]=useState(''),[end,setEnd]=useState('');
 const startUtc=start?companyInstant(day,start,timezone):null;
 const endDay=start&&end&&end<start?nextDay(day):day;
 const endUtc=end?companyInstant(endDay,end,timezone):null;
 const minutes=startUtc&&endUtc?Math.round((endUtc.getTime()-startUtc.getTime())/60000):0;
 const isFuture=day>today||(endUtc!==null&&endUtc.getTime()>Date.now());
 const valid=!!startUtc&&!!endUtc&&minutes>0&&minutes<=1440&&!isFuture;
 const disabled= !valid||pending;
 return <form className="record-form" action={action} id="formulario-horas-extras">
  <input type="hidden" name="company" value={companyId}/>
  <input type="hidden" name="kind" value="novelty.create"/>
  <input type="hidden" name="type" value="OVERTIME"/>
  <input type="hidden" name="draft" value="false"/>
  <input type="hidden" name="occurs_on" value={day}/>
  <input type="hidden" name="starts_at" value={startUtc?.toISOString()??''}/>
  <input type="hidden" name="ends_at" value={endUtc?.toISOString()??''}/>
  <input type="hidden" name="requested_minutes" value={valid?String(minutes):'0'}/>
  <div className="form-grid">
   {canManage&&<label>Trabajador<select name="employee_id" required><option value="">Selecciona un trabajador</option>{employees.map(e=><option key={e.id} value={e.id}>{e.display_name}</option>)}</select></label>}
   <label>Fecha de las horas extra<input type="date" value={day} max={today} onChange={e=>setDay(e.target.value)} required/></label>
   <label>Hora de inicio<input type="time" value={start} onChange={e=>setStart(e.target.value)} required/></label>
   <label>Hora de término<input type="time" value={end} onChange={e=>setEnd(e.target.value)} required/></label>
   <label>Proyecto<select name="project_id"><option value="">Sin proyecto</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label>Motivo y descripción<textarea name="description" required minLength={5} maxLength={2000} placeholder="Describe el trabajo realizado"/></label>
  </div>
  <p className="muted">Horas de {timezone}. Puedes ingresar fechas anteriores, pero nunca trabajo futuro. Si la hora de término es menor que la de inicio, se considera que terminó al día siguiente.</p>
  <p role="status"><strong>Total calculado: {valid?`${Math.floor(minutes/60)} h ${minutes%60} min`:'—'}</strong></p>
  {isFuture&&<p className="notice error">No puedes declarar horas futuras.</p>}
  {!valid&&start&&end&&!isFuture&&<p className="notice error">Revisa el intervalo, la fecha o el cambio de horario. Las horas deben haber ocurrido.</p>}
  {state.error&&<p role="alert" className="notice error">{state.error}</p>}
  {state.success&&<p role="status" className="notice success">{state.success}</p>}
  <button type="submit" className="button" disabled={disabled}>{pending?'Guardando…':'+ INGRESAR HORAS EXTRAS'}</button>
 </form>;
}
