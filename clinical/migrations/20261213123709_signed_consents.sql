-- Consent evidence remains private, immutable after signing, and portable in backups.
begin;
alter table clinical_private.patients add constraint patients_owner_identity unique(clinician_id,id);
create table clinical_private.consent_models (
 id text not null check(id ~ '^[0-9a-f]{64}$'), clinician_id uuid not null references auth.users(id),
 payload_json text not null check(octet_length(payload_json)<=1500000), created_at timestamptz not null default statement_timestamp(),
 primary key(clinician_id,id)
);
create table clinical_private.consents (
 id uuid primary key, clinician_id uuid not null, patient_id uuid not null, model_id text not null,
 data_mode text not null check(data_mode in ('test','clinical')), payload_json text not null check(octet_length(payload_json)<=65536),
 content_sha256 text not null check(content_sha256 ~ '^[0-9a-f]{64}$'), signed_at timestamptz not null,
 revision integer not null default 1 check(revision in (1,2)), revoked_at timestamptz, revocation_json text, revocation_sha256 text,
 foreign key(clinician_id,patient_id) references clinical_private.patients(clinician_id,id),
 foreign key(clinician_id,model_id) references clinical_private.consent_models(clinician_id,id),
 check((revision=1 and revoked_at is null and revocation_json is null and revocation_sha256 is null) or
       (revision=2 and revoked_at>=signed_at and revocation_json is not null and revocation_sha256 ~ '^[0-9a-f]{64}$'))
);
create index consents_owner_patient_date on clinical_private.consents(clinician_id,patient_id,signed_at desc,id);
create index consents_owner_model on clinical_private.consents(clinician_id,model_id);
alter table clinical_private.consent_models enable row level security;
alter table clinical_private.consents enable row level security;
create policy deny_clients on clinical_private.consent_models as restrictive for all to anon,authenticated using(false) with check(false);
create policy deny_clients on clinical_private.consents as restrictive for all to anon,authenticated using(false) with check(false);
revoke all on clinical_private.consent_models,clinical_private.consents from public,anon,authenticated;

create function clinical_private.consent_hash(p_parts text[]) returns text language sql immutable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(string_agg(octet_length(v)::text||':'||v,'|' order by n),'UTF8')),'hex') from unnest(p_parts) with ordinality t(v,n)
$$;
create function clinical_private.consent_png(p_value text) returns boolean language plpgsql immutable set search_path=pg_catalog as $$
declare bytes bytea;
begin
 if p_value is null or left(p_value,22)<>'data:image/png;base64,' or length(p_value)>21870 then return false;end if;
 bytes:=decode(substring(p_value from 23),'base64');
 return octet_length(bytes) between 100 and 16384
 and replace(encode(bytes,'base64'),E'\n','')=substring(p_value from 23)
 and encode(substring(bytes from 1 for 24),'hex')='89504e470d0a1a0a0000000d4948445200000200000000a0';
exception when others then return false;end;$$;
create function clinical_private.consent_json(c clinical_private.consents) returns jsonb language sql stable set search_path=pg_catalog as $$
 select to_jsonb(c)||jsonb_build_object('signed_at',clinical_private.backup_time(c.signed_at),'revoked_at',clinical_private.backup_time(c.revoked_at))
$$;
create function clinical_private.consent_model_json(m clinical_private.consent_models) returns jsonb language sql stable set search_path=pg_catalog as $$
 select to_jsonb(m)||jsonb_build_object('created_at',clinical_private.backup_time(m.created_at))
$$;
create function clinical_private.consent_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if new.id is distinct from old.id or new.clinician_id is distinct from old.clinician_id or new.patient_id is distinct from old.patient_id
 or new.model_id is distinct from old.model_id or new.data_mode is distinct from old.data_mode or new.payload_json is distinct from old.payload_json
 or new.content_sha256 is distinct from old.content_sha256 or new.signed_at is distinct from old.signed_at or old.revision<>1 or new.revision<>2
 then raise exception 'Un documento firmado no se puede sustituir' using errcode='23514';end if;
 return new;
end;$$;
create trigger immutable_signed_consent before update on clinical_private.consents for each row execute function clinical_private.consent_immutable();
create function clinical_private.consent_mode_guard() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if new.data_mode='clinical' and old.data_mode<>'clinical' and exists(select 1 from clinical_private.consents where clinician_id=new.user_id and data_mode<>'clinical')
 then raise exception 'Retirar los consentimientos de prueba antes de activar la consulta' using errcode='23514';end if;
 return new;
end;$$;
create trigger no_test_consents_in_clinical_mode before update on clinical_private.authorized_clinicians for each row execute function clinical_private.consent_mode_guard();

alter table clinical_private.audit_events drop constraint audit_events_action_check;
alter table clinical_private.audit_events add constraint audit_events_action_check check(action in (
 'patient.list','patient.read','patient.create','patient.update','patient.archive','backup.export','agenda.read','appointment.create','appointment.update','appointment.cancel','appointment.complete','session.read','session.create','session.update','exercise.list','exercise.create','exercise.update','exercise.archive','consent.sign','consent.list','consent.read','consent.revoke'));
alter table clinical_private.audit_events drop constraint audit_entity_check;
alter table clinical_private.audit_events add constraint audit_entity_check check(coalesce(
 (action in ('patient.list','patient.read','patient.create','patient.update','patient.archive','backup.export','agenda.read','exercise.list','consent.list') and entity_type is null and entity_id is null)
 or (action like 'appointment.%' and entity_type='appointment' and entity_id is not null)
 or (action like 'session.%' and entity_type='session' and entity_id is not null)
 or (action in ('exercise.create','exercise.update','exercise.archive') and entity_type='exercise' and entity_id is not null and patient_id is null and revision>=1)
 or (action in ('consent.sign','consent.read','consent.revoke') and entity_type='consent' and entity_id is not null and patient_id is not null and revision in (1,2)),false));

create function clinical_private.clinical_consent_sign(p_patient_id uuid,p_id uuid,p_model_json text,p_payload_json text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();mode text;patient clinical_private.patients;saved clinical_private.consents;
 model jsonb;fields jsonb;model_id text;key text;limit_length integer;bytes bytea;field text;rect jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('consent:'||actor::text,0));
 select data_mode into mode from clinical_private.authorized_clinicians where user_id=actor;
 if p_id is null or p_patient_id is null or p_model_json is null or p_payload_json is null or octet_length(p_model_json)>1500000 or octet_length(p_payload_json)>65536 then raise exception 'Documento no válido' using errcode='22023';end if;
 model_id:=encode(sha256(convert_to(p_model_json,'UTF8')),'hex');
 -- A retry after a lost response returns the existing evidence, never a second signature.
 select * into saved from clinical_private.consents where id=p_id;
 if found then
   if saved.clinician_id<>actor or saved.patient_id<>p_patient_id then raise exception 'Documento no disponible' using errcode='42501';end if;
   if saved.model_id<>model_id or saved.payload_json<>p_payload_json or saved.data_mode<>mode then raise exception 'La petición ya se utilizó' using errcode='40001';end if;
   return clinical_private.consent_json(saved);
 end if;
 select * into patient from clinical_private.patients where id=p_patient_id and clinician_id=actor and archived_at is null for update;
 if not found then raise exception 'Paciente no disponible para firma' using errcode='22023';end if;
 model:=p_model_json::jsonb;fields:=p_payload_json::jsonb;
 if exists(select 1 from jsonb_each(model) v where v.key<>'layout' and jsonb_typeof(v.value)<>'string') then raise exception 'Modelo no válido' using errcode='22023';end if;
 if jsonb_typeof(model) is distinct from 'object' or (select count(*) from jsonb_object_keys(model))<>9
 or exists(select 1 from jsonb_object_keys(model) k where k not in ('format','key','version','label','pdf_base64','pdf_sha256','source','review_status','layout'))
 or model->>'format' is distinct from 'mlrehab-consent-model' or model->>'key' is null or model->>'key' not in ('antropometria','manipulacion','acupuntura','puncion-seca','electroterapia','electrolisis')
 or coalesce(model->>'version','') !~ '^[a-z0-9-]{1,60}$' or coalesce(length(model->>'label'),0) not between 1 and 100
 or coalesce(model->>'source','') not in ('owner-pdf','synthetic') or coalesce(model->>'review_status','') not in ('pending','reviewed')
 or coalesce(model->>'pdf_sha256','') !~ '^[0-9a-f]{64}$' or jsonb_typeof(model->'pdf_base64') is distinct from 'string'
 then raise exception 'Modelo no válido' using errcode='22023';end if;
 if mode='clinical' and (model->>'source'<>'owner-pdf' or model->>'review_status'<>'reviewed') then raise exception 'El modelo está pendiente de revisión para pacientes reales' using errcode='22023';end if;
 bytes:=decode(model->>'pdf_base64','base64');
 if octet_length(bytes)>1048576 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8') or replace(encode(bytes,'base64'),E'\n','')<>model->>'pdf_base64'
 or encode(sha256(bytes),'hex')<>model->>'pdf_sha256' then raise exception 'El PDF no coincide con su huella' using errcode='22023';end if;
 if jsonb_typeof(model->'layout') is distinct from 'object' or (select count(*) from jsonb_object_keys(model->'layout'))<>8 then raise exception 'Campos de modelo no válidos' using errcode='22023';end if;
 foreach field in array array['patient_name','representative_name','representative_id','diagnosis','patient_signature','clinician_signature','document_date','registration'] loop
  rect:=model->'layout'->field;
  if jsonb_typeof(rect) is distinct from 'array' or jsonb_array_length(rect)<>5 then raise exception 'Posición no válida' using errcode='22023';end if;
  if exists(select 1 from jsonb_array_elements(rect) v where jsonb_typeof(v)<>'number') or (rect->>0)::numeric not between 0 and 2 or (rect->>0)::numeric<>trunc((rect->>0)::numeric)
   or (rect->>1)::numeric<0 or (rect->>2)::numeric<0 or (rect->>3)::numeric<=0 or (rect->>4)::numeric<=0
   or (rect->>1)::numeric+(rect->>3)::numeric>596 or (rect->>2)::numeric+(rect->>4)::numeric>843 then raise exception 'Posición no válida' using errcode='22023';end if;
 end loop;
 if jsonb_typeof(fields) is distinct from 'object' or (select count(*) from jsonb_object_keys(fields))<>12
 or exists(select 1 from jsonb_object_keys(fields) k where k not in ('render_version','patient_name','representative_name','representative_id','diagnosis','clinician_name','registration','document_date','explanation','acknowledged','patient_signature','clinician_signature'))
 or fields->'render_version' is distinct from '1'::jsonb or fields->'acknowledged' is distinct from 'true'::jsonb then raise exception 'Datos de firma incompletos' using errcode='22023';end if;
 foreach key in array array['patient_name','representative_name','representative_id','diagnosis','clinician_name','registration','document_date','explanation'] loop
  limit_length:=case when key in ('patient_name','representative_name','clinician_name') then 180 when key='diagnosis' then 2000 when key='explanation' then 4000 else 40 end;
  if jsonb_typeof(fields->key) is distinct from 'string' or length(fields->>key)>limit_length or fields->>key<>btrim(fields->>key) or regexp_replace(fields->>key,E'[\n\r\t]','','g') ~ '[[:cntrl:]]' then raise exception 'Revisa los datos del documento' using errcode='22023';end if;
 end loop;
 if fields->>'patient_name'<>patient.payload->>'name' or length(fields->>'diagnosis')=0 or length(fields->>'clinician_name')=0 or length(fields->>'registration')=0
 or ((fields->>'representative_name'='')<>(fields->>'representative_id'=''))
 or fields->>'document_date' !~ '^\d{4}-\d\d-\d\d$' or (fields->>'document_date')::date<>(statement_timestamp() at time zone 'Europe/Madrid')::date
 or not clinical_private.consent_png(fields->>'patient_signature') or not clinical_private.consent_png(fields->>'clinician_signature') then raise exception 'Revisa los datos y las dos firmas' using errcode='22023';end if;
 if (select count(*) from clinical_private.consents where clinician_id=actor)>=500
 or (select count(*) from clinical_private.consent_models where clinician_id=actor)>=24 and not exists(select 1 from clinical_private.consent_models where clinician_id=actor and id=model_id)
 or (select coalesce(sum(octet_length(payload_json)),0) from clinical_private.consents where clinician_id=actor)+(select coalesce(sum(octet_length(payload_json)),0) from clinical_private.consent_models where clinician_id=actor)+octet_length(p_payload_json)+(case when exists(select 1 from clinical_private.consent_models where clinician_id=actor and id=model_id) then 0 else octet_length(p_model_json) end)>25165824
 then raise exception 'Se ha alcanzado el límite de consentimientos; no se ha eliminado ningún documento' using errcode='54000';end if;
 insert into clinical_private.consent_models(id,clinician_id,payload_json) values(model_id,actor,p_model_json) on conflict do nothing;
 saved.id:=p_id;saved.clinician_id:=actor;saved.patient_id:=p_patient_id;saved.model_id:=model_id;saved.data_mode:=mode;saved.payload_json:=p_payload_json;saved.signed_at:=statement_timestamp();saved.revision:=1;
 saved.content_sha256:=clinical_private.consent_hash(array['mlrehab-consent-1',p_id::text,actor::text,p_patient_id::text,model_id,mode,p_payload_json,clinical_private.backup_time(saved.signed_at)]);
 insert into clinical_private.consents select saved.*;
 insert into clinical_private.audit_events(actor_id,patient_id,action,entity_type,entity_id,revision) values(actor,p_patient_id,'consent.sign','consent',p_id,1);
 return clinical_private.consent_json(saved);
end;$$;

create function clinical_private.clinical_consent_list(p_patient_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();result jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('consent:'||actor::text,0));
 if not exists(select 1 from clinical_private.patients where clinician_id=actor and id=p_patient_id) then raise exception 'Paciente no disponible' using errcode='22023';end if;
 insert into clinical_private.audit_events(actor_id,patient_id,action) values(actor,p_patient_id,'consent.list');
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'model_id',c.model_id,'label',m.payload_json::jsonb->>'label','version',m.payload_json::jsonb->>'version','signed_at',clinical_private.backup_time(c.signed_at),'revision',c.revision,'revoked_at',clinical_private.backup_time(c.revoked_at)) order by c.signed_at desc,c.id),'[]'::jsonb) into result from clinical_private.consents c join clinical_private.consent_models m on m.clinician_id=c.clinician_id and m.id=c.model_id where c.clinician_id=actor and c.patient_id=p_patient_id;
 return result;
end;$$;
create function clinical_private.clinical_consent_get(p_patient_id uuid,p_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();c clinical_private.consents;m clinical_private.consent_models;
begin
 perform pg_advisory_xact_lock(hashtextextended('consent:'||actor::text,0));
 select * into c from clinical_private.consents where clinician_id=actor and patient_id=p_patient_id and id=p_id;
 if not found then raise exception 'Documento no disponible' using errcode='22023';end if;
 select * into m from clinical_private.consent_models where clinician_id=actor and id=c.model_id;
 insert into clinical_private.audit_events(actor_id,patient_id,action,entity_type,entity_id,revision) values(actor,p_patient_id,'consent.read','consent',p_id,c.revision);
 return jsonb_build_object('consent',clinical_private.consent_json(c),'model',clinical_private.consent_model_json(m));
end;$$;
create function clinical_private.clinical_consent_revoke(p_patient_id uuid,p_id uuid,p_revocation_json text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();c clinical_private.consents;r jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('consent:'||actor::text,0));
 if p_revocation_json is null or octet_length(p_revocation_json)>5000 then raise exception 'Revocación no válida' using errcode='22023';end if;
 r:=p_revocation_json::jsonb;
 if jsonb_typeof(r) is distinct from 'object' or (select count(*) from jsonb_object_keys(r))<>2 or jsonb_typeof(r->'requested_by') is distinct from 'string' or jsonb_typeof(r->'reason') is distinct from 'string'
 or coalesce(length(r->>'requested_by'),0) not between 1 and 180 or coalesce(length(r->>'reason'),0) not between 1 and 2000
 or r->>'requested_by'<>btrim(r->>'requested_by') or r->>'reason'<>btrim(r->>'reason') or ((r->>'requested_by')||(r->>'reason')) ~ '[[:cntrl:]]'
 then raise exception 'Revisa quién solicita la revocación y el motivo' using errcode='22023';end if;
 select * into c from clinical_private.consents where clinician_id=actor and patient_id=p_patient_id and id=p_id for update;
 if not found then raise exception 'Documento no disponible' using errcode='22023';end if;
 if c.revision=2 then
  if c.revocation_json<>p_revocation_json then raise exception 'El documento ya tiene otra revocación' using errcode='40001';end if;
  return clinical_private.consent_json(c);
 end if;
 update clinical_private.consents set revision=2,revoked_at=statement_timestamp(),revocation_json=p_revocation_json,
 revocation_sha256=clinical_private.consent_hash(array['mlrehab-consent-revocation-1',c.content_sha256,clinical_private.backup_time(statement_timestamp()),p_revocation_json]) where id=p_id returning * into c;
 insert into clinical_private.audit_events(actor_id,patient_id,action,entity_type,entity_id,revision) values(actor,p_patient_id,'consent.revoke','consent',p_id,2);
 return clinical_private.consent_json(c);
end;$$;

-- Keep legacy snapshots identical when no consent data or events exist.
alter function clinical_private.clinical_backup_export_test() rename to clinical_backup_export_core;
revoke all on function clinical_private.clinical_backup_export_core() from public,anon,authenticated;
create function clinical_private.clinical_backup_export_test() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();s jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('consent:'||actor::text,0));
 s:=clinical_private.clinical_backup_export_core();
 if not exists(select 1 from clinical_private.audit_events where actor_id=actor and action like 'consent.%') then return s;end if;
 s:=(s-'test_only')||jsonb_build_object('format','mlrehab-snapshot','version',7,'data_mode',case when s->>'version'='6' then 'clinical' else 'test' end,
 'consent_models',(select coalesce(jsonb_agg(clinical_private.consent_model_json(m) order by id),'[]'::jsonb) from clinical_private.consent_models m where clinician_id=actor),
 'consents',(select coalesce(jsonb_agg(clinical_private.consent_json(c) order by id),'[]'::jsonb) from clinical_private.consents c where clinician_id=actor));
 if octet_length(s::text)>33554432 then raise exception 'La copia completa supera 32 MiB; no se ha recortado' using errcode='54000';end if;
 return s;
end;$$;

revoke all on function clinical_private.clinical_consent_sign(uuid,uuid,text,text) from public,anon;
grant execute on function clinical_private.clinical_consent_sign(uuid,uuid,text,text) to authenticated;
create function public.clinical_consent_sign(p_patient_id uuid,p_id uuid,p_model_json text,p_payload_json text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_consent_sign(p_patient_id,p_id,p_model_json,p_payload_json)$$;
revoke all on function public.clinical_consent_sign(uuid,uuid,text,text) from public,anon;
grant execute on function public.clinical_consent_sign(uuid,uuid,text,text) to authenticated;

revoke all on function clinical_private.clinical_consent_list(uuid) from public,anon;
grant execute on function clinical_private.clinical_consent_list(uuid) to authenticated;
create function public.clinical_consent_list(p_patient_id uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_consent_list(p_patient_id)$$;
revoke all on function public.clinical_consent_list(uuid) from public,anon;
grant execute on function public.clinical_consent_list(uuid) to authenticated;

revoke all on function clinical_private.clinical_consent_get(uuid,uuid) from public,anon;
grant execute on function clinical_private.clinical_consent_get(uuid,uuid) to authenticated;
create function public.clinical_consent_get(p_patient_id uuid,p_id uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_consent_get(p_patient_id,p_id)$$;
revoke all on function public.clinical_consent_get(uuid,uuid) from public,anon;
grant execute on function public.clinical_consent_get(uuid,uuid) to authenticated;

revoke all on function clinical_private.clinical_consent_revoke(uuid,uuid,text) from public,anon;
grant execute on function clinical_private.clinical_consent_revoke(uuid,uuid,text) to authenticated;
create function public.clinical_consent_revoke(p_patient_id uuid,p_id uuid,p_revocation_json text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_consent_revoke(p_patient_id,p_id,p_revocation_json)$$;
revoke all on function public.clinical_consent_revoke(uuid,uuid,text) from public,anon;
grant execute on function public.clinical_consent_revoke(uuid,uuid,text) to authenticated;

grant execute on function clinical_private.clinical_backup_export_test() to authenticated;
create or replace function public.clinical_backup_export_test() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_backup_export_test()$$;
create or replace function clinical_private.clinical_backup_check_record(p_details jsonb, p_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid := clinical_private.require_clinician();
  mode text := (select data_mode from clinical_private.authorized_clinicians where user_id=actor);
  export_time timestamptz; saved clinical_private.backup_checks;
begin
  if p_request_id is null or p_details is null or jsonb_typeof(p_details)<>'object'
    or (select count(*) from jsonb_object_keys(p_details))<>7
    or exists(select 1 from jsonb_object_keys(p_details) k where k not in ('version','export_event_id','encrypted_sha256','location','independent_copy','phrase_separate','verified_elsewhere'))
    or (p_details->'version' is distinct from to_jsonb(case when mode='clinical' then 6 else 5 end) and p_details->'version' is distinct from '7'::jsonb)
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
