import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import type {PGlite} from '@electric-sql/pglite';
import {database,asUser,A,B,U,E} from './harness';
let db:PGlite;
before(async()=>{db=await database();});after(async()=>{await db?.close();});
const reason='Motivo ficticio de prueba';
const month='2026-11-01';
async function fails(q:PGlite,run:()=>Promise<unknown>,pattern:RegExp){await q.exec('savepoint expected_failure');try{await assert.rejects(run(),pattern);}finally{await q.exec('rollback to savepoint expected_failure');}}
async function actor(q:PGlite,id:string){await q.exec('reset role');await q.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);await q.exec('set local role authenticated');}
const item=(q:PGlite,body:object,company=A)=>q.query<{id:string}>('select public.save_payroll_item($1,$2,$3) as id',[company,JSON.stringify({employee_id:E.a,month,kind:'BONUS',amount:100000,description:'Bono ficticio',...body}),reason]);
const entry=(q:PGlite,data:object,employee=E.a,company=A)=>q.query<{id:string}>('select public.admin_record_attendance($1,$2,$3,$4) as id',[company,employee,JSON.stringify({clock_in:'2026-11-03T11:00:00Z',clock_out:'2026-11-03T20:00:00Z',...data}),reason]);

test('admin creates payroll items; worker reads only own; other tenant cannot',async()=>{
 await asUser(db,U.global,async q=>{
  const {rows}=await item(q,{});assert.ok(rows[0].id);
  await item(q,{kind:'DISCOUNT',amount:5000,employee_id:E.colleague});
  await actor(q,U.employeeA);assert.equal((await q.query('select id from public.payroll_items')).rows.length,1);
  await actor(q,U.employeeB);assert.equal((await q.query('select id from public.payroll_items')).rows.length,0);
  await fails(q,()=>item(q,{}),/DENIED/);
 });
});
test('workers, supervisors and foreign companies cannot create payroll items',async()=>{
 for(const user of [U.employeeA,U.supervisor,U.employeeB])await assert.rejects(asUser(db,user,q=>item(q,{})),/DENIED/);
 await assert.rejects(asUser(db,U.multi,q=>item(q,{},B)),/DENIED/);
});
test('payroll items are voided, never edited or deleted',async()=>{await asUser(db,U.global,async q=>{
 const id=(await item(q,{})).rows[0].id;
 await q.exec('reset role');
 await fails(q,()=>q.query('update public.payroll_items set amount=1 where id=$1',[id]),/PAYROLL_ITEM_IMMUTABLE/);
 await fails(q,()=>q.query('delete from public.payroll_items where id=$1',[id]),/PAYROLL_ITEM_IMMUTABLE/);
 await actor(q,U.global);
 await q.query('select public.void_payroll_item($1,$2,$3)',[A,id,reason]);
 await fails(q,()=>q.query('select public.void_payroll_item($1,$2,$3)',[A,id,reason]),/ALREADY_VOIDED/);
 const {rows}=await q.query<{action:string}>("select action from public.audit_logs where entity_id=$1 order by created_at",[id]);
 assert.deepEqual(rows.map(r=>r.action),['payroll_item.create','payroll_item.void']);
});});
test('worker confirms own month once and can re-confirm; others cannot',async()=>{await asUser(db,U.employeeA,async q=>{
 const first=(await q.query<{id:string}>('select public.confirm_month($1,$2,$3,$4) as id',[A,month,'{"ok":true}',''])).rows[0].id;
 const second=(await q.query<{id:string}>('select public.confirm_month($1,$2,$3,$4) as id',[A,month,'{"ok":true}','Revisado'])).rows[0].id;
 assert.equal(first,second);
 await actor(q,U.colleague);assert.equal((await q.query('select id from public.employee_month_confirmations')).rows.length,0);
 await actor(q,U.global);assert.equal((await q.query('select id from public.employee_month_confirmations')).rows.length,1);
});
 await assert.rejects(asUser(db,U.employeeB,q=>q.query('select public.confirm_month($1,$2,$3,$4)',[A,month,'{}',''])),/DENIED/);
});
test('admin attendance entry creates flagged events and rejects overlaps or bad order',async()=>{await asUser(db,U.admin,async q=>{
 const session=(await entry(q,{break_start:'2026-11-03T15:00:00Z',break_end:'2026-11-03T16:00:00Z'})).rows[0].id;
 const {rows}=await q.query<{event_type:string;sync_status:string;created_by:string}>('select event_type,sync_status,created_by from public.attendance_events where session_id=$1 order by timestamp_server',[session]);
 assert.deepEqual(rows.map(r=>r.event_type),['CLOCK_IN','BREAK_START','BREAK_END','CLOCK_OUT']);
 assert.ok(rows.every(r=>r.sync_status==='ADMIN_ENTRY'&&r.created_by===U.admin));
 await fails(q,()=>entry(q,{clock_in:'2026-11-03T19:00:00Z',clock_out:'2026-11-03T21:00:00Z'}),/ATTENDANCE_OVERLAP/);
 await fails(q,()=>entry(q,{clock_in:'2026-11-04T20:00:00Z',clock_out:'2026-11-04T11:00:00Z'}),/INVALID_TIMES/);
 await fails(q,()=>entry(q,{clock_in:'2099-11-04T11:00:00Z',clock_out:'2099-11-04T12:00:00Z'}),/INVALID_TIMES/);
});
 for(const user of [U.employeeA,U.supervisor])await assert.rejects(asUser(db,user,q=>entry(q,{})),/DENIED/);
 await assert.rejects(asUser(db,U.admin,q=>entry(q,{},E.b,B)),/DENIED/);
});
test('admin closes an open session without altering original events',async()=>{await asUser(db,U.employeeA,async q=>{
 await q.query("select public.record_attendance($1,gen_random_uuid(),$2)",[A,JSON.stringify({event_type:'CLOCK_IN',project_id:null,timestamp_device:new Date().toISOString(),latitude:null,longitude:null,gps_accuracy:null,offline:false})]);
 const session=(await q.query<{id:string}>("select id from public.attendance_sessions where state='WORKING'")).rows[0].id;
 await actor(q,U.admin);
 await fails(q,()=>q.query('select public.admin_close_session($1,$2,$3,$4)',[A,session,'2000-01-01T00:00:00Z',reason]),/INVALID_TIMES/);
 await q.query('select public.admin_close_session($1,$2,clock_timestamp(),$3)',[A,session,reason]);
 const {rows}=await q.query<{event_type:string;sync_status:string}>('select event_type,sync_status from public.attendance_events where session_id=$1 order by timestamp_server',[session]);
 assert.deepEqual(rows.map(r=>[r.event_type,r.sync_status]),[['CLOCK_IN','ONLINE'],['CLOCK_OUT','ADMIN_ENTRY']]);
});});
test('closing locks writes, deducts paid advances and reopening restores them',async()=>{await asUser(db,U.employeeA,async q=>{
 const id=(await q.query<{id:string}>("select public.create_novelty($1,$2,false) as id",[A,JSON.stringify({kind:'ADVANCE',occurs_on:'2026-11-05',requested_amount:50000,description:'Adelanto ficticio'})])).rows[0].id;
 await actor(q,U.global);
 await q.query('select public.transition_novelty($1,$2,1,$3,$4,$5)',[A,id,'approve','{"approved_amount":50000}',reason]);
 await q.query("select public.record_novelty_payment($1,$2,gen_random_uuid(),$3)",[A,id,JSON.stringify({amount:'50000',payment_method:'Transferencia',reason})]);
 await actor(q,U.supervisor);await fails(q,()=>q.query("select public.set_payroll_period_state($1,$2,'close',$3,90)",[A,month,reason]),/DENIED/);
 await actor(q,U.global);
 assert.equal((await q.query<{s:string}>("select public.set_payroll_period_state($1,$2,'close',$3,90) as s",[A,month,reason])).rows[0].s,'CLOSED');
 assert.equal((await q.query<{status:string}>('select status from public.novelties where id=$1',[id])).rows[0].status,'DEDUCTED');
 await fails(q,()=>item(q,{}),/PERIOD_LOCKED/);
 await fails(q,()=>entry(q,{clock_in:'2026-11-10T11:00:00Z',clock_out:'2026-11-10T20:00:00Z'}),/PERIOD_LOCKED/);
 await q.query("select public.set_payroll_period_state($1,$2,'reopen',$3)",[A,month,reason]);
 assert.equal((await q.query<{status:string}>('select status from public.novelties where id=$1',[id])).rows[0].status,'PAID');
 await fails(q,()=>q.query("select public.set_payroll_period_state($1,$2,'reopen',$3)",[A,month,reason]),/INVALID_TRANSITION/);
});});
test('overtime without interval is valid and can be approved directly from submitted',async()=>{await asUser(db,U.employeeA,async q=>{
 const id=(await q.query<{id:string}>("select public.create_novelty($1,$2,false) as id",[A,JSON.stringify({kind:'OVERTIME',occurs_on:'2026-11-06',requested_minutes:120,description:'Cierre de obra ficticio'})])).rows[0].id;
 await actor(q,U.admin);
 await q.query('select public.transition_novelty($1,$2,1,$3,$4,$5)',[A,id,'approve','{"approved_minutes":90}',reason]);
 assert.equal((await q.query<{status:string}>('select status from public.novelties where id=$1',[id])).rows[0].status,'PARTIALLY_APPROVED');
});});
test('company settings accept only known keys and require configure permission',async()=>{
 await asUser(db,U.global,async q=>{
  await q.query('select public.update_company_settings($1,$2,$3,$4)',[A,'{"overtime_surcharge_percent":50,"workdays":[1,2,3,4,5]}','#216b60',reason]);
  assert.equal((await q.query<{settings:{overtime_surcharge_percent:number}}>('select settings from public.companies where id=$1',[A])).rows[0].settings.overtime_surcharge_percent,50);
  await fails(q,()=>q.query('select public.update_company_settings($1,$2,null,$3)',[A,'{"hack":true}',reason]),/INVALID_SETTING/);
 });
 await assert.rejects(asUser(db,U.employeeA,q=>q.query('select public.update_company_settings($1,$2,null,$3)',[A,'{}',reason])),/DENIED/);
});
