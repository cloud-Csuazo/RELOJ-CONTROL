'use server';
import {headers} from 'next/headers';
import {revalidatePath} from 'next/cache';
import {z} from 'zod';
import {config} from '@/server/config';
import {companyContext} from '@/server/authorization';
import {logEvent} from '@/server/logger';
import type {ActionState} from '@/shared/types';
import {integerMoney} from '@/modules/novelties/domain';
import {isMonth,readiness,checklist} from './domain';
import {loadMonth} from './queries';

const reason=z.string().trim().min(5,'Escribe un motivo de al menos 5 caracteres.').max(500);
const monthField=z.string().refine(isMonth,'Mes no válido.');
async function guard(company:unknown){
 const id=z.uuid().safeParse(company);if(!id.success)throw new Error('INVALID_COMPANY');
 if((await headers()).get('origin')!==new URL(config().APP_URL).origin)throw new Error('INVALID_ORIGIN');
 return companyContext(id.data);
}
const failure=(error:{code?:string;message?:string})=>error.message?.includes('PERIOD_LOCKED')?'El período está cerrado. Reábrelo antes de cambiar información.':error.code==='42501'?'No tienes permisos para esta acción.':error.message?.includes('INVALID_TRANSITION')?'El período ya cambió de estado. Recarga la página.':'No pudimos guardar. Revisa los datos e intenta nuevamente.';

export async function savePayrollItem(_state:ActionState,form:FormData):Promise<ActionState>{
 const raw=Object.fromEntries(form);
 const parsed=z.object({employee_id:z.uuid(),month:monthField,item_kind:z.enum(['BONUS','ASSIGNMENT','OTHER_EARNING','DISCOUNT','OTHER_DEDUCTION']),amount:integerMoney.refine(v=>v!=='0','El monto debe ser mayor a cero.'),description:z.string().trim().min(3).max(300),reason}).safeParse(raw);
 if(!parsed.success)return {error:parsed.error.issues[0]?.message??'Revisa los campos.'};
 try{const c=await guard(raw.company),d=parsed.data;
  const {error}=await c.client.rpc('save_payroll_item',{p_company:c.company.id,p_data:{employee_id:d.employee_id,month:`${d.month}-01`,kind:d.item_kind,amount:d.amount,description:d.description},p_reason:d.reason});
  if(error){logEvent('payroll_item_denied','warn');return {error:failure(error)};}
  revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Concepto registrado y auditado.'};
 }catch{return {error:'No pudimos registrar el concepto.'};}
}
export async function voidPayrollItem(_state:ActionState,form:FormData):Promise<ActionState>{
 const raw=Object.fromEntries(form),parsed=z.object({id:z.uuid(),reason}).safeParse(raw);
 if(!parsed.success)return {error:parsed.error.issues[0]?.message??'Revisa el motivo.'};
 try{const c=await guard(raw.company);const {error}=await c.client.rpc('void_payroll_item',{p_company:c.company.id,p_id:parsed.data.id,p_reason:parsed.data.reason});
  if(error)return {error:failure(error)};revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'Concepto anulado. El registro original se conserva.'};
 }catch{return {error:'No pudimos anular el concepto.'};}
}
export async function setPeriodState(_state:ActionState,form:FormData):Promise<ActionState>{
 const raw=Object.fromEntries(form),parsed=z.object({month:monthField,action:z.enum(['review','back_to_open','close','reopen']),reason}).safeParse(raw);
 if(!parsed.success)return {error:parsed.error.issues[0]?.message??'Revisa el motivo.'};
 try{const c=await guard(raw.company),d=parsed.data;
  let score:number|null=null;if(d.action==='close'){const m=await loadMonth(c,d.month);score=readiness(m.rows).score;}
  const {error}=await c.client.rpc('set_payroll_period_state',{p_company:c.company.id,p_month:`${d.month}-01`,p_action:d.action,p_reason:d.reason,p_readiness:score});
  if(error){logEvent('period_state_denied','warn');return {error:failure(error)};}
  revalidatePath(`/empresas/${c.company.id}`,'layout');
  return {success:d.action==='close'?'Período cerrado. Los adelantos pagados quedaron descontados.':d.action==='reopen'?'Período reabierto. Queda registrado en auditoría.':'Estado actualizado.'};
 }catch{return {error:'No pudimos cambiar el estado del período.'};}
}
export async function confirmMonth(_state:ActionState,form:FormData):Promise<ActionState>{
 const raw=Object.fromEntries(form),parsed=z.object({month:monthField,note:z.string().trim().max(500).default('')}).safeParse(raw);
 if(!parsed.success)return {error:'Revisa la nota.'};
 try{const c=await guard(raw.company);
  const own=await c.client.from('employees').select('id').eq('company_id',c.company.id).eq('user_id',c.user.id).eq('status','active').maybeSingle();
  if(own.error||!own.data)return {error:'Tu cuenta no está vinculada a una ficha activa.'};
  const m=await loadMonth(c,parsed.data.month,{employeeId:own.data.id}),r=m.rows[0];
  if(!r)return {error:'No encontramos tu información del mes.'};
  const summary={days_worked:r.summary.daysWorked,worked_minutes:r.summary.workedMinutes,incomplete_days:r.summary.incompleteDays,estimated_total:r.estimate.total,warnings:checklist({summary:r.summary,novelties:r.novelties,pendingCorrections:r.pendingCorrections,confirmed:true}).filter(i=>i.state==='warn').map(i=>i.key)};
  const {error}=await c.client.rpc('confirm_month',{p_company:c.company.id,p_month:`${parsed.data.month}-01`,p_summary:summary,p_note:parsed.data.note});
  if(error)return {error:failure(error)};
  revalidatePath(`/empresas/${c.company.id}`,'layout');return {success:'¡Listo! Confirmaste tu mes. Administración verá que tu información está revisada.'};
 }catch{return {error:'No pudimos confirmar tu mes.'};}
}
