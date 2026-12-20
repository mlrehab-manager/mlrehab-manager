begin;
create table clinical_private.appointment_payments (
 appointment_id uuid primary key,clinician_id uuid not null,patient_id uuid not null,
 method text check(method in ('cash','bizum')),amount_cents integer not null check(amount_cents between 1 and 10000000),received boolean not null default false,
 revision integer not null check(revision between 1 and 2000),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 foreign key(appointment_id,clinician_id,patient_id) references clinical_private.appointments(id,clinician_id,patient_id),check(not received or method is not null)
);
create table clinical_private.payment_versions (
 appointment_id uuid not null references clinical_private.appointment_payments(appointment_id),revision integer not null,payload jsonb not null,created_at timestamptz not null default now(),primary key(appointment_id,revision)
);
create table clinical_private.billing_settings (
 clinician_id uuid primary key references clinical_private.authorized_clinicians(user_id),payload jsonb not null,revision integer not null check(revision between 1 and 2000),created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table clinical_private.billing_setting_versions (
 clinician_id uuid not null references clinical_private.billing_settings(clinician_id),revision integer not null,payload jsonb not null,created_at timestamptz not null default now(),primary key(clinician_id,revision)
);
create table clinical_private.invoices (
 id uuid primary key default gen_random_uuid(),clinician_id uuid not null,patient_id uuid not null,request_id uuid not null,
 data_mode text not null check(data_mode in ('test','clinical')),kind text not null check(kind in ('invoice','credit')),
 series text not null,year integer not null check(year between 2020 and 2100),sequence integer not null check(sequence between 1 and 999999),
 rectifies_id uuid unique references clinical_private.invoices(id),payload_json text not null check(octet_length(payload_json)<=131072),content_sha256 text not null check(content_sha256~'^[a-f0-9]{64}$'),created_at timestamptz not null default now(),
 foreign key(patient_id,clinician_id) references clinical_private.patients(id,clinician_id),unique(clinician_id,request_id),unique(clinician_id,series,year,sequence),check((kind='credit')=(rectifies_id is not null))
);
create index invoices_owner_patient on clinical_private.invoices(clinician_id,patient_id,created_at);
create index payments_owner on clinical_private.appointment_payments(clinician_id);
do $$declare t text;begin
 foreach t in array array['appointment_payments','payment_versions','billing_settings','billing_setting_versions','invoices'] loop
  execute format('alter table clinical_private.%I enable row level security',t);
  execute format('create policy deny_clients on clinical_private.%I as restrictive for all to anon,authenticated using(false) with check(false)',t);
  execute format('revoke all on clinical_private.%I from public,anon,authenticated',t);
 end loop;
end;$$;
create function clinical_private.billing_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$begin raise exception 'El registro emitido es inalterable; usa una rectificativa' using errcode='55000';end;$$;
revoke all on function clinical_private.billing_immutable() from public,anon,authenticated;
create trigger invoices_immutable before update or delete on clinical_private.invoices for each row execute function clinical_private.billing_immutable();
create trigger payment_versions_immutable before update or delete on clinical_private.payment_versions for each row execute function clinical_private.billing_immutable();
create trigger billing_setting_versions_immutable before update or delete on clinical_private.billing_setting_versions for each row execute function clinical_private.billing_immutable();

alter table clinical_private.audit_events drop constraint audit_events_action_check;
alter table clinical_private.audit_events add constraint audit_events_action_check check(action in (
 'patient.list','patient.read','patient.create','patient.update','patient.archive','backup.export','agenda.read','appointment.create','appointment.update','appointment.cancel','appointment.complete','session.read','session.create','session.update','exercise.list','exercise.create','exercise.update','exercise.archive','consent.sign','consent.list','consent.read','consent.revoke',
 'payment.read','payment.save','billing.read','billing.save','invoice.list','invoice.read','invoice.issue','invoice.credit'));
alter table clinical_private.audit_events drop constraint audit_entity_check;
alter table clinical_private.audit_events add constraint audit_entity_check check(coalesce(
 (action in ('patient.list','patient.read','patient.create','patient.update','patient.archive','backup.export','agenda.read','exercise.list','consent.list','billing.read','invoice.list') and entity_type is null and entity_id is null)
 or (action like 'appointment.%' and entity_type='appointment' and entity_id is not null)
 or (action like 'session.%' and entity_type='session' and entity_id is not null)
 or (action in ('exercise.create','exercise.update','exercise.archive') and entity_type='exercise' and entity_id is not null and patient_id is null and revision>=1)
 or (action in ('consent.sign','consent.read','consent.revoke') and entity_type='consent' and entity_id is not null and patient_id is not null and revision in (1,2))
 or (action like 'payment.%' and entity_type='payment' and entity_id is not null and patient_id is not null)
 or (action='billing.save' and entity_type='billing_settings' and entity_id=actor_id and patient_id is null and revision>=1)
 or (action in ('invoice.read','invoice.issue','invoice.credit') and entity_type='invoice' and entity_id is not null and patient_id is not null and revision=1),false));

create function clinical_private.payment_json(p clinical_private.appointment_payments) returns jsonb language sql stable set search_path=pg_catalog as $$select to_jsonb(p)||jsonb_build_object('created_at',clinical_private.backup_time(p.created_at),'updated_at',clinical_private.backup_time(p.updated_at))$$;
create function clinical_private.billing_settings_json(p clinical_private.billing_settings) returns jsonb language sql stable set search_path=pg_catalog as $$select jsonb_build_object('clinician_id',p.clinician_id,'payload_json',p.payload::text,'revision',p.revision,'created_at',clinical_private.backup_time(p.created_at),'updated_at',clinical_private.backup_time(p.updated_at))$$;
create function clinical_private.invoice_json(p clinical_private.invoices) returns jsonb language sql stable set search_path=pg_catalog as $$select to_jsonb(p)||jsonb_build_object('created_at',clinical_private.backup_time(p.created_at))$$;
revoke all on function clinical_private.payment_json(clinical_private.appointment_payments),clinical_private.billing_settings_json(clinical_private.billing_settings),clinical_private.invoice_json(clinical_private.invoices) from public,anon,authenticated;
create function clinical_private.appointment_is_invoiced(p_actor uuid,p_appointment uuid) returns boolean language sql stable set search_path=pg_catalog as $$
 select exists(select 1 from clinical_private.invoices i where clinician_id=p_actor and kind='invoice' and not exists(select 1 from clinical_private.invoices c where c.rectifies_id=i.id)
 and exists(select 1 from jsonb_array_elements(i.payload_json::jsonb->'lines') l where l->>'appointment_id'=p_appointment::text))
$$;
revoke all on function clinical_private.appointment_is_invoiced(uuid,uuid) from public,anon,authenticated;
create function clinical_private.clinical_payment_get(p_appointment_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();a clinical_private.appointments;p clinical_private.appointment_payments;begin
 select ap.* into a from clinical_private.appointments ap join clinical_private.patients pt on pt.id=ap.patient_id where ap.id=p_appointment_id and ap.clinician_id=actor and clinical_private.patient_in_mode(pt.payload,actor);
 if not found then raise exception 'Cita no disponible' using errcode='42501';end if;
 select * into p from clinical_private.appointment_payments where appointment_id=a.id and clinician_id=actor;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,a.patient_id,'payment.read',p.revision,'payment',a.id);
 return jsonb_build_object('payment',case when p.appointment_id is null then null else clinical_private.payment_json(p) end,'invoiced',clinical_private.appointment_is_invoiced(actor,a.id),'cancelled',a.status='cancelled');
end;$$;
create function clinical_private.clinical_payment_save(p_appointment_id uuid,p_expected_revision integer,p_method text,p_amount_cents integer,p_received boolean) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();a clinical_private.appointments;p clinical_private.appointment_payments;begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 if p_amount_cents is null or p_amount_cents not between 1 and 10000000 or p_received is null or (p_method is not null and p_method not in ('cash','bizum')) or (p_received and p_method is null) then raise exception 'Cobro no válido' using errcode='22023';end if;
 select ap.* into a from clinical_private.appointments ap join clinical_private.patients pt on pt.id=ap.patient_id where ap.id=p_appointment_id and ap.clinician_id=actor and clinical_private.patient_in_mode(pt.payload,actor) for update of ap;
 if not found then raise exception 'Cita no disponible' using errcode='42501';end if;
 if a.status='cancelled' then raise exception 'La cita está cancelada' using errcode='22023';end if;
 select * into p from clinical_private.appointment_payments where appointment_id=a.id for update;
 if p.revision is distinct from p_expected_revision then raise exception 'El cobro ha cambiado; recarga' using errcode='40001';end if;
 if clinical_private.appointment_is_invoiced(actor,a.id) and p_amount_cents is distinct from coalesce(p.amount_cents,3500) then raise exception 'Importe facturado; emite una rectificativa antes de cambiarlo' using errcode='55000';end if;
 insert into clinical_private.appointment_payments(appointment_id,clinician_id,patient_id,method,amount_cents,received,revision) values(a.id,actor,a.patient_id,p_method,p_amount_cents,p_received,1)
 on conflict(appointment_id) do update set method=excluded.method,amount_cents=excluded.amount_cents,received=excluded.received,revision=clinical_private.appointment_payments.revision+1,updated_at=now() returning * into p;
 insert into clinical_private.payment_versions values(p.appointment_id,p.revision,clinical_private.payment_json(p),now());
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,a.patient_id,'payment.save',p.revision,'payment',a.id);
 return clinical_private.payment_json(p);
end;$$;
create function clinical_private.validate_billing_profile(p jsonb) returns void language plpgsql immutable set search_path=pg_catalog as $$
declare k text;n integer;begin
 if p is null or jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p))<>6 or exists(select 1 from jsonb_object_keys(p) as keys(key) where keys.key not in ('name','nif','address','email','registration','series')) then raise exception 'Datos fiscales incompletos' using errcode='22023';end if;
 foreach k in array array['name','nif','address','email','registration','series'] loop
  n:=case k when 'name' then 180 when 'nif' then 20 when 'address' then 500 when 'email' then 254 when 'registration' then 40 else 12 end;
  if jsonb_typeof(p->k) is distinct from 'string' or length(p->>k) not between 1 and n or (p->>k)<>btrim(p->>k) or (p->>k)~'[[:cntrl:]]' then raise exception 'Datos fiscales no válidos' using errcode='22023';end if;
 end loop;
 if p->>'nif' !~ '^[A-Z0-9]{3,20}$' or p->>'series' !~ '^[A-Z][A-Z0-9-]{1,11}$' or p->>'email' !~ '^[^[:space:]]+@[^[:space:]]+[.][^[:space:]]+$' then raise exception 'Revisa NIF, correo y serie' using errcode='22023';end if;
end;$$;
revoke all on function clinical_private.validate_billing_profile(jsonb) from public,anon,authenticated;
create function clinical_private.clinical_billing_settings_get() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();p clinical_private.billing_settings;defaults jsonb;begin
 select * into p from clinical_private.billing_settings where clinician_id=actor;
 select payload_json::jsonb->'profile' into defaults from clinical_private.practice_configurations where clinician_id=actor;
 insert into clinical_private.audit_events(actor_id,action) values(actor,'billing.read');
 return jsonb_build_object('settings',case when p.clinician_id is null then null else clinical_private.billing_settings_json(p) end,'defaults',defaults,'default_fee_cents',3500);
end;$$;
create function clinical_private.clinical_billing_settings_save(p_expected_revision integer,p_profile jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();p clinical_private.billing_settings;begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));perform clinical_private.validate_billing_profile(p_profile);
 select * into p from clinical_private.billing_settings where clinician_id=actor for update;
 if p.revision is distinct from p_expected_revision then raise exception 'Configuración antigua' using errcode='40001';end if;
 insert into clinical_private.billing_settings(clinician_id,payload,revision) values(actor,p_profile,1) on conflict(clinician_id) do update set payload=excluded.payload,revision=clinical_private.billing_settings.revision+1,updated_at=now() returning * into p;
 insert into clinical_private.billing_setting_versions values(actor,p.revision,p.payload,now());
 insert into clinical_private.audit_events(actor_id,action,revision,entity_type,entity_id) values(actor,'billing.save',p.revision,'billing_settings',actor);
 return clinical_private.billing_settings_json(p);
end;$$;
create function clinical_private.billing_month(p_month text) returns date language plpgsql immutable set search_path=pg_catalog as $$declare d date;begin
 if p_month is null or p_month !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'Mes no válido' using errcode='22023';end if;
 d:=(p_month||'-01')::date;return d;
end;$$;
revoke all on function clinical_private.billing_month(text) from public,anon,authenticated;
create function clinical_private.clinical_billing_month(p_month text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();d date:=clinical_private.billing_month(p_month);result jsonb;begin
 select jsonb_build_object('month',p_month,'sessions',coalesce(jsonb_agg(jsonb_build_object('appointment_id',a.id,'patient_id',a.patient_id,'patient_name',p.payload->>'name','patient_revision',p.revision,'service_on',to_char(a.starts_at at time zone 'Europe/Madrid','YYYY-MM-DD'),'amount_cents',coalesce(pay.amount_cents,3500),'method',pay.method,'received',coalesce(pay.received,false),'payment_revision',pay.revision,'invoiced',clinical_private.appointment_is_invoiced(actor,a.id)) order by a.starts_at,a.id),'[]'::jsonb)) into result
 from clinical_private.appointments a join clinical_private.patients p on p.id=a.patient_id left join clinical_private.appointment_payments pay on pay.appointment_id=a.id
 where a.clinician_id=actor and clinical_private.patient_in_mode(p.payload,actor) and a.status='completed' and a.starts_at>=d::timestamp at time zone 'Europe/Madrid' and a.starts_at<(d+interval '1 month')::timestamp at time zone 'Europe/Madrid';
 insert into clinical_private.audit_events(actor_id,action) values(actor,'invoice.list');return result;
end;$$;
create function clinical_private.invoice_build(p_actor uuid,p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare d date:=clinical_private.billing_month(p_month);pt clinical_private.patients;settings clinical_private.billing_settings;a clinical_private.appointments;pay clinical_private.appointment_payments;entry jsonb;lines jsonb:='[]';total bigint:=0;seen uuid[]:='{}';target_id uuid;begin
 if jsonb_typeof(p_selection) is distinct from 'array' or jsonb_array_length(p_selection) not between 1 and 100 then raise exception 'Selecciona entre 1 y 100 sesiones' using errcode='22023';end if;
 select * into pt from clinical_private.patients where id=p_patient_id and clinician_id=p_actor and clinical_private.patient_in_mode(payload,p_actor);
 if not found then raise exception 'Paciente no disponible' using errcode='42501';end if;
 if pt.revision is distinct from p_patient_revision then raise exception 'La ficha ha cambiado' using errcode='40001';end if;
 if coalesce(length(pt.payload->>'dni'),0)<3 or coalesce(length(pt.payload->>'address'),0)<1 then raise exception 'Completa DNI/NIF y domicilio del paciente' using errcode='22023';end if;
 select * into settings from clinical_private.billing_settings where clinician_id=p_actor;
 if not found then raise exception 'Completa tus datos fiscales' using errcode='22023';end if;
 if settings.revision is distinct from p_settings_revision then raise exception 'Datos fiscales antiguos' using errcode='40001';end if;
 for entry in select value from jsonb_array_elements(p_selection) loop
  if jsonb_typeof(entry)<>'object' or (select count(*) from jsonb_object_keys(entry))<>2 or not (entry ? 'appointment_id' and entry ? 'payment_revision') then raise exception 'Selección no válida' using errcode='22023';end if;
  target_id:=(entry->>'appointment_id')::uuid;
  if target_id=any(seen) then raise exception 'Sesión repetida' using errcode='22023';end if;seen:=array_append(seen,target_id);
  select ap.* into a from clinical_private.appointments ap where ap.id=target_id and ap.clinician_id=p_actor and ap.patient_id=p_patient_id;
  if not found then raise exception 'Sesión no disponible' using errcode='42501';end if;
  if a.status<>'completed' or a.starts_at<d::timestamp at time zone 'Europe/Madrid' or a.starts_at>=(d+interval '1 month')::timestamp at time zone 'Europe/Madrid' then raise exception 'La sesión debe estar realizada y pertenecer al mes' using errcode='22023';end if;
  if clinical_private.appointment_is_invoiced(p_actor,a.id) then raise exception 'Una sesión ya está facturada' using errcode='23505';end if;
  select * into pay from clinical_private.appointment_payments where appointment_id=a.id;
  if pay.revision is distinct from (entry->>'payment_revision')::integer then raise exception 'El cobro ha cambiado' using errcode='40001';end if;
  total:=total+coalesce(pay.amount_cents,3500);
  lines:=lines||jsonb_build_array(jsonb_build_object('appointment_id',a.id,'service_on',to_char(a.starts_at at time zone 'Europe/Madrid','YYYY-MM-DD'),'description','Fisioterapia asistencial','quantity',1,'amount_cents',coalesce(pay.amount_cents,3500),'method',pay.method,'received',coalesce(pay.received,false)));
 end loop;
 return jsonb_build_object('format','mlrehab-invoice','version',1,'number',null,'kind','invoice','issued_on',to_char(now() at time zone 'Europe/Madrid','YYYY-MM-DD'),'period',p_month,'issuer',settings.payload,'recipient',jsonb_build_object('name',pt.payload->>'name','tax_id',pt.payload->>'dni','address',pt.payload->>'address'),'lines',lines,'currency','EUR','vat_exemption','Operación exenta de IVA conforme al artículo 20.Uno.3º de la Ley 37/1992.','total_cents',total,'rectifies',null,'reason',null);
end;$$;
revoke all on function clinical_private.invoice_build(uuid,uuid,text,jsonb,integer,integer) from public,anon,authenticated;
create function clinical_private.clinical_invoice_preview(p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();result jsonb;begin
 result:=clinical_private.invoice_build(actor,p_patient_id,p_month,p_selection,p_patient_revision,p_settings_revision);
 insert into clinical_private.audit_events(actor_id,action) values(actor,'invoice.list');return result;
end;$$;
create function clinical_private.clinical_invoice_issue(p_request_id uuid,p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();saved clinical_private.invoices;value jsonb;v_series text;yr integer;seq integer;begin
 if p_request_id is null then raise exception 'Falta identificador de solicitud' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 select * into saved from clinical_private.invoices where clinician_id=actor and request_id=p_request_id;
 if found then
  if saved.kind<>'invoice' or saved.patient_id<>p_patient_id or saved.payload_json::jsonb->>'period'<>p_month or (select array_agg(l->>'appointment_id' order by l->>'appointment_id') from jsonb_array_elements(saved.payload_json::jsonb->'lines') l) is distinct from (select array_agg(l->>'appointment_id' order by l->>'appointment_id') from jsonb_array_elements(p_selection) l) then raise exception 'La solicitud se reutilizó con otra selección' using errcode='22023';end if;
  return clinical_private.invoice_json(saved);
 end if;
 value:=clinical_private.invoice_build(actor,p_patient_id,p_month,p_selection,p_patient_revision,p_settings_revision);v_series:=value->'issuer'->>'series';yr:=extract(year from now() at time zone 'Europe/Madrid');
 select coalesce(max(i.sequence),0)+1 into seq from clinical_private.invoices i where clinician_id=actor and i.series=v_series and i.year=yr;
 value:=jsonb_set(value,'{number}',to_jsonb(v_series||'-'||yr||'-'||lpad(seq::text,6,'0')));
 insert into clinical_private.invoices(clinician_id,patient_id,request_id,data_mode,kind,series,year,sequence,payload_json,content_sha256) values(actor,p_patient_id,p_request_id,(select data_mode from clinical_private.authorized_clinicians where user_id=actor),'invoice',v_series,yr,seq,value::text,encode(sha256(convert_to(value::text,'UTF8')),'hex')) returning * into saved;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,p_patient_id,'invoice.issue',1,'invoice',saved.id);
 return clinical_private.invoice_json(saved);
end;$$;
create function clinical_private.clinical_invoice_credit(p_id uuid,p_request_id uuid,p_reason text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();original clinical_private.invoices;saved clinical_private.invoices;value jsonb;v_series text;yr integer;seq integer;begin
 if p_request_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 500 or p_reason~'[[:cntrl:]]' then raise exception 'Indica el motivo de la rectificación' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 select * into saved from clinical_private.invoices where clinician_id=actor and request_id=p_request_id;
 if found then
  if saved.rectifies_id is distinct from p_id or saved.payload_json::jsonb->>'reason'<>btrim(p_reason) then raise exception 'Solicitud distinta' using errcode='22023';end if;
  return clinical_private.invoice_json(saved);
 end if;
 select * into original from clinical_private.invoices where id=p_id and clinician_id=actor and kind='invoice';
 if not found then raise exception 'Factura no disponible' using errcode='42501';end if;
 if exists(select 1 from clinical_private.invoices where rectifies_id=p_id) then raise exception 'La factura ya está rectificada' using errcode='23505';end if;
 value:=original.payload_json::jsonb;v_series:=(value->'issuer'->>'series')||'-R';yr:=extract(year from now() at time zone 'Europe/Madrid');
 select coalesce(max(i.sequence),0)+1 into seq from clinical_private.invoices i where clinician_id=actor and i.series=v_series and i.year=yr;
 value:=value||jsonb_build_object('kind','credit','number',v_series||'-'||yr||'-'||lpad(seq::text,6,'0'),'issued_on',to_char(now() at time zone 'Europe/Madrid','YYYY-MM-DD'),'total_cents',-(value->>'total_cents')::bigint,'rectifies',jsonb_build_object('id',original.id,'number',value->>'number','issued_on',value->>'issued_on'),'reason',btrim(p_reason),'lines',(select jsonb_agg(l||jsonb_build_object('amount_cents',-(l->>'amount_cents')::integer) order by n) from jsonb_array_elements(value->'lines') with ordinality x(l,n)));
 insert into clinical_private.invoices(clinician_id,patient_id,request_id,data_mode,kind,series,year,sequence,rectifies_id,payload_json,content_sha256) values(actor,original.patient_id,p_request_id,original.data_mode,'credit',v_series,yr,seq,original.id,value::text,encode(sha256(convert_to(value::text,'UTF8')),'hex')) returning * into saved;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,saved.patient_id,'invoice.credit',1,'invoice',saved.id);return clinical_private.invoice_json(saved);
end;$$;
create function clinical_private.clinical_invoice_list(p_month text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();d date:=clinical_private.billing_month(p_month);result jsonb;begin
 select coalesce(jsonb_agg(clinical_private.invoice_json(i) order by i.created_at,i.id),'[]'::jsonb) into result from clinical_private.invoices i where clinician_id=actor and payload_json::jsonb->>'period'=p_month;
 insert into clinical_private.audit_events(actor_id,action) values(actor,'invoice.list');return result;
end;$$;
create function clinical_private.clinical_invoice_get(p_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();p clinical_private.invoices;begin
 select * into p from clinical_private.invoices where id=p_id and clinician_id=actor;if not found then raise exception 'Factura no disponible' using errcode='42501';end if;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,p.patient_id,'invoice.read',1,'invoice',p.id);return clinical_private.invoice_json(p);
end;$$;

alter function clinical_private.clinical_backup_export_test() rename to clinical_backup_export_before_billing;
revoke all on function clinical_private.clinical_backup_export_before_billing() from public,anon,authenticated;
create function clinical_private.clinical_backup_export_test() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();s jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));s:=clinical_private.clinical_backup_export_before_billing();
 if not exists(select 1 from clinical_private.audit_events where actor_id=actor and action ~ '^(payment|billing|invoice)[.]') then return s;end if;
 s:=(s-'test_only')||jsonb_build_object('format','mlrehab-snapshot','version',8,'data_mode',coalesce(s->>'data_mode',case when s->>'version'='6' then 'clinical' else 'test' end),
 'consent_models',coalesce(s->'consent_models','[]'::jsonb),'consents',coalesce(s->'consents','[]'::jsonb),
 'appointment_payments',(select coalesce(jsonb_agg(clinical_private.payment_json(p) order by appointment_id),'[]'::jsonb) from clinical_private.appointment_payments p where clinician_id=actor),
 'payment_versions',(select coalesce(jsonb_agg(jsonb_build_object('appointment_id',v.appointment_id,'revision',v.revision,'payload_json',v.payload::text,'created_at',clinical_private.backup_time(v.created_at)) order by v.appointment_id,v.revision),'[]'::jsonb) from clinical_private.payment_versions v join clinical_private.appointment_payments p using(appointment_id) where p.clinician_id=actor),
 'billing_settings',(select coalesce(jsonb_agg(clinical_private.billing_settings_json(p) order by clinician_id),'[]'::jsonb) from clinical_private.billing_settings p where clinician_id=actor),
 'billing_setting_versions',(select coalesce(jsonb_agg(jsonb_build_object('clinician_id',clinician_id,'revision',revision,'payload_json',payload::text,'created_at',clinical_private.backup_time(created_at)) order by revision),'[]'::jsonb) from clinical_private.billing_setting_versions where clinician_id=actor),
 'invoices',(select coalesce(jsonb_agg(clinical_private.invoice_json(i) order by created_at,id),'[]'::jsonb) from clinical_private.invoices i where clinician_id=actor));
 if octet_length(s::text)>33554432 then raise exception 'La copia completa supera 32 MiB; no se ha recortado' using errcode='54000';end if;
 return s;
end;$$;
grant execute on function clinical_private.clinical_backup_export_test() to authenticated;
create or replace function public.clinical_backup_export_test() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_backup_export_test()$$;
revoke all on function clinical_private.clinical_backup_export_test() from public,anon;

-- Public invoker wrappers retain the existing admitted AAL2 boundary in private functions.
create function public.clinical_payment_get(p_appointment_id uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_payment_get(p_appointment_id)$$;
create function public.clinical_payment_save(p_appointment_id uuid,p_expected_revision integer,p_method text,p_amount_cents integer,p_received boolean) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_payment_save(p_appointment_id,p_expected_revision,p_method,p_amount_cents,p_received)$$;
create function public.clinical_billing_settings_get() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_billing_settings_get()$$;
create function public.clinical_billing_settings_save(p_expected_revision integer,p_profile jsonb) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_billing_settings_save(p_expected_revision,p_profile)$$;
create function public.clinical_billing_month(p_month text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_billing_month(p_month)$$;
create function public.clinical_invoice_preview(p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_invoice_preview(p_patient_id,p_month,p_selection,p_patient_revision,p_settings_revision)$$;
create function public.clinical_invoice_issue(p_request_id uuid,p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_invoice_issue(p_request_id,p_patient_id,p_month,p_selection,p_patient_revision,p_settings_revision)$$;
create function public.clinical_invoice_credit(p_id uuid,p_request_id uuid,p_reason text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_invoice_credit(p_id,p_request_id,p_reason)$$;
create function public.clinical_invoice_list(p_month text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_invoice_list(p_month)$$;
create function public.clinical_invoice_get(p_id uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_invoice_get(p_id)$$;
do $$declare f record;begin
 for f in select p.oid::regprocedure fn from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','clinical_private') and p.proname in ('clinical_payment_get','clinical_payment_save','clinical_billing_settings_get','clinical_billing_settings_save','clinical_billing_month','clinical_invoice_preview','clinical_invoice_issue','clinical_invoice_credit','clinical_invoice_list','clinical_invoice_get') loop
  execute format('revoke all on function %s from public,anon',f.fn);execute format('grant execute on function %s to authenticated',f.fn);
 end loop;
end;$$;
create or replace function clinical_private.clinical_backup_check_record(p_details jsonb, p_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid := clinical_private.require_clinician();
  mode text := (select data_mode from clinical_private.authorized_clinicians where user_id=actor);
  export_time timestamptz; saved clinical_private.backup_checks;
begin
  if p_request_id is null or p_details is null or jsonb_typeof(p_details)<>'object'
    or (select count(*) from jsonb_object_keys(p_details))<>7
    or exists(select 1 from jsonb_object_keys(p_details) k where k not in ('version','export_event_id','encrypted_sha256','location','independent_copy','phrase_separate','verified_elsewhere'))
    or (p_details->'version' is distinct from to_jsonb(case when mode='clinical' then 6 else 5 end) and p_details->'version' is distinct from '7'::jsonb and p_details->'version' is distinct from '8'::jsonb)
    or jsonb_typeof(p_details->'export_event_id') is distinct from 'string' or p_details->>'export_event_id' !~ '^[1-9][0-9]{0,18}$'
    or jsonb_typeof(p_details->'encrypted_sha256') is distinct from 'string' or p_details->>'encrypted_sha256' !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_details->'location') is distinct from 'string' or p_details->>'location' not in ('this_device','icloud_drive','computer','disconnected_drive')
    or jsonb_typeof(p_details->'independent_copy') is distinct from 'boolean'
    or jsonb_typeof(p_details->'phrase_separate') is distinct from 'boolean'
    or jsonb_typeof(p_details->'verified_elsewhere') is distinct from 'boolean'
  then raise exception 'Comprobación no válida' using errcode='22023';end if;
  -- Compare text to avoid accepting overflow, fractional or floating-point event identifiers.
  select created_at into export_time from clinical_private.audit_events
    where actor_id=actor and action='backup.export' and id::text=p_details->>'export_event_id';
  if not found then raise exception 'Exportación no disponible para esta cuenta' using errcode='22023';end if;
  perform pg_advisory_xact_lock(hashtextextended('backup-check:'||actor::text,0));
  select * into saved from clinical_private.backup_checks where id=p_request_id;
  if found then
    if saved.clinician_id<>actor then raise exception 'Petición no disponible' using errcode='42501';end if;
    if saved.data_mode<>mode or saved.details is distinct from p_details then raise exception 'La petición ya se utilizó con otra comprobación' using errcode='40001';end if;
  else
    insert into clinical_private.backup_checks(id,clinician_id,data_mode,details,exported_at)
      values(p_request_id,actor,mode,p_details,export_time) returning * into saved;
  end if;
  return jsonb_build_object('id',saved.id,'data_mode',saved.data_mode,'details',saved.details,'exported_at',clinical_private.backup_time(saved.exported_at),'checked_at',clinical_private.backup_time(saved.checked_at));
end;$$;

commit;
