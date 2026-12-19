'use server';
import {headers} from 'next/headers';
import {revalidatePath} from 'next/cache';
import {z} from 'zod';
import {config} from '@/server/config';
import {companyContext,requirePermission} from '@/server/authorization';
import type {ActionState} from '@/shared/types';
import {zonedToUtc} from './domain';
const common={company:z.uuid(),reason:z.string().trim().min(5).max(500)};
export async function requestCorrection(_state:ActionState,form:FormData):Promise<ActionState>{
 const parsed=z.object({...common,event:z.uuid(),timestamp:z.iso.datetime({offset:true})}).safeParse(Object.fromEntries(form));
 if(!parsed.success)return {error:'Revisa la fecha y el motivo.'};
 try{if((await headers()).get('origin')!==new URL(config().APP_URL).origin)return {error:'Solicitud no válida.'};
  const c=await companyContext(parsed.data.company),{error}=await c.client.rpc('request_attendance_correction',{p_company:c.company.id,p_event:parsed.data.event,p_timestamp:parsed.data.timestamp,p_reason:parsed.data.reason});
  if(error)return {error:'No pudimos solicitar la corrección. Debe ser del mismo día, anterior a ahora y no tener otra revisión abierta.'};
  revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Solicitud registrada. La marcación original se conserva.'};
 }catch{return {error:'No pudimos registrar la solicitud.'};}
}
export async function reviewCorrection(_state:ActionState,form:FormData):Promise<ActionState>{
 const parsed=z.object({...common,id:z.uuid(),decision:z.enum(['approve','reject'])}).safeParse(Object.fromEntries(form));if(!parsed.success)return {error:'Revisa el motivo de revisión.'};
 try{if((await headers()).get('origin')!==new URL(config().APP_URL).origin)return {error:'Solicitud no válida.'};const c=await requirePermission(parsed.data.company,'attendance.review');const {error}=await c.client.rpc('review_attendance_correction',{p_company:c.company.id,p_id:parsed.data.id,p_approve:parsed.data.decision==='approve',p_reason:parsed.data.reason});if(error)return {error:'No puedes revisar tu propia solicitud ni alterar el orden de las marcaciones.'};revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Revisión guardada y auditada.'};}catch{return {error:'No pudimos guardar la revisión.'};}
}
const localTime=z.union([z.string().regex(/^\d{2}:\d{2}$/),z.literal('')]).default('');
/** Asistencia agregada por Administración: horas locales de la empresa, salida antes de entrada = turno que cruza medianoche. */
export async function adminRecordAttendance(_state:ActionState,form:FormData):Promise<ActionState>{
 const parsed=z.object({...common,employee_id:z.uuid(),date:z.iso.date(),clock_in:z.string().regex(/^\d{2}:\d{2}$/),clock_out:z.string().regex(/^\d{2}:\d{2}$/),break_start:localTime,break_end:localTime,project_id:z.union([z.uuid(),z.literal('')]).default(''),note:z.string().trim().max(300).default('')}).safeParse(Object.fromEntries(form));
 if(!parsed.success)return {error:'Revisa trabajador, fecha, horas y motivo.'};
 const d=parsed.data;if(!!d.break_start!==!!d.break_end)return {error:'Indica inicio y fin de colación, o deja ambos vacíos.'};
 try{if((await headers()).get('origin')!==new URL(config().APP_URL).origin)return {error:'Solicitud no válida.'};
  const c=await requirePermission(d.company,'attendance.review'),tz=c.company.timezone;
  const nextDay=(time:string)=>{const x=new Date(`${d.date}T12:00:00Z`);if(time<d.clock_in)x.setUTCDate(x.getUTCDate()+1);return x.toISOString().slice(0,10);};
  const at=(time:string)=>time?zonedToUtc(nextDay(time),time,tz):'';
  const {error}=await c.client.rpc('admin_record_attendance',{p_company:c.company.id,p_employee:d.employee_id,p_data:{clock_in:at(d.clock_in),clock_out:at(d.clock_out),break_start:at(d.break_start),break_end:at(d.break_end),project_id:d.project_id,note:d.note},p_reason:d.reason});
  if(error)return {error:error.message.includes('ATTENDANCE_OVERLAP')?'Ya existe una jornada en ese horario. Revisa o corrige la existente.':error.message.includes('PERIOD_LOCKED')?'El período de esa fecha está cerrado.':error.message.includes('INVALID_TIMES')?'Las horas no son válidas: la salida debe ser posterior, no futura y la colación debe quedar dentro de la jornada.':'No pudimos registrar la asistencia.'};
  revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Asistencia agregada. Queda marcada como registro administrativo y auditada.'};
 }catch{return {error:'No pudimos registrar la asistencia.'};}
}
export async function adminCloseSession(_state:ActionState,form:FormData):Promise<ActionState>{
 const parsed=z.object({...common,id:z.uuid(),date:z.iso.date(),time:z.string().regex(/^\d{2}:\d{2}$/)}).safeParse(Object.fromEntries(form));
 if(!parsed.success)return {error:'Revisa la fecha, hora de salida y motivo.'};
 try{if((await headers()).get('origin')!==new URL(config().APP_URL).origin)return {error:'Solicitud no válida.'};
  const c=await requirePermission(parsed.data.company,'attendance.review');
  const {error}=await c.client.rpc('admin_close_session',{p_company:c.company.id,p_session:parsed.data.id,p_clock_out:zonedToUtc(parsed.data.date,parsed.data.time,c.company.timezone),p_reason:parsed.data.reason});
  if(error)return {error:error.message.includes('INVALID_TIMES')?'La salida debe ser posterior a la última marcación y no futura.':error.message.includes('PERIOD_LOCKED')?'El período está cerrado.':'No pudimos registrar la salida.'};
  revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Salida registrada. La marcación original se conserva.'};
 }catch{return {error:'No pudimos registrar la salida.'};}
}
