/** Test-only HTTP contract double: simulated Auth + actual PostgreSQL RLS (PGlite).
 * Not imported by application. Never a development/production backend option.
 */
import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { database, A, B, U, E } from '../database/harness';
const db=await database();
await db.query("insert into public.user_company_memberships(company_id,user_id,role_code) values($1,$2,'ADMIN_GLOBAL')",[B,U.global]);
// Datos ficticios del mes en curso para pruebas de ciclo mensual (sólo memoria, nunca Supabase real).
{
  const tz='America/Santiago',today=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),month=today.slice(0,7);
  await db.query(`insert into public.employee_contracts(company_id,employee_id,contract_type,job_title,starts_on,weekly_minutes,base_salary,created_by) values($1,$2,'indefinite','Técnico en terreno','2026-01-01',2640,900000,$4),($1,$3,'indefinite','Asistente','2026-01-01',2640,750000,$4)`,[A,E.a,E.colleague,U.global]);
  await db.query("insert into public.employee_personal_data(employee_id,company_id,rut) values($1,$2,'11111111-1')",[E.a,A]);
  const period=(await db.query<{id:string}>('insert into public.payroll_periods(company_id,month) values($1,$2) returning id',[A,`${month}-01`])).rows[0].id;
  const at=(date:string,hm:string)=>new Date(`${date}T${hm}:00-03:00`).toISOString();
  for(let day=1;;day++){
    const date=`${month}-${String(day).padStart(2,'0')}`;if(date>=today)break;
    const wd=new Date(`${date}T12:00:00Z`).getUTCDay();if(wd===0||wd===6||day===9)continue;
    for(const [employee,user,open] of [[E.a,U.employeeA,false],[E.colleague,U.colleague,day===17]] as const){
      if(employee===E.colleague&&day>17)continue;
      const session=(await db.query<{id:string}>(`insert into public.attendance_sessions(company_id,employee_id,state,started_at,ended_at,timezone) values($1,$2,$3,$4,$5,$6) returning id`,[A,employee,open?'WORKING':'FINISHED',at(date,'08:0'+(day%6)),open?null:at(date,day===10?'20:10':'18:05'),tz])).rows[0].id;
      const events:[string,string][]=open?[['CLOCK_IN','08:01']]:[['CLOCK_IN','08:0'+(day%6)],['BREAK_START','13:00'],['BREAK_END','14:00'],['CLOCK_OUT',day===10?'20:10':'18:05']];
      for(const [kind,hm] of events)await db.query(`insert into public.attendance_events(company_id,employee_id,session_id,client_id,event_type,timestamp_server,timestamp_device,timezone,sync_status,request_payload,created_by) values($1,$2,$3,gen_random_uuid(),$4,$5,$5,$6,'ONLINE','{}',$7)`,[A,employee,session,kind,at(date,hm),tz,user]);
    }
  }
  const novelty=(values:unknown[])=>db.query(`insert into public.novelties(company_id,employee_id,period_id,kind,status,occurs_on,requested_amount,approved_amount,paid_amount,requested_minutes,approved_minutes,description,reimbursement_channel,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[A,E.a,period,...values]);
  await novelty(['OVERTIME','APPROVED',`${month}-10`,0,0,0,120,120,'Cierre de mantención programada','PAYROLL',U.employeeA]);
  await novelty(['OVERTIME','SUBMITTED',`${month}-16`,0,0,0,90,0,'Apoyo en entrega a cliente','PAYROLL',U.employeeA]);
  await novelty(['ADVANCE','PAID',`${month}-05`,150000,150000,150000,0,0,'Adelanto quincena','PAYROLL',U.employeeA]);
  await novelty(['REIMBURSEMENT','APPROVED',`${month}-08`,35000,35000,0,0,0,'Peajes visita a obra','PAYROLL',U.employeeA]);
  await db.query(`insert into public.payroll_items(company_id,employee_id,period_id,kind,amount,description,created_by) values($1,$2,$3,'BONUS',100000,'Bono de cumplimiento',$4)`,[A,E.a,period,U.global]);
}
const tokens=new Map<string,string>();
const refreshTokens=new Map<string,string>();
const users=Object.fromEntries(Object.entries(U).map(([name,id])=>[id,{id,email:`${name.toLowerCase()}@example.test`,aud:'authenticated',role:'authenticated',app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'}]));
function session(id:string){
  const encoded=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const h=encoded({alg:'HS256',typ:'JWT'});const p=encoded({sub:id,exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000),aud:'authenticated',role:'authenticated',session_id:randomUUID()});
  const token=`${h}.${p}.${createHmac('sha256','fixture').update(`${h}.${p}`).digest('base64url')}`;
  const refresh=randomUUID();tokens.set(token,id);refreshTokens.set(refresh,id);
  return {access_token:token,refresh_token:refresh,token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:users[id]};
}
const tables=new Set(['companies','profiles','user_company_memberships','employees','roles','permissions','role_permissions','audit_logs','employee_personal_data','cost_centers','projects','project_locations','employee_project_assignments','employee_supervisor_assignments','employee_contracts','attendance_sessions','attendance_events','attendance_corrections','payroll_periods','expense_categories','novelties','novelty_comments','novelty_payments','payroll_items','employee_month_confirmations']);
function identifier(value:string){if(!/^[a-z_]+$/.test(value))throw new Error('Invalid identifier');return `"${value}"`;}
let queue:Promise<unknown>=Promise.resolve();
createServer((request,response)=>{
  const task=async()=>{
    const url=new URL(request.url??'/', 'http://127.0.0.1:55431');
    const json=(status:number,data:unknown)=>{response.writeHead(status,{'Content-Type':'application/json'});response.end(JSON.stringify(data));};
    const chunks:Buffer[]=[];for await(const chunk of request)chunks.push(Buffer.from(chunk));
    const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
    const token=request.headers.authorization?.replace(/^Bearer /,'')??'';
    const user=tokens.get(token);
    if(url.pathname==='/health')return json(200,{ready:true});
    if(url.pathname==='/auth/v1/token'){
      if(url.searchParams.get('grant_type')==='refresh_token'){const id=refreshTokens.get(body.refresh_token);return id?json(200,session(id)):json(400,{error:'invalid_grant',msg:'Invalid refresh token'});}
      const fixture=Object.entries(users).find(([,v])=>v.email===body.email);
      return fixture&&body.password==='Fixture-Password-2026!'?json(200,session(fixture[0])):json(400,{error:'invalid_grant',msg:'Invalid login credentials',code:'invalid_credentials'});
    }
    if(url.pathname==='/auth/v1/user')return user?json(200,users[user]):json(401,{msg:'Unauthorized',code:'bad_jwt'});
    if(url.pathname==='/auth/v1/recover')return json(200,{});
    if(url.pathname==='/auth/v1/logout'){tokens.delete(token);return json(200,{});}
    const service=token==='fixture-service-only-not-a-real-key';
    if(!user&&!service)return json(401,{message:'Unauthenticated',code:'42501'});
    await db.exec('begin');
    try{
      await db.exec(`set local role ${service?'service_role':'authenticated'}`);
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user??'']);
      if(url.pathname.startsWith('/rest/v1/rpc/')){
        const rpc=identifier(url.pathname.split('/').at(-1)??'');
        if(rpc==='"take_auth_attempt"'&&!service)throw Object.assign(new Error('permission denied'),{code:'42501'});
        const entries=Object.entries(body as Record<string,unknown>);
        const args=entries.map(([,v])=>v!==null&&typeof v==='object'?JSON.stringify(v):v);
        const result=await db.query<{result:unknown}>(`select public.${rpc}(${entries.map(([k],i)=>`${identifier(k)}=>$${i+1}`).join(',')}) as result`,args);await db.exec('commit');return json(200,result.rows[0].result);
      }
      const table=url.pathname.split('/').at(-1)??'';
      if(!tables.has(table))throw new Error('Unsupported table');
      const columns=(url.searchParams.get('select')??'*').split(',').map(c=>c==='*'?'*':identifier(c)).join(',');
      const params:unknown[]=[];const where:string[]=[];
      const condition=(field:string,expression:string)=>{const dot=expression.indexOf('.'),op=expression.slice(0,dot),value=expression.slice(dot+1),column=identifier(field);
        const bind=(v:unknown)=>{params.push(v);return `$${params.length}`;};
        switch(op){case 'eq':return `${column}=${bind(value)}`;case 'neq':return `${column}<>${bind(value)}`;case 'gte':return `${column}>=${bind(value)}`;case 'gt':return `${column}>${bind(value)}`;case 'lte':return `${column}<=${bind(value)}`;case 'lt':return `${column}<${bind(value)}`;
          case 'ilike':return `${column}::text ilike ${bind(value.replaceAll('*','%'))}`;case 'is':if(value!=='null')throw new Error('Unsupported filter');return `${column} is null`;
          case 'in':{const items=value.replace(/^\(|\)$/g,'').split(',').map(v=>v.replace(/^"|"$/g,''));return items.length?`${column}::text in (${items.map(bind).join(',')})`:'false';}
          default:throw new Error('Unsupported filter');}};
      for(const [field,value]of url.searchParams){if(['select','order','limit','offset'].includes(field))continue;
        if(field==='or'){where.push('('+value.replace(/^\(|\)$/g,'').split(',').map(part=>{const dot=part.indexOf('.');return condition(part.slice(0,dot),part.slice(dot+1));}).join(' or ')+')');continue;}
        where.push(condition(field,value));}
      const from=` from public.${identifier(table)}${where.length?' where '+where.join(' and '):''}`;
      let sql=`select ${columns}${from}`;
      if(url.searchParams.has('order'))sql+=' order by '+url.searchParams.get('order')!.split(',').map(o=>{const [field,direction]=o.split('.');return `${identifier(field)} ${direction==='desc'?'desc':'asc'}`;}).join(',');
      const limit=Number(url.searchParams.get('limit')??1000),offset=Number(url.searchParams.get('offset')??0);
      if(!Number.isInteger(limit)||limit<1||limit>1000||!Number.isInteger(offset)||offset<0)throw new Error('Invalid range');
      sql+=` limit ${limit} offset ${offset}`;
      const counted=(request.headers.prefer??'').includes('count=exact')?Number((await db.query<{n:number}>(`select count(*)::int as n${from}`,params)).rows[0].n):null;
      const result=request.method==='HEAD'?{rows:[]}:await db.query(sql,params);await db.exec('commit');
      const range=counted===null?{}:{'Content-Range':`${offset}-${offset+Math.max(0,result.rows.length-1)}/${counted}`};
      if(request.method==='HEAD'){response.writeHead(200,{'Content-Type':'application/json',...range});return response.end();}
      if(request.headers.accept?.includes('application/vnd.pgrst.object+json'))return result.rows.length===1?json(200,result.rows[0]):json(406,{code:'PGRST116',details:`The result contains ${result.rows.length} rows`,message:'JSON object requested, multiple (or no) rows returned'});
      response.writeHead(200,{'Content-Type':'application/json',...range});return response.end(JSON.stringify(result.rows));
    }catch(error){await db.exec('rollback');return json(403,{code:(error as {code?:string}).code??'42501',message:(error as Error).message});}
  };
  queue=queue.then(task,task).catch(()=>{if(!response.headersSent){response.writeHead(500);response.end('{}');}});
}).listen(55431,'127.0.0.1',()=>console.log('Test contract backend ready (not real Supabase Auth).'));
