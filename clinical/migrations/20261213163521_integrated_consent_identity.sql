-- Preserve signed v1 evidence; v2 integrates identity and signatures in the consent.
begin;
create or replace function clinical_private.clinical_consent_sign(p_patient_id uuid,p_id uuid,p_model_json text,p_payload_json text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();mode text;patient clinical_private.patients;saved clinical_private.consents;
 model jsonb;fields jsonb;model_id text;key text;limit_length integer;bytes bytea;field text;rect jsonb;document jsonb;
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
 if jsonb_typeof(model) is distinct from 'object' or (select count(*) from jsonb_object_keys(model))<>(case when model?'document_text' then 10 else 9 end)
 or exists(select 1 from jsonb_object_keys(model) k where k not in ('format','key','version','label','pdf_base64','pdf_sha256','source','review_status','layout','document_text'))
 or model->>'format' is distinct from 'mlrehab-consent-model' or model->>'key' is null or model->>'key' not in ('antropometria','manipulacion','acupuntura','puncion-seca','electroterapia','electrolisis')
 or coalesce(model->>'version','') !~ '^[a-z0-9-]{1,60}$' or coalesce(length(model->>'label'),0) not between 1 and 100
 or coalesce(model->>'source','') not in ('owner-pdf','synthetic') or coalesce(model->>'review_status','') not in ('pending','reviewed')
 or coalesce(model->>'pdf_sha256','') !~ '^[0-9a-f]{64}$' or jsonb_typeof(model->'pdf_base64') is distinct from 'string'
 then raise exception 'Modelo no válido' using errcode='22023';end if;
 if model?'document_text' then
  if octet_length(model->>'document_text')>40000 then raise exception 'Texto del modelo demasiado grande' using errcode='22023';end if;
  document:=(model->>'document_text')::jsonb;
  if jsonb_typeof(document) is distinct from 'object' or (select count(*) from jsonb_object_keys(document))<>3
   or exists(select 1 from jsonb_each(document) v where v.key not in ('body','declaration','revocation') or jsonb_typeof(v.value)<>'string' or length(btrim(v.value#>>'{}'))=0)
   or (length(document->>'declaration')-length(replace(document->>'declaration','{{diagnosis}}','')))<>length('{{diagnosis}}')
   or exists(select 1 from jsonb_each_text(document) v where regexp_replace(v.value,E'[\n\r\t]','','g') ~ '[[:cntrl:]]')
  then raise exception 'Texto del modelo no válido' using errcode='22023';end if;
 end if;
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
 if jsonb_typeof(fields) is distinct from 'object' or (select count(*) from jsonb_object_keys(fields))<>(case when fields->'render_version'='2'::jsonb then 13 else 12 end)
 or exists(select 1 from jsonb_object_keys(fields) k where k not in ('render_version','patient_name','representative_name','representative_id','diagnosis','clinician_name','registration','document_date','explanation','acknowledged','patient_signature','clinician_signature','patient_document'))
 or (fields->'render_version' is distinct from '1'::jsonb and fields->'render_version' is distinct from '2'::jsonb) or fields->'acknowledged' is distinct from 'true'::jsonb then raise exception 'Datos de firma incompletos' using errcode='22023';end if;
 if (fields->'render_version'='2'::jsonb) is distinct from (model?'document_text')
  or (fields?'patient_document') is distinct from (fields->'render_version'='2'::jsonb) then raise exception 'La versión del documento no coincide' using errcode='22023';end if;
 if fields->'render_version'='2'::jsonb and (jsonb_typeof(fields->'patient_document') is distinct from 'string' or length(fields->>'patient_document') not between 1 and 40 or fields->>'patient_document'<>btrim(fields->>'patient_document') or fields->>'patient_document' ~ '[[:cntrl:]]')
 then raise exception 'Revisa el DNI/NIE del paciente' using errcode='22023';end if;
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

commit;
