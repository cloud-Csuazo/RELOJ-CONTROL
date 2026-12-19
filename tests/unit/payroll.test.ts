import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildDays,summarizeDays,estimate,explain,checklist,readiness,inconsistencies,settingsFrom,hourlyValue,monthDates,weekday,type Contract,type Novelty,type Session,type Event,type EmployeeMonth} from '../../src/modules/payroll/domain';
const tz='America/Santiago',settings=settingsFrom({});
const contract:Contract={employee_id:'e',job_title:'Técnico',starts_on:'2026-01-01',ends_on:null,base_salary:900000,weekly_minutes:44*60,contract_type:'indefinite'};
const nov=(o:Partial<Novelty>):Novelty=>({id:Math.random().toString(),employee_id:'e',kind:'OTHER',status:'APPROVED',occurs_on:'2026-11-05',ends_on:null,requested_amount:0,approved_amount:0,paid_amount:0,requested_minutes:0,approved_minutes:0,reimbursement_channel:'PAYROLL',description:'x',...o});
test('month helpers use ISO weekdays and real month length',()=>{assert.equal(monthDates('2026-02').length,28);assert.equal(weekday('2026-11-02'),1);assert.equal(weekday('2026-11-08'),7);});
test('days: complete, incomplete, missing, leave and weekend classification in company timezone',()=>{
 const sessions:Session[]=[{id:'s1',employee_id:'e',state:'FINISHED',started_at:'2026-11-02T11:02:00Z',ended_at:'2026-11-02T21:05:00Z'},{id:'s2',employee_id:'e',state:'WORKING',started_at:'2026-11-03T11:01:00Z',ended_at:null}];
 const events:Event[]=[{session_id:'s1',event_type:'CLOCK_IN',timestamp_server:'2026-11-02T11:02:00Z',sync_status:'ONLINE',alerts:[]},{session_id:'s1',event_type:'BREAK_START',timestamp_server:'2026-11-02T16:00:00Z',sync_status:'ONLINE',alerts:[]},{session_id:'s1',event_type:'BREAK_END',timestamp_server:'2026-11-02T17:00:00Z',sync_status:'ONLINE',alerts:[]},{session_id:'s1',event_type:'CLOCK_OUT',timestamp_server:'2026-11-02T21:05:00Z',sync_status:'ADMIN_ENTRY',alerts:[]},{session_id:'s2',event_type:'CLOCK_IN',timestamp_server:'2026-11-03T11:01:00Z',sync_status:'ONLINE',alerts:[]}];
 const days=buildDays({month:'2026-11',tz,today:'2026-11-06',now:Date.parse('2026-11-06T15:00:00Z'),sessions,events,workdays:settings.workdays,novelties:[nov({kind:'LEAVE',occurs_on:'2026-11-05'})]});
 const by=(d:string)=>days.find(x=>x.date===d)!;
 assert.equal(by('2026-11-02').status,'COMPLETE');assert.equal(by('2026-11-02').workedMinutes,543);assert.ok(by('2026-11-02').adminEntry);
 assert.equal(by('2026-11-03').status,'INCOMPLETE');assert.equal(by('2026-11-04').status,'NOT_REGISTERED');assert.equal(by('2026-11-05').status,'LEAVE');
 assert.equal(by('2026-11-07').status,'FUTURE');assert.equal(by('2026-11-01').status,'NON_WORKDAY');
 const s=summarizeDays(days);assert.equal(s.daysWorked,2);assert.equal(s.incompleteDays,1);assert.equal(s.missingDays,1);
});
test('estimate: only approved/paid items count; advances by paid amount; direct payments excluded',()=>{
 const e=estimate({month:'2026-11',contract,settings,items:[{id:'1',employee_id:'e',kind:'BONUS',amount:100000,description:'b',voided_at:null},{id:'2',employee_id:'e',kind:'BONUS',amount:999,description:'anulado',voided_at:'2026-11-02'}],novelties:[
  nov({kind:'OVERTIME',requested_minutes:180,approved_minutes:120}),nov({kind:'OVERTIME',status:'SUBMITTED',requested_minutes:600}),
  nov({kind:'ADVANCE',requested_amount:200000,approved_amount:150000,paid_amount:150000,status:'PAID'}),nov({kind:'ADVANCE',requested_amount:50000,approved_amount:50000,status:'APPROVED'}),
  nov({kind:'REIMBURSEMENT',requested_amount:35000,approved_amount:35000}),nov({kind:'EXPENSE',requested_amount:20000,approved_amount:20000,reimbursement_channel:'DIRECT_PAYMENT'})]});
 const line=(k:string)=>e.lines.find(l=>l.key===k)!.amount;
 assert.equal(line('base'),900000);assert.equal(line('bonus'),100000);assert.equal(line('advance'),-150000);assert.equal(line('reimbursement'),35000);
 assert.equal(Math.round(hourlyValue(contract)),4773);assert.equal(line('overtime'),Math.round(hourlyValue(contract)*1.5*2));
 assert.equal(e.directPayments,20000);assert.equal(e.total,900000+line('overtime')+100000+35000-150000);
 const text=explain(e).join('\n');assert.match(text,/Sueldo base: \+\$900\.000/);assert.match(text,/no se suman al sueldo/);assert.doesNotMatch(text,/600/);
});
test('estimate prorates partial contracts and approved absences',()=>{
 const e=estimate({month:'2026-11',contract:{...contract,starts_on:'2026-11-16'},settings,items:[],novelties:[nov({kind:'ABSENCE',occurs_on:'2026-11-20',ends_on:'2026-11-21'})]});
 assert.equal(e.paidDays,13);assert.equal(e.lines[0].amount,390000);
 assert.equal(estimate({month:'2026-11',contract:null,settings,items:[],novelties:[]}).warnings.length,1);
});
const row=(o:Partial<EmployeeMonth>):EmployeeMonth=>{const base={employee:{id:'e',display_name:'Persona',job_title:'',status:'active'},days:[],summary:{daysWorked:20,workedMinutes:9600,incompleteDays:0,missingDays:0,leaveDays:0,expectedDays:21},contract,novelties:[],items:[],confirmedAt:'2026-11-30',pendingCorrections:0,sessions:[]};const merged={...base,...o} as EmployeeMonth;return {...merged,estimate:estimate({month:'2026-11',contract:merged.contract,settings,items:[],novelties:merged.novelties})};};
test('readiness is 100 only when everything is closed; pending items are listed',()=>{
 assert.equal(readiness([row({})]).state,'LISTO');
 const r=readiness([row({confirmedAt:null,novelties:[nov({kind:'OVERTIME',status:'SUBMITTED',requested_minutes:60})]}),row({})]);
 assert.ok(r.score<100&&r.score>=70);assert.equal(r.state,'REQUIERE_REVISION');assert.deepEqual(r.items.map(i=>i.key),['unconfirmed','overtime']);
 assert.equal(readiness([row({confirmedAt:null,contract:null,summary:{daysWorked:1,workedMinutes:60,incompleteDays:2,missingDays:5,leaveDays:0,expectedDays:21}})]).state,'INCOMPLETO');
});
test('checklist asks to confirm and flags pending overtime',()=>{
 const items=checklist({summary:row({}).summary,novelties:[nov({kind:'OVERTIME',status:'PENDING_REVIEW',requested_minutes:60})],pendingCorrections:0,confirmed:false});
 assert.equal(items.find(i=>i.key==='overtime')?.state,'warn');assert.equal(items.find(i=>i.key==='confirm')?.state,'todo');
});
test('inconsistency rules detect duplicates, missing contract and overtime without attendance',()=>{
 const issues=inconsistencies([row({contract:null,novelties:[nov({kind:'EXPENSE',requested_amount:5000}),nov({kind:'EXPENSE',requested_amount:5000}),nov({kind:'ADVANCE',requested_amount:1000}),nov({kind:'ADVANCE',requested_amount:1000}),nov({kind:'OVERTIME',requested_minutes:60})]})],settings,tz).map(i=>i.rule);
 for(const rule of ['NO_CONTRACT','DUPLICATE_EXPENSE','DUPLICATE_ADVANCE','OVERTIME_WITHOUT_ATTENDANCE'])assert.ok(issues.includes(rule),rule);
});
test('settings fall back safely on invalid values',()=>{assert.deepEqual(settingsFrom({workdays:['x',9],overtime_surcharge_percent:999}).workdays,[1,2,3,4,5]);assert.equal(settingsFrom({overtime_surcharge_percent:999}).overtime_surcharge_percent,50);});
