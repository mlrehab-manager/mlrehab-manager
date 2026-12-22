begin;
create or replace function clinical_private.patient_identity(value jsonb,require_names boolean default true) returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare result jsonb:='{}'::jsonb;field text;v text;born date;
begin
 if value is null or jsonb_typeof(value)<>'object' or exists(select 1 from jsonb_object_keys(value) k where k not in ('given_name','family_name','birth_date','phone','email','address','dni','sex')) then raise exception 'Identificación no válida' using errcode='22023';end if;
 foreach field in array array['given_name','family_name','birth_date','phone','email','address','dni','sex'] loop
  if field in ('address','dni','sex') and not (value ? field) then continue;end if;
  if value ? field and jsonb_typeof(value->field)<>'string' then raise exception 'La identificación requiere texto' using errcode='22023';end if;
  v:=coalesce(value->>field,'');
  if v~'[[:cntrl:]]' or v~U&'[\007F-\009F]' then raise exception 'Texto de identificación no válido' using errcode='22023';end if;
  v:=btrim(regexp_replace(v,U&'[\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g'));
  if field in ('given_name','family_name') and (char_length(v)>80 or (require_names and v='')) then raise exception 'Revisa nombre y apellidos' using errcode='22023';end if;
  if field='birth_date' and v<>'' then
   begin born:=v::date;exception when others then raise exception 'Fecha de nacimiento no válida' using errcode='22023';end;
   if v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(born,'YYYY-MM-DD')<>v or born>(statement_timestamp() at time zone 'Europe/Madrid')::date then raise exception 'Fecha de nacimiento no válida' using errcode='22023';end if;
  end if;
  if field='phone' and (char_length(v)>32 or (v<>'' and (v!~'^[+0-9 ()/.-]+$' or regexp_replace(v,'[ ()/.-]','','g')!~'^\+?[0-9]{6,15}$'))) then raise exception 'Teléfono no válido' using errcode='22023';end if;
  if field='email' and (char_length(v)>254 or (v<>'' and v!~'^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')) then raise exception 'Correo no válido' using errcode='22023';end if;
  if field='address' and char_length(v)>500 then raise exception 'El domicilio admite hasta 500 caracteres' using errcode='22023';end if;
  if field='dni' then
   v:=translate(regexp_replace(v,'[ -]','','g'),'abcdefghijklmnopqrstuvwxyz','ABCDEFGHIJKLMNOPQRSTUVWXYZ');
   if v<>'' and v !~ '^[A-Z0-9]{3,20}$' then raise exception 'Revisa el DNI/NIE' using errcode='22023';end if;
  end if;
  if field='sex' and v<>'' and v not in ('female','male','intersex','not_specified') then raise exception 'Sexo no válido' using errcode='22023';end if;
  result:=result||jsonb_build_object(field,v);
 end loop;
 return result;
end;$$;


create or replace function clinical_private.clinical_patient_save_fields_test(p_id uuid,p_expected_revision integer,p_fields jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();saved clinical_private.patients;field text;max_length integer;patch jsonb:=p_fields;alias text;identity jsonb;is_clinical boolean:=(select data_mode='clinical' from clinical_private.authorized_clinicians where user_id=actor);
begin
 if p_fields is null or jsonb_typeof(p_fields)<>'object' or p_fields='{}'::jsonb then raise exception 'Campos no válidos' using errcode='22023';end if;
 for field in select jsonb_object_keys(p_fields) loop
  if field not in ('history','exam','diagnosis','goals','treatment_plan','discharge_date','discharge_summary','alias','reason','precautions','given_name','family_name','birth_date','phone','email','address','dni','sex') or jsonb_typeof(p_fields->field)<>'string' then raise exception 'Campo no editable' using errcode='22023';end if;
  max_length:=case when field in ('history','exam','treatment_plan') then 8000 when field in ('alias','given_name','family_name') then 80 when field in ('birth_date','discharge_date') then 10 when field='phone' then 32 when field='email' then 254 when field='address' then 500 when field='dni' then 20 when field='sex' then 20 when field in ('precautions','discharge_summary') then 4000 else 2000 end;
  if char_length(p_fields->>field)>max_length then raise exception 'Texto demasiado largo' using errcode='22023';end if;
 end loop;
 select * into saved from clinical_private.patients where id=p_id and clinician_id=actor and clinical_private.patient_in_mode(payload,actor) for update;
 if not found or saved.archived_at is not null or saved.revision is distinct from p_expected_revision then raise exception 'Versión antigua o ficha no disponible' using errcode='40001';end if;
 if is_clinical and p_fields ? 'alias' then raise exception 'La ficha clínica usa nombre y apellidos' using errcode='22023';end if;
 if p_fields ? 'alias' then
  if saved.payload->>'fixture'<>'patient-workflow-v1' then raise exception 'El nombre de las fichas iniciales se conserva' using errcode='22023';end if;
  alias:=clinical_private.patient_alias(p_fields->>'alias');patch:=patch||jsonb_build_object('alias',alias,'name','FICTICIO · '||alias);
 end if;
 if p_fields ?| array['given_name','family_name','birth_date','phone','email','address','dni','sex'] then
  select coalesce(jsonb_object_agg(k,(saved.payload||p_fields)->k),'{}'::jsonb) into identity from unnest(array['given_name','family_name','birth_date','phone','email','address','dni','sex']) k where (saved.payload||p_fields) ? k;
  identity:=clinical_private.patient_identity(identity,is_clinical);patch:=patch||identity;
  if is_clinical then patch:=patch||jsonb_build_object('name',(identity->>'given_name')||' '||(identity->>'family_name'));end if;
 end if;
 return clinical_private.clinical_patient_save(p_id,p_expected_revision,saved.payload||patch);
end;$$;

create or replace function clinical_private.validate_clinical_patient(value jsonb) returns void language plpgsql stable set search_path=pg_catalog as $$
declare identity jsonb;field text;lim integer;v text;d date;
begin
 if value is null or jsonb_typeof(value)<>'object' or value->>'record_type' is distinct from 'clinical-patient-v1' or exists(select 1 from jsonb_object_keys(value) k where k not in ('record_type','name','given_name','family_name','birth_date','phone','email','address','dni','sex','reason','precautions','history','exam','diagnosis','goals','treatment_plan','discharge_date','discharge_summary')) then raise exception 'Ficha clínica no válida' using errcode='22023';end if;
 select jsonb_object_agg(k,value->k) into identity from unnest(array['given_name','family_name','birth_date','phone','email','address','dni','sex']) k where k not in ('address','dni','sex') or value ? k;
 identity:=clinical_private.patient_identity(identity);
 if identity is distinct from (select jsonb_object_agg(k,value->k) from unnest(array['given_name','family_name','birth_date','phone','email','address','dni','sex']) k where k not in ('address','dni','sex') or value ? k) or value->>'name' is distinct from (identity->>'given_name')||' '||(identity->>'family_name') then raise exception 'Identificación no canónica' using errcode='22023';end if;
 foreach field in array array['reason','precautions','history','exam','diagnosis','goals','treatment_plan','discharge_date','discharge_summary'] loop
  if field in ('treatment_plan','discharge_date','discharge_summary') and not value ? field then continue;end if;
  lim:=case when field in ('history','exam','treatment_plan') then 8000 when field in ('precautions','discharge_summary') then 4000 when field='discharge_date' then 10 else 2000 end;
  if jsonb_typeof(value->field) is distinct from 'string' or char_length(value->>field)>lim then raise exception 'Campo clínico no válido' using errcode='22023';end if;
 end loop;
 v:=coalesce(value->>'discharge_date','');
 if v<>'' then
  begin d:=v::date;exception when others then raise exception 'Fecha de alta no válida' using errcode='22023';end;
  if v!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(d,'YYYY-MM-DD')<>v or d>(statement_timestamp() at time zone 'Europe/Madrid')::date or (coalesce(value->>'birth_date','')<>'' and v<value->>'birth_date') then raise exception 'Fecha de alta no válida' using errcode='22023';end if;
 end if;
end;$$;

-- New clients require identification on creation; previous records and clients stay readable.
create function clinical_private.clinical_patient_register_complete(p_identity jsonb,p_request_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();identity jsonb:=clinical_private.patient_identity(p_identity);
begin
 if coalesce(identity->>'birth_date','')='' or coalesce(identity->>'dni','')='' then raise exception 'Completa fecha de nacimiento y DNI/NIE' using errcode='22023';end if;
 return clinical_private.clinical_patient_register(identity,p_request_id);
end;$$;
revoke all on function clinical_private.clinical_patient_register_complete(jsonb,uuid) from public,anon;
grant execute on function clinical_private.clinical_patient_register_complete(jsonb,uuid) to authenticated;
create function public.clinical_patient_register_complete(p_identity jsonb,p_request_id uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_patient_register_complete(p_identity,p_request_id)$$;
revoke all on function public.clinical_patient_register_complete(jsonb,uuid) from public,anon;
grant execute on function public.clinical_patient_register_complete(jsonb,uuid) to authenticated;

alter table clinical_private.clinical_sessions add column details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object' and octet_length(details::text)<=65536);
create or replace function clinical_private.session_json(value clinical_private.clinical_sessions) returns jsonb language sql stable set search_path=pg_catalog as $$
 select jsonb_build_object('id',value.id,'clinician_id',value.clinician_id,'patient_id',value.patient_id,'appointment_id',value.appointment_id,'evolution',value.evolution,'passive',value.passive,'exercise',value.exercise,'revision',value.revision,'created_at',clinical_private.backup_time(value.created_at),'updated_at',clinical_private.backup_time(value.updated_at))
 ||case when value.details='{}'::jsonb then '{}'::jsonb else jsonb_build_object('details',value.details) end
$$;
create function clinical_private.validate_session_details(value jsonb) returns void language plpgsql immutable set search_path=pg_catalog as $$
declare technique text;v jsonb;
begin
 if value is null or jsonb_typeof(value)<>'object' or (select count(*) from jsonb_object_keys(value))<>3 or exists(select 1 from jsonb_object_keys(value) k where k not in ('incidents','epi','dry_needling')) or jsonb_typeof(value->'incidents') is distinct from 'string' or char_length(value->>'incidents')>4000 then raise exception 'Incidencias no válidas' using errcode='22023';end if;
 foreach technique in array array['epi','dry_needling'] loop
  v:=value->technique;
  if jsonb_typeof(v) is distinct from 'object' or (select count(*) from jsonb_object_keys(v))<>3 or exists(select 1 from jsonb_object_keys(v) k where k not in ('area','parameters','needles')) or jsonb_typeof(v->'area') is distinct from 'string' or char_length(v->>'area')>2000 or jsonb_typeof(v->'parameters') is distinct from 'string' or char_length(v->>'parameters')>2000 or not v ? 'needles' or (v->'needles'<>'null'::jsonb and (jsonb_typeof(v->'needles') is distinct from 'number' or v->>'needles' !~ '^[0-9]{1,4}$' or (v->>'needles')::numeric>1000)) then raise exception 'Revisa zona, parámetros y número de agujas' using errcode='22023';end if;
 end loop;
end;$$;
revoke all on function clinical_private.validate_session_details(jsonb) from public,anon,authenticated;
create function clinical_private.clinical_session_save_details(p_id uuid,p_expected_revision integer,p_appointment_id uuid,p_evolution text,p_passive text,p_exercise text,p_details jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();result jsonb;previous jsonb;profile jsonb;author jsonb;saved clinical_private.clinical_sessions;
begin
 perform clinical_private.validate_session_details(p_details);
 perform pg_advisory_xact_lock(hashtextextended('agenda:'||actor::text,0));
 select details into previous from clinical_private.clinical_sessions where id=p_id and clinician_id=actor and appointment_id=p_appointment_id;
 result:=clinical_private.clinical_session_save_test(p_id,p_expected_revision,p_appointment_id,p_evolution,p_passive,p_exercise);
 if previous ? 'author' then author:=previous->'author';else
  select payload_json::jsonb->'profile' into profile from clinical_private.practice_configurations where clinician_id=actor;
  author:=jsonb_build_object('name',coalesce(profile->>'name',''),'registration',coalesce(profile->>'registration',''));
 end if;
 update clinical_private.clinical_sessions set details=p_details||jsonb_build_object('author',author) where id=(result->>'id')::uuid and clinician_id=actor returning * into saved;
 update clinical_private.session_versions set payload=clinical_private.session_json(saved) where session_id=saved.id and revision=saved.revision;
 return clinical_private.session_json(saved);
end;$$;
revoke all on function clinical_private.clinical_session_save_details(uuid,integer,uuid,text,text,text,jsonb) from public,anon;
grant execute on function clinical_private.clinical_session_save_details(uuid,integer,uuid,text,text,text,jsonb) to authenticated;
create function public.clinical_session_save_details(p_id uuid,p_expected_revision integer,p_appointment_id uuid,p_evolution text,p_passive text,p_exercise text,p_details jsonb) returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_session_save_details(p_id,p_expected_revision,p_appointment_id,p_evolution,p_passive,p_exercise,p_details)$$;
revoke all on function public.clinical_session_save_details(uuid,integer,uuid,text,text,text,jsonb) from public,anon;
grant execute on function public.clinical_session_save_details(uuid,integer,uuid,text,text,text,jsonb) to authenticated;
commit;
