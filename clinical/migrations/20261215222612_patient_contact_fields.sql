-- Optional patient contact fields. No existing records or signed evidence are rewritten.
-- Missing address/DNI remain valid in earlier records and encrypted backups.
begin;

create or replace function clinical_private.patient_identity(value jsonb,require_names boolean default true) returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare result jsonb:='{}'::jsonb;field text;v text;born date;
begin
 if value is null or jsonb_typeof(value)<>'object' or exists(select 1 from jsonb_object_keys(value) k where k not in ('given_name','family_name','birth_date','phone','email','address','dni')) then raise exception 'Identificación no válida' using errcode='22023';end if;
 foreach field in array array['given_name','family_name','birth_date','phone','email','address','dni'] loop
  if field in ('address','dni') and not (value ? field) then continue;end if;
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
  result:=result||jsonb_build_object(field,v);
 end loop;
 return result;
end;$$;

create or replace function clinical_private.validate_clinical_patient(value jsonb) returns void language plpgsql stable set search_path=pg_catalog as $$
declare identity jsonb;field text;lim integer;
begin
 if value is null or jsonb_typeof(value)<>'object' or value->>'record_type' is distinct from 'clinical-patient-v1' or exists(select 1 from jsonb_object_keys(value) k where k not in ('record_type','name','given_name','family_name','birth_date','phone','email','address','dni','reason','precautions','history','exam','diagnosis','goals')) then raise exception 'Ficha clínica no válida' using errcode='22023';end if;
 select jsonb_object_agg(k,value->k) into identity from unnest(array['given_name','family_name','birth_date','phone','email','address','dni']) k where k not in ('address','dni') or value ? k;
 identity:=clinical_private.patient_identity(identity);
 if identity is distinct from (select jsonb_object_agg(k,value->k) from unnest(array['given_name','family_name','birth_date','phone','email','address','dni']) k where k not in ('address','dni') or value ? k) or value->>'name' is distinct from (identity->>'given_name')||' '||(identity->>'family_name') then raise exception 'Identificación no canónica' using errcode='22023';end if;
 foreach field in array array['reason','precautions','history','exam','diagnosis','goals'] loop
  lim:=case when field in ('history','exam') then 8000 when field='precautions' then 4000 else 2000 end;
  if jsonb_typeof(value->field) is distinct from 'string' or char_length(value->>field)>lim then raise exception 'Campo clínico no válido' using errcode='22023';end if;
 end loop;
end;$$;

create or replace function clinical_private.clinical_patient_register(p_identity jsonb,p_request_id uuid) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();identity jsonb:=clinical_private.patient_identity(p_identity);saved clinical_private.patients;value jsonb;
begin
 if (select data_mode from clinical_private.authorized_clinicians where user_id=actor)<>'clinical' then raise exception 'El entorno clínico no está activado' using errcode='42501';end if;
 if p_request_id is null then raise exception 'Falta el identificador de petición' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('patient-register:'||actor::text,0));
 select * into saved from clinical_private.patients where id=p_request_id;
 if found then
  if saved.clinician_id<>actor then raise exception 'Petición no disponible' using errcode='42501';end if;
  if saved.payload->>'record_type'<>'clinical-patient-v1' or (select jsonb_object_agg(k,case when k in ('address','dni') then coalesce(saved.payload->k,'""'::jsonb) else saved.payload->k end) from jsonb_object_keys(identity) k) is distinct from identity then raise exception 'La petición ya se utilizó para otra ficha' using errcode='40001';end if;
  return jsonb_build_object('id',saved.id,'revision',saved.revision,'already_present',true);
 end if;
 if (select count(*) from clinical_private.patients where clinician_id=actor)>=500 then raise exception 'Límite de 500 fichas' using errcode='54000';end if;
 value:=identity||jsonb_build_object('record_type','clinical-patient-v1','name',(identity->>'given_name')||' '||(identity->>'family_name'),'reason','','precautions','','history','','exam','','diagnosis','','goals','');
 perform clinical_private.validate_payload(value);
 insert into clinical_private.patients(id,clinician_id,payload) values(p_request_id,actor,value) returning * into saved;
 insert into clinical_private.patient_versions values(saved.id,1,saved.payload,false,now());
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision) values(actor,saved.id,'patient.create',1);
 return jsonb_build_object('id',saved.id,'revision',1,'already_present',false);
end;$$;

create or replace function clinical_private.clinical_patient_save_fields_test(p_id uuid,p_expected_revision integer,p_fields jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();saved clinical_private.patients;field text;max_length integer;patch jsonb:=p_fields;alias text;identity jsonb;is_clinical boolean:=(select data_mode='clinical' from clinical_private.authorized_clinicians where user_id=actor);
begin
 if p_fields is null or jsonb_typeof(p_fields)<>'object' or p_fields='{}'::jsonb then raise exception 'Campos no válidos' using errcode='22023';end if;
 for field in select jsonb_object_keys(p_fields) loop
  if field not in ('history','exam','diagnosis','goals','alias','reason','precautions','given_name','family_name','birth_date','phone','email','address','dni') or jsonb_typeof(p_fields->field)<>'string' then raise exception 'Campo no editable' using errcode='22023';end if;
  max_length:=case when field in ('history','exam') then 8000 when field in ('alias','given_name','family_name') then 80 when field='birth_date' then 10 when field='phone' then 32 when field='email' then 254 when field='address' then 500 when field='dni' then 20 when field='precautions' then 4000 else 2000 end;
  if char_length(p_fields->>field)>max_length then raise exception 'Texto demasiado largo' using errcode='22023';end if;
 end loop;
 select * into saved from clinical_private.patients where id=p_id and clinician_id=actor and clinical_private.patient_in_mode(payload,actor) for update;
 if not found or saved.archived_at is not null or saved.revision is distinct from p_expected_revision then raise exception 'Versión antigua o ficha no disponible' using errcode='40001';end if;
 if is_clinical and p_fields ? 'alias' then raise exception 'La ficha clínica usa nombre y apellidos' using errcode='22023';end if;
 if p_fields ? 'alias' then
  if saved.payload->>'fixture'<>'patient-workflow-v1' then raise exception 'El nombre de las fichas iniciales se conserva' using errcode='22023';end if;
  alias:=clinical_private.patient_alias(p_fields->>'alias');patch:=patch||jsonb_build_object('alias',alias,'name','FICTICIO · '||alias);
 end if;
 if p_fields ?| array['given_name','family_name','birth_date','phone','email','address','dni'] then
  select coalesce(jsonb_object_agg(k,(saved.payload||p_fields)->k),'{}'::jsonb) into identity from unnest(array['given_name','family_name','birth_date','phone','email','address','dni']) k where (saved.payload||p_fields) ? k;
  identity:=clinical_private.patient_identity(identity,is_clinical);patch:=patch||identity;
  if is_clinical then patch:=patch||jsonb_build_object('name',(identity->>'given_name')||' '||(identity->>'family_name'));end if;
 end if;
 return clinical_private.clinical_patient_save(p_id,p_expected_revision,saved.payload||patch);
end;$$;

commit;
