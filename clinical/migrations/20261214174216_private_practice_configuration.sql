-- Private operational configuration for an independently hosted frontend.
-- Contains professional profile, blank masters and information documents, never patient records.
begin;
create table clinical_private.practice_configurations (
 clinician_id uuid primary key references auth.users(id),
 payload_json text not null check(octet_length(payload_json)<=16777216),
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 revision integer not null check(revision>=1),
 updated_at timestamptz not null default statement_timestamp()
);
create table clinical_private.practice_configuration_events (
 id bigint generated always as identity primary key,
 actor_id uuid not null references auth.users(id),
 action text not null check(action in ('configuration.status','configuration.read','configuration.write')),
 part text check(length(part)<=80),revision integer,sha256 text,
 occurred_at timestamptz not null default statement_timestamp()
);
create index practice_configuration_events_actor_time on clinical_private.practice_configuration_events(actor_id,occurred_at desc,id);
alter table clinical_private.practice_configurations enable row level security;
alter table clinical_private.practice_configuration_events enable row level security;
create policy deny_clients on clinical_private.practice_configurations as restrictive for all to anon,authenticated using(false) with check(false);
create policy deny_clients on clinical_private.practice_configuration_events as restrictive for all to anon,authenticated using(false) with check(false);
revoke all on clinical_private.practice_configurations,clinical_private.practice_configuration_events from public,anon,authenticated;
revoke all on sequence clinical_private.practice_configuration_events_id_seq from public,anon,authenticated;

create function clinical_private.validate_practice_configuration(p_payload text) returns jsonb
language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare data jsonb;profile jsonb;model jsonb;doc jsonb;raw_model text;field text;name text;rect jsonb;bytes bytea;seen text[]:='{}';
begin
 if p_payload is null or octet_length(p_payload)>16777216 then raise exception 'Configuración demasiado grande' using errcode='54000';end if;
 data:=p_payload::jsonb;profile:=data->'profile';
 if jsonb_typeof(data) is distinct from 'object' or (select count(*) from jsonb_object_keys(data))<>4
 or exists(select 1 from jsonb_object_keys(data) k where k not in ('format','profile','models','documents'))
 or data->>'format' is distinct from 'mlrehab-practice-configuration-v1'
 or jsonb_typeof(profile) is distinct from 'object' or (select count(*) from jsonb_object_keys(profile))<>4
 or exists(select 1 from jsonb_object_keys(profile) k where k not in ('name','registration','address','email'))
 or exists(select 1 from jsonb_each(profile) v where jsonb_typeof(v.value)<>'string' or length(btrim(v.value#>>'{}'))=0 or (v.value#>>'{}')<>btrim(v.value#>>'{}') or (v.value#>>'{}') ~ '[[:cntrl:]]')
 or length(profile->>'name')>180 or length(profile->>'registration')>40 or length(profile->>'address')>500 or length(profile->>'email')>254
 or (profile->>'email') !~ '^[^[:space:]]+@[^[:space:]]+[.][^[:space:]]+$'
 or jsonb_typeof(data->'models') is distinct from 'array' or jsonb_array_length(data->'models')<>6
 or exists(select 1 from jsonb_array_elements(data->'models') v where jsonb_typeof(v)<>'string')
 then raise exception 'Configuración de consulta no válida' using errcode='22023';end if;
 for raw_model in select value#>>'{}' from jsonb_array_elements(data->'models') loop
  if octet_length(raw_model)>1500000 then raise exception 'Modelo demasiado grande' using errcode='54000';end if;
  model:=raw_model::jsonb;
  if jsonb_typeof(model) is distinct from 'object' or (select count(*) from jsonb_object_keys(model))<>9
  or exists(select 1 from jsonb_object_keys(model) k where k not in ('format','key','version','label','pdf_base64','pdf_sha256','source','review_status','layout'))
  or exists(select 1 from jsonb_each(model) v where v.key<>'layout' and jsonb_typeof(v.value)<>'string')
  or model->>'format' is distinct from 'mlrehab-consent-model'
  or coalesce(model->>'key','') not in ('antropometria','manipulacion','acupuntura','puncion-seca','electroterapia','electrolisis')
  or model->>'key'=any(seen) or coalesce(model->>'version','') !~ '^[a-z0-9-]{1,60}$'
  or coalesce(length(model->>'label'),0) not between 1 and 100
  or coalesce(model->>'source','') not in ('owner-pdf','synthetic') or coalesce(model->>'review_status','') not in ('pending','reviewed')
  or coalesce(model->>'pdf_sha256','') !~ '^[0-9a-f]{64}$'
  or jsonb_typeof(model->'layout') is distinct from 'object' or (select count(*) from jsonb_object_keys(model->'layout'))<>8
  or exists(select 1 from jsonb_object_keys(model->'layout') k where k not in ('patient_name','representative_name','representative_id','diagnosis','patient_signature','clinician_signature','document_date','registration'))
  then raise exception 'Modelo no válido' using errcode='22023';end if;
  bytes:=decode(model->>'pdf_base64','base64');
  if octet_length(bytes) not between 5 and 1048576 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8')
  or replace(encode(bytes,'base64'),E'\n','')<>model->>'pdf_base64'
  or encode(sha256(bytes),'hex')<>model->>'pdf_sha256' then raise exception 'La huella del modelo no coincide' using errcode='22023';end if;
  for field,rect in select key,value from jsonb_each(model->'layout') loop
   if jsonb_typeof(rect) is distinct from 'array' or jsonb_array_length(rect)<>5
   or exists(select 1 from jsonb_array_elements(rect) v where jsonb_typeof(v)<>'number')
   or (rect->>0)::numeric<>trunc((rect->>0)::numeric) or (rect->>0)::numeric not between 0 and 2
   or (rect->>1)::numeric<0 or (rect->>2)::numeric<0 or (rect->>3)::numeric<=0 or (rect->>4)::numeric<=0
   or (rect->>1)::numeric+(rect->>3)::numeric>596 or (rect->>2)::numeric+(rect->>4)::numeric>843
   then raise exception 'Posiciones del modelo no válidas' using errcode='22023';end if;
  end loop;
  seen:=array_append(seen,model->>'key');
 end loop;
 if jsonb_typeof(data->'documents') is distinct from 'object' or (select count(*) from jsonb_object_keys(data->'documents'))<>5
 or exists(select 1 from jsonb_object_keys(data->'documents') k where k not in ('patient-information.pdf','privacy-kit.txt','provider-review.txt','backup-guide.txt','storage-guide.txt'))
 then raise exception 'Documentos de consulta no válidos' using errcode='22023';end if;
 for name,doc in select key,value from jsonb_each(data->'documents') loop
  if jsonb_typeof(doc) is distinct from 'object' or (select count(*) from jsonb_object_keys(doc))<>4
  or exists(select 1 from jsonb_object_keys(doc) k where k not in ('mime','encoding','body','sha256'))
  or exists(select 1 from jsonb_each(doc) v where jsonb_typeof(v.value)<>'string')
  or coalesce(doc->>'sha256','') !~ '^[0-9a-f]{64}$'
  then raise exception 'Documento de consulta no válido' using errcode='22023';end if;
  if name='patient-information.pdf' then
   if doc->>'mime' is distinct from 'application/pdf' or doc->>'encoding' is distinct from 'base64' then raise exception 'Tipo de documento no válido' using errcode='22023';end if;
   bytes:=decode(doc->>'body','base64');
   if octet_length(bytes) not between 5 and 1048576 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8') or replace(encode(bytes,'base64'),E'\n','')<>doc->>'body' then raise exception 'PDF de información no válido' using errcode='22023';end if;
  else
   if doc->>'mime' is distinct from 'text/plain' or doc->>'encoding' is distinct from 'utf8' then raise exception 'Tipo de documento no válido' using errcode='22023';end if;
   bytes:=convert_to(doc->>'body','UTF8');
   if octet_length(bytes) not between 1 and 204800 then raise exception 'Texto de documento no válido' using errcode='22023';end if;
  end if;
  if encode(sha256(bytes),'hex')<>doc->>'sha256' then raise exception 'La huella del documento no coincide' using errcode='22023';end if;
 end loop;
 return data;
exception when invalid_text_representation then raise exception 'JSON de configuración no válido' using errcode='22023';
end;$$;
revoke all on function clinical_private.validate_practice_configuration(text) from public,anon,authenticated;

create function clinical_private.clinical_configuration_status() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();c clinical_private.practice_configurations;
begin
 select * into c from clinical_private.practice_configurations where clinician_id=actor;
 insert into clinical_private.practice_configuration_events(actor_id,action,revision,sha256) values(actor,'configuration.status',c.revision,c.sha256);
 return jsonb_build_object('ready',c.clinician_id is not null,'revision',c.revision,'sha256',c.sha256);
end;$$;
create function clinical_private.clinical_configuration_get(p_part text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();c clinical_private.practice_configurations;data jsonb;value jsonb;raw_model text;
begin
 if p_part is null or (p_part not in ('profile','catalog','bundle','document:patient-information.pdf','document:privacy-kit.txt','document:provider-review.txt','document:backup-guide.txt','document:storage-guide.txt') and p_part !~ '^model:(antropometria|manipulacion|acupuntura|puncion-seca|electroterapia|electrolisis)$') then raise exception 'Parte de configuración no válida' using errcode='22023';end if;
 select * into c from clinical_private.practice_configurations where clinician_id=actor;
 if not found then raise exception 'Instala primero la configuración privada de la consulta' using errcode='22023';end if;
 data:=c.payload_json::jsonb;
 if p_part='bundle' then value:=to_jsonb(c.payload_json);
 elsif p_part='profile' then value:=data->'profile';
 elsif p_part='catalog' then
  select jsonb_agg(jsonb_build_object('key',m->>'key','label',m->>'label','version',m->>'version','source',m->>'source','review_status',m->>'review_status','pdf_sha256',m->>'pdf_sha256') order by n)
  into value from (select (v#>>'{}')::jsonb m,n from jsonb_array_elements(data->'models') with ordinality t(v,n)) models;
 elsif left(p_part,6)='model:' then
  select v#>>'{}' into raw_model from jsonb_array_elements(data->'models') v where (v#>>'{}')::jsonb->>'key'=substring(p_part from 7);
  value:=to_jsonb(raw_model);
 else value:=data->'documents'->substring(p_part from 10);end if;
 insert into clinical_private.practice_configuration_events(actor_id,action,part,revision,sha256) values(actor,'configuration.read',p_part,c.revision,c.sha256);
 return jsonb_build_object('revision',c.revision,'value',value);
end;$$;
create function clinical_private.clinical_configuration_save(p_expected_revision integer,p_payload_json text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();c clinical_private.practice_configurations;data jsonb;digest text;mode text;
begin
 data:=clinical_private.validate_practice_configuration(p_payload_json);
 select data_mode into mode from clinical_private.authorized_clinicians where user_id=actor;
 if mode='clinical' and exists(select 1 from jsonb_array_elements(data->'models') v where (v#>>'{}')::jsonb->>'source'<>'owner-pdf' or (v#>>'{}')::jsonb->>'review_status'<>'reviewed') then raise exception 'Los modelos deben estar aprobados para uso clínico' using errcode='22023';end if;
 digest:=encode(sha256(convert_to(p_payload_json,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended('configuration:'||actor::text,0));
 select * into c from clinical_private.practice_configurations where clinician_id=actor for update;
 if c.clinician_id is not null and c.sha256=digest then return jsonb_build_object('ready',true,'revision',c.revision,'sha256',c.sha256);end if;
 if (c.clinician_id is null and p_expected_revision is not null) or (c.clinician_id is not null and p_expected_revision is distinct from c.revision) then raise exception 'La configuración cambió; vuelve a consultar su estado' using errcode='40001';end if;
 insert into clinical_private.practice_configurations(clinician_id,payload_json,sha256,revision) values(actor,p_payload_json,digest,1)
 on conflict(clinician_id) do update set payload_json=excluded.payload_json,sha256=excluded.sha256,revision=clinical_private.practice_configurations.revision+1,updated_at=statement_timestamp()
 returning * into c;
 insert into clinical_private.practice_configuration_events(actor_id,action,revision,sha256) values(actor,'configuration.write',c.revision,c.sha256);
 return jsonb_build_object('ready',true,'revision',c.revision,'sha256',c.sha256);
end;$$;
revoke all on function clinical_private.clinical_configuration_status(),clinical_private.clinical_configuration_get(text),clinical_private.clinical_configuration_save(integer,text) from public,anon;
grant execute on function clinical_private.clinical_configuration_status(),clinical_private.clinical_configuration_get(text),clinical_private.clinical_configuration_save(integer,text) to authenticated;
create function public.clinical_configuration_status() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_configuration_status()$$;
create function public.clinical_configuration_get(p_part text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_configuration_get(p_part)$$;
create function public.clinical_configuration_save(p_expected_revision integer,p_payload_json text) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_configuration_save(p_expected_revision,p_payload_json)$$;
revoke all on function public.clinical_configuration_status(),public.clinical_configuration_get(text),public.clinical_configuration_save(integer,text) from public,anon;
grant execute on function public.clinical_configuration_status(),public.clinical_configuration_get(text),public.clinical_configuration_save(integer,text) to authenticated;
commit;
