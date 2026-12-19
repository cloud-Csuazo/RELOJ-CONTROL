begin;
-- Ciclo mensual: personalización por empresa, conceptos administrativos, confirmación del mes,
-- asistencia administrativa auditada, cierre/reapertura y horas extra simplificadas.

insert into public.permissions values
 ('company.configure','Configurar empresa y preferencias'),
 ('payroll.close','Cerrar y reabrir períodos')
on conflict do nothing;
insert into public.role_permissions select r.code,p.code from public.roles r cross join public.permissions p
 where r.code in ('ADMIN_GLOBAL','COMPANY_ADMIN') and p.code in ('company.configure','payroll.close') on conflict do nothing;

-- Personalización SaaS por empresa (sin reglas fijas de SUACOF/CLOUD 9).
alter table public.companies
 add column logo_path text check(logo_path is null or length(logo_path)<=300),
 add column brand_color text check(brand_color is null or brand_color ~ '^#[0-9a-fA-F]{6}$'),
 add column settings jsonb not null default '{}'::jsonb check(jsonb_typeof(settings)='object' and pg_column_size(settings)<16000);

create function public.update_company_settings(p_company uuid,p_settings jsonb,p_brand_color text,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare k text; allowed text[]:=array['overtime_surcharge_percent','workdays','excessive_day_minutes','close_day'];
begin
 if not private.has_permission(p_company,'company.configure') then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 or p_settings is null or jsonb_typeof(p_settings)<>'object' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 for k in select jsonb_object_keys(p_settings) loop if not k=any(allowed) then raise exception 'INVALID_SETTING' using errcode='22023'; end if; end loop;
 if p_settings ? 'overtime_surcharge_percent' and ((p_settings->>'overtime_surcharge_percent')::numeric not between 0 and 200) then raise exception 'INVALID_SETTING' using errcode='22023'; end if;
 if p_settings ? 'excessive_day_minutes' and ((p_settings->>'excessive_day_minutes')::integer not between 60 and 1440) then raise exception 'INVALID_SETTING' using errcode='22023'; end if;
 if p_settings ? 'close_day' and ((p_settings->>'close_day')::integer not between 1 and 31) then raise exception 'INVALID_SETTING' using errcode='22023'; end if;
 if p_settings ? 'workdays' and (jsonb_typeof(p_settings->'workdays')<>'array' or exists(select 1 from jsonb_array_elements_text(p_settings->'workdays') d where d !~ '^[1-7]$')) then raise exception 'INVALID_SETTING' using errcode='22023'; end if;
 perform 1 from public.companies where id=p_company for update;
 perform set_config('app.audit_reason',trim(p_reason),true);
 update public.companies set settings=settings||p_settings,brand_color=nullif(p_brand_color,'') where id=p_company;
end; $$;

-- Bonos, asignaciones, descuentos y otros conceptos creados por Administración.
create table public.payroll_items (
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id),employee_id uuid not null,period_id uuid not null,
 kind text not null check(kind in ('BONUS','ASSIGNMENT','OTHER_EARNING','DISCOUNT','OTHER_DEDUCTION')),
 amount bigint not null check(amount between 1 and 100000000000),description text not null check(length(description) between 3 and 300),
 created_by uuid not null references auth.users(id),created_at timestamptz not null default clock_timestamp(),
 voided_at timestamptz,voided_by uuid references auth.users(id),void_reason text check(void_reason is null or length(void_reason) between 5 and 500),
 unique(company_id,id),foreign key(company_id,employee_id) references public.employees(company_id,id),foreign key(company_id,period_id) references public.payroll_periods(company_id,id),
 check((voided_at is null)=(voided_by is null)),check((voided_at is null)=(void_reason is null))
);
create index payroll_items_period on public.payroll_items(company_id,period_id,employee_id);
create function private.payroll_item_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' or old.voided_at is not null or new.id<>old.id or new.company_id<>old.company_id or new.employee_id<>old.employee_id or new.period_id<>old.period_id or new.kind<>old.kind or new.amount<>old.amount or new.description<>old.description or new.created_by<>old.created_by or new.created_at<>old.created_at then
  raise exception 'PAYROLL_ITEM_IMMUTABLE' using errcode='42501';
 end if;
 return new;
end; $$;
revoke all on function private.payroll_item_guard() from public,anon,authenticated;
create trigger payroll_item_guard before update or delete on public.payroll_items for each row execute function private.payroll_item_guard();

-- Confirmación personal del mes por parte del trabajador.
create table public.employee_month_confirmations (
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id),employee_id uuid not null,period_id uuid not null,
 confirmed_by uuid not null references auth.users(id),confirmed_at timestamptz not null default clock_timestamp(),
 summary jsonb not null default '{}'::jsonb check(jsonb_typeof(summary)='object' and pg_column_size(summary)<8000),note text not null default '' check(length(note)<=500),
 unique(company_id,employee_id,period_id),foreign key(company_id,employee_id) references public.employees(company_id,id),foreign key(company_id,period_id) references public.payroll_periods(company_id,id)
);

alter table public.payroll_periods add column readiness_score smallint check(readiness_score between 0 and 100);

alter table public.payroll_items enable row level security;
alter table public.employee_month_confirmations enable row level security;
create policy payroll_items_read on public.payroll_items for select to authenticated using(private.is_member(company_id) and (private.has_permission(company_id,'payroll.manage') or exists(select 1 from public.employees e where e.company_id=payroll_items.company_id and e.id=employee_id and e.user_id=auth.uid())));
create policy confirmations_read on public.employee_month_confirmations for select to authenticated using(private.can_read_employee(company_id,employee_id));
revoke all on public.payroll_items,public.employee_month_confirmations from public,anon,authenticated;
grant select on public.payroll_items,public.employee_month_confirmations to authenticated;
grant all on public.payroll_items,public.employee_month_confirmations to service_role;

create function private.period_for(p_company uuid,p_day date) returns public.payroll_periods language plpgsql security definer set search_path='' as $$
declare result public.payroll_periods;
begin
 insert into public.payroll_periods(company_id,month) values(p_company,date_trunc('month',p_day)::date) on conflict(company_id,month) do nothing;
 select * into result from public.payroll_periods where company_id=p_company and month=date_trunc('month',p_day)::date for share;
 return result;
end; $$;
revoke all on function private.period_for(uuid,date) from public,anon,authenticated;

create function public.save_payroll_item(p_company uuid,p_data jsonb,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
declare period public.payroll_periods; worker uuid:=nullif(p_data->>'employee_id','')::uuid; month date:=(p_data->>'month')::date; result uuid;
begin
 if not private.has_permission(p_company,'payroll.manage') then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 or month is null or worker is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.companies where id=p_company and status='active' for update;
 perform 1 from public.employees where company_id=p_company and id=worker;
 if not found then raise exception 'DENIED' using errcode='42501'; end if;
 period:=private.period_for(p_company,month);
 perform private.require_open_period(p_company,period.id);
 insert into public.payroll_items(company_id,employee_id,period_id,kind,amount,description,created_by)
 values(p_company,worker,period.id,p_data->>'kind',(p_data->>'amount')::bigint,trim(p_data->>'description'),auth.uid()) returning id into result;
 update public.payroll_periods set version=version+1 where id=period.id;
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'payroll_item.create','payroll_items',result,trim(p_reason),jsonb_build_object('after',jsonb_build_object('kind',p_data->>'kind','amount',(p_data->>'amount')::bigint,'employee_id',worker)));
 return result;
end; $$;
create function public.void_payroll_item(p_company uuid,p_id uuid,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare item public.payroll_items;
begin
 if not private.has_permission(p_company,'payroll.manage') then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 then raise exception 'REASON_REQUIRED' using errcode='22023'; end if;
 perform 1 from public.companies where id=p_company and status='active' for update;
 select * into item from public.payroll_items where company_id=p_company and id=p_id for update;
 if item.id is null then raise exception 'DENIED' using errcode='42501'; end if;
 if item.voided_at is not null then raise exception 'ALREADY_VOIDED' using errcode='23514'; end if;
 perform private.require_open_period(p_company,item.period_id);
 update public.payroll_items set voided_at=clock_timestamp(),voided_by=auth.uid(),void_reason=trim(p_reason) where id=p_id;
 update public.payroll_periods set version=version+1 where id=item.period_id;
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'payroll_item.void','payroll_items',p_id,trim(p_reason),jsonb_build_object('before',jsonb_build_object('kind',item.kind,'amount',item.amount)));
end; $$;

create function public.confirm_month(p_company uuid,p_month date,p_summary jsonb,p_note text) returns uuid language plpgsql security definer set search_path='' as $$
declare worker public.employees; period public.payroll_periods; result uuid;
begin
 if not private.is_member(p_company) then raise exception 'DENIED' using errcode='42501'; end if;
 perform 1 from public.companies where id=p_company and status='active' for update;
 select * into worker from public.employees where company_id=p_company and user_id=auth.uid() and status='active';
 if worker.id is null or p_month is null then raise exception 'DENIED' using errcode='42501'; end if;
 if p_summary is null or jsonb_typeof(p_summary)<>'object' or pg_column_size(p_summary)>=8000 or length(coalesce(p_note,''))>500 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 period:=private.period_for(p_company,p_month);
 perform private.require_open_period(p_company,period.id);
 insert into public.employee_month_confirmations(company_id,employee_id,period_id,confirmed_by,summary,note) values(p_company,worker.id,period.id,auth.uid(),p_summary,coalesce(trim(p_note),''))
 on conflict(company_id,employee_id,period_id) do update set confirmed_at=clock_timestamp(),confirmed_by=excluded.confirmed_by,summary=excluded.summary,note=excluded.note
 returning id into result;
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,changed_fields) values(p_company,auth.uid(),'month.confirm','employee_month_confirmations',result,jsonb_build_object('month',p_month));
 return result;
end; $$;

-- Asistencia registrada por Administración: nunca reemplaza eventos existentes, queda marcada y auditada.
alter table public.attendance_events drop constraint attendance_events_sync_status_check,
 add constraint attendance_events_sync_status_check check(sync_status in ('ONLINE','OFFLINE_REVIEW','ADMIN_ENTRY'));

create function private.admin_event(p_company uuid,p_employee uuid,p_session uuid,p_project uuid,p_kind text,p_at timestamptz,p_tz text,p_payload jsonb) returns void language sql security definer set search_path='' as $$
 insert into public.attendance_events(company_id,employee_id,session_id,client_id,project_id,event_type,timestamp_server,timestamp_device,timezone,sync_status,alerts,request_payload,created_by)
 values(p_company,p_employee,p_session,gen_random_uuid(),p_project,p_kind,p_at,p_at,p_tz,'ADMIN_ENTRY',array['ADMIN_ENTRY'],p_payload,auth.uid());
$$;
revoke all on function private.admin_event(uuid,uuid,uuid,uuid,text,timestamptz,text,jsonb) from public,anon,authenticated;

create function public.admin_record_attendance(p_company uuid,p_employee uuid,p_data jsonb,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
declare tz text; v_session uuid; period public.payroll_periods; project uuid:=nullif(p_data->>'project_id','')::uuid;
 clock_in timestamptz:=nullif(p_data->>'clock_in','')::timestamptz; clock_out timestamptz:=nullif(p_data->>'clock_out','')::timestamptz;
 break_start timestamptz:=nullif(p_data->>'break_start','')::timestamptz; break_end timestamptz:=nullif(p_data->>'break_end','')::timestamptz; payload jsonb;
begin
 if not private.has_permission(p_company,'attendance.review') then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 or p_data is null or pg_column_size(p_data)>4000 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if clock_in is null or clock_out is null or clock_out<=clock_in or clock_out>clock_timestamp() or clock_out-clock_in>interval '24 hours'
  or (break_start is null)<>(break_end is null) or (break_start is not null and not (clock_in<break_start and break_start<break_end and break_end<clock_out)) then raise exception 'INVALID_TIMES' using errcode='22023'; end if;
 perform 1 from public.companies where id=p_company and status='active' for share;
 select timezone into tz from public.companies where id=p_company;
 perform 1 from public.employees where company_id=p_company and id=p_employee for update;
 if not found then raise exception 'DENIED' using errcode='42501'; end if;
 if project is not null and not exists(select 1 from public.projects where company_id=p_company and id=project) then raise exception 'DENIED' using errcode='42501'; end if;
 period:=private.period_for(p_company,(clock_in at time zone tz)::date);
 perform private.require_open_period(p_company,period.id);
 if exists(select 1 from public.attendance_sessions s where s.company_id=p_company and s.employee_id=p_employee and tstzrange(s.started_at,coalesce(s.ended_at,'infinity'::timestamptz),'[]')&&tstzrange(clock_in,clock_out,'[]')) then raise exception 'ATTENDANCE_OVERLAP' using errcode='23514'; end if;
 payload:=jsonb_build_object('admin_entry',true,'reason',trim(p_reason),'note',coalesce(p_data->>'note',''));
 insert into public.attendance_sessions(company_id,employee_id,state,started_at,ended_at,timezone,project_id) values(p_company,p_employee,'FINISHED',clock_in,clock_out,tz,project) returning id into v_session;
 perform private.admin_event(p_company,p_employee,v_session,project,'CLOCK_IN',clock_in,tz,payload);
 if break_start is not null then
  perform private.admin_event(p_company,p_employee,v_session,project,'BREAK_START',break_start,tz,payload);
  perform private.admin_event(p_company,p_employee,v_session,project,'BREAK_END',break_end,tz,payload);
 end if;
 perform private.admin_event(p_company,p_employee,v_session,project,'CLOCK_OUT',clock_out,tz,payload);
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'attendance.admin_entry','attendance_sessions',v_session,trim(p_reason),jsonb_build_object('after',jsonb_build_object('employee_id',p_employee,'clock_in',clock_in,'clock_out',clock_out,'break_start',break_start,'break_end',break_end)));
 return v_session;
end; $$;

create function public.admin_close_session(p_company uuid,p_session uuid,p_clock_out timestamptz,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare session public.attendance_sessions; last_at timestamptz; period public.payroll_periods; payload jsonb;
begin
 if not private.has_permission(p_company,'attendance.review') then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 or p_clock_out is null then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select * into session from public.attendance_sessions where company_id=p_company and id=p_session;
 if session.id is null then raise exception 'DENIED' using errcode='42501'; end if;
 perform 1 from public.employees where company_id=p_company and id=session.employee_id for update;
 select * into session from public.attendance_sessions where id=p_session for update;
 if session.state='FINISHED' then raise exception 'SESSION_CLOSED' using errcode='23514'; end if;
 select max(timestamp_server) into last_at from public.attendance_events where session_id=p_session;
 if p_clock_out<=coalesce(last_at,session.started_at) or p_clock_out>clock_timestamp() or p_clock_out-session.started_at>interval '24 hours' then raise exception 'INVALID_TIMES' using errcode='22023'; end if;
 period:=private.period_for(p_company,(session.started_at at time zone session.timezone)::date);
 perform private.require_open_period(p_company,period.id);
 payload:=jsonb_build_object('admin_entry',true,'reason',trim(p_reason));
 if session.state='BREAK' then perform private.admin_event(p_company,session.employee_id,p_session,session.project_id,'BREAK_END',p_clock_out,session.timezone,payload); end if;
 perform private.admin_event(p_company,session.employee_id,p_session,session.project_id,'CLOCK_OUT',p_clock_out,session.timezone,payload);
 update public.attendance_sessions set state='FINISHED',ended_at=p_clock_out,version=version+1 where id=p_session;
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'attendance.admin_close','attendance_sessions',p_session,trim(p_reason),jsonb_build_object('before',session.state,'after','FINISHED','clock_out',p_clock_out));
end; $$;

-- Cierre y reapertura auditados. Los adelantos pagados quedan descontados al cerrar.
create function public.set_payroll_period_state(p_company uuid,p_month date,p_action text,p_reason text,p_readiness integer default null) returns text language plpgsql security definer set search_path='' as $$
declare period public.payroll_periods; next_state text;
begin
 if not private.has_permission(p_company,case when p_action in ('close','reopen') then 'payroll.close' else 'payroll.manage' end) then raise exception 'DENIED' using errcode='42501'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 or p_month is null or (p_readiness is not null and p_readiness not between 0 and 100) then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 perform 1 from public.companies where id=p_company and status='active' for update;
 perform private.period_for(p_company,p_month);
 select * into period from public.payroll_periods where company_id=p_company and month=date_trunc('month',p_month)::date for update;
 next_state:=case
  when p_action='review' and period.state='OPEN' then 'REVIEW'
  when p_action='back_to_open' and period.state='REVIEW' then 'OPEN'
  when p_action='close' and period.state in ('OPEN','REVIEW') then 'CLOSED'
  when p_action='reopen' and period.state='CLOSED' then 'OPEN'
  else null end;
 if next_state is null then raise exception 'INVALID_TRANSITION' using errcode='23514'; end if;
 if next_state='CLOSED' then
  update public.novelties set status='DEDUCTED',version=version+1 where company_id=p_company and period_id=period.id and kind='ADVANCE' and status='PAID';
  update public.payroll_periods set state='CLOSED',closed_at=clock_timestamp(),close_revision=close_revision+1,readiness_score=p_readiness,version=version+1 where id=period.id;
 elsif p_action='reopen' then
  update public.novelties set status='PAID',version=version+1 where company_id=p_company and period_id=period.id and kind='ADVANCE' and status='DEDUCTED';
  update public.payroll_periods set state='OPEN',closed_at=null,version=version+1 where id=period.id;
 else
  update public.payroll_periods set state=next_state,version=version+1 where id=period.id;
 end if;
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'payroll_period.'||p_action,'payroll_periods',period.id,trim(p_reason),jsonb_build_object('before',period.state,'after',next_state,'readiness',p_readiness));
 return next_state;
end; $$;

-- Horas extra simples: inicio y término pasan a ser opcionales; la cantidad sigue siendo obligatoria.
do $$declare c text; begin
 select conname into c from pg_constraint where conrelid='public.novelties'::regclass and contype='c' and pg_get_constraintdef(oid) like '%requested_minutes > 0%';
 execute format('alter table public.novelties drop constraint %I',c);
end $$;
alter table public.novelties add constraint novelties_kind_amounts check(
 (kind='OVERTIME' and requested_minutes>0 and requested_amount=0)
 or (kind in ('EXPENSE','REIMBURSEMENT','ADVANCE','ALLOWANCE') and requested_amount>0 and requested_minutes=0)
 or (kind in ('LEAVE','ABSENCE','OTHER') and requested_amount=0 and requested_minutes=0));

-- Aprobación directa desde "Enviada": revisar ya no exige un paso intermedio.
create or replace function public.transition_novelty(p_company uuid,p_id uuid,p_version integer,p_action text,p_data jsonb,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare record public.novelties; requested_by_self boolean; amount bigint; minutes integer; next_status text;
begin
 if not private.is_member(p_company) then raise exception 'DENIED' using errcode='42501'; end if;
 perform 1 from public.companies where id=p_company and status='active' for update;
 select * into record from public.novelties where company_id=p_company and id=p_id;
 if record.id is null then raise exception 'DENIED' using errcode='42501'; end if;
 perform private.require_open_period(p_company,record.period_id);
 select * into record from public.novelties where id=p_id for update;
 requested_by_self:=record.created_by=auth.uid() or exists(select 1 from public.employees e where e.company_id=p_company and e.id=record.employee_id and e.user_id=auth.uid());
 if not (private.has_permission(p_company,'novelty.manage') or requested_by_self) then raise exception 'DENIED' using errcode='42501'; end if;
 if p_version is null or record.version<>p_version then raise exception 'STALE_VERSION' using errcode='40001'; end if;
 if p_reason is null or length(trim(p_reason)) not between 5 and 500 then raise exception 'REASON_REQUIRED' using errcode='22023'; end if;
 if p_action='submit' and requested_by_self and record.status='DRAFT' then next_status:='SUBMITTED';
 elsif p_action='cancel' and requested_by_self and record.status in ('DRAFT','SUBMITTED') then next_status:='CANCELLED';
 elsif p_action='start_review' and private.has_permission(p_company,'novelty.manage') and not requested_by_self and record.status='SUBMITTED' then next_status:='PENDING_REVIEW';
 elsif p_action in ('approve','reject') and private.has_permission(p_company,'novelty.manage') and not requested_by_self and record.status in ('SUBMITTED','PENDING_REVIEW') then
  if p_action='reject' then next_status:='REJECTED';
  else amount:=coalesce(nullif(p_data->>'approved_amount','')::bigint,0);minutes:=coalesce(nullif(p_data->>'approved_minutes','')::integer,0);
   if amount<0 or amount>record.requested_amount or minutes<0 or minutes>record.requested_minutes or (record.kind='OVERTIME' and minutes=0) or (record.kind in ('EXPENSE','REIMBURSEMENT','ADVANCE','ALLOWANCE') and amount=0) then raise exception 'INVALID_APPROVAL' using errcode='23514'; end if;
   next_status:=case when amount<record.requested_amount or minutes<record.requested_minutes then 'PARTIALLY_APPROVED' else 'APPROVED' end;
  end if;
 else raise exception 'INVALID_TRANSITION' using errcode='23514'; end if;
 update public.novelties set status=next_status,approved_amount=coalesce(amount,approved_amount),approved_minutes=coalesce(minutes,approved_minutes),approved_by=case when p_action in ('approve','reject') then auth.uid() else approved_by end,approved_at=case when p_action in ('approve','reject') then clock_timestamp() else approved_at end,version=version+1 where id=p_id;
 update public.payroll_periods set version=version+1 where id=record.period_id;
 insert into public.novelty_comments(company_id,novelty_id,author_id,body) values(p_company,p_id,auth.uid(),trim(p_reason));
 insert into public.audit_logs(company_id,actor_user_id,action,entity_type,entity_id,reason,changed_fields) values(p_company,auth.uid(),'novelty.'||p_action,'novelties',p_id,trim(p_reason),jsonb_build_object('before',record.status,'after',next_status));
end; $$;

revoke all on function public.update_company_settings(uuid,jsonb,text,text),public.save_payroll_item(uuid,jsonb,text),public.void_payroll_item(uuid,uuid,text),public.confirm_month(uuid,date,jsonb,text),public.admin_record_attendance(uuid,uuid,jsonb,text),public.admin_close_session(uuid,uuid,timestamptz,text),public.set_payroll_period_state(uuid,date,text,text,integer) from public,anon;
grant execute on function public.update_company_settings(uuid,jsonb,text,text),public.save_payroll_item(uuid,jsonb,text),public.void_payroll_item(uuid,uuid,text),public.confirm_month(uuid,date,jsonb,text),public.admin_record_attendance(uuid,uuid,jsonb,text),public.admin_close_session(uuid,uuid,timestamptz,text),public.set_payroll_period_state(uuid,date,text,text,integer) to authenticated;
commit;
