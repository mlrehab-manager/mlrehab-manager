-- Non-client administrative launch: preserve the declared fictional dataset before activating an empty clinic.
begin;
create table clinical_private.launch_test_archives(
 id uuid primary key default gen_random_uuid(),clinician_id uuid not null references auth.users(id),
 created_at timestamptz not null default statement_timestamp(),approval_reference text not null,
 snapshot jsonb not null,sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),counts jsonb not null
);
create index launch_test_archives_owner_date on clinical_private.launch_test_archives(clinician_id,created_at desc,id);
alter table clinical_private.launch_test_archives enable row level security;
create policy deny_clients on clinical_private.launch_test_archives as restrictive for all to anon,authenticated using(false) with check(false);
revoke all on clinical_private.launch_test_archives from public,anon,authenticated;
create function clinical_private.launch_test_snapshot(p_clinician_id uuid) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$select jsonb_build_object('patients',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.patients t where t.clinician_id=p_clinician_id),'patient_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.patient_id,t.revision),'[]'::jsonb) from clinical_private.patient_versions t where exists(select 1 from clinical_private.patients p where p.id=t.patient_id and p.clinician_id=p_clinician_id)),'appointments',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.appointments t where t.clinician_id=p_clinician_id),'appointment_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.appointment_id,t.revision),'[]'::jsonb) from clinical_private.appointment_versions t where exists(select 1 from clinical_private.appointments p where p.id=t.appointment_id and p.clinician_id=p_clinician_id)),'sessions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.clinical_sessions t where t.clinician_id=p_clinician_id),'session_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.session_id,t.revision),'[]'::jsonb) from clinical_private.session_versions t where exists(select 1 from clinical_private.clinical_sessions p where p.id=t.session_id and p.clinician_id=p_clinician_id)),'custom_exercises',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.custom_exercises t where t.clinician_id=p_clinician_id),'exercise_versions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.exercise_id,t.revision),'[]'::jsonb) from clinical_private.exercise_versions t where exists(select 1 from clinical_private.custom_exercises p where p.id=t.exercise_id and p.clinician_id=p_clinician_id)),'consent_models',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.consent_models t where t.clinician_id=p_clinician_id),'consents',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.consents t where t.clinician_id=p_clinician_id),'audit_events',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from clinical_private.audit_events t where t.actor_id=p_clinician_id))$$;
revoke all on function clinical_private.launch_test_snapshot(uuid) from public,anon,authenticated;
create function clinical_private.retire_tests_for_clinical_launch(p_clinician_id uuid,p_expected_counts jsonb,p_approval_reference text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare admission clinical_private.authorized_clinicians;data jsonb;counts jsonb;saved clinical_private.launch_test_archives;
begin
 select * into admission from clinical_private.authorized_clinicians where user_id=p_clinician_id for update;
 if not found or not admission.enabled or admission.data_mode<>'test' then raise exception 'La cuenta debe estar admitida en modo de prueba' using errcode='22023';end if;
 if p_approval_reference is null or length(btrim(p_approval_reference)) not between 1 and 200 then raise exception 'Falta la decisión del titular' using errcode='22023';end if;
 if exists(select 1 from clinical_private.patients where clinician_id=p_clinician_id and (payload->'testOnly' is distinct from 'true'::jsonb or coalesce(payload->>'fixture','') not in ('backup-roundtrip-v1','patient-workflow-v1')))
 or exists(select 1 from clinical_private.consents where clinician_id=p_clinician_id and data_mode<>'test')
 then raise exception 'El conjunto contiene datos que no están marcados como pruebas; no se ha movido nada' using errcode='23514';end if;
 data:=clinical_private.launch_test_snapshot(p_clinician_id);
 select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(data);
 if p_expected_counts is distinct from jsonb_build_object('patients',counts->'patients','appointments',counts->'appointments','sessions',counts->'sessions','custom_exercises',counts->'custom_exercises','consents',counts->'consents') then raise exception 'Los recuentos cambiaron; revisar el alcance antes de continuar' using errcode='40001';end if;
 if octet_length(data::text)>33554432 then raise exception 'El archivo supera el límite; no se ha movido nada' using errcode='54000';end if;
 insert into clinical_private.launch_test_archives(clinician_id,approval_reference,snapshot,sha256,counts) values(p_clinician_id,p_approval_reference,data,encode(sha256(convert_to(data::text,'UTF8')),'hex'),counts) returning * into saved;
 if saved.snapshot is distinct from clinical_private.launch_test_snapshot(p_clinician_id) then raise exception 'El archivo no coincide; no se ha movido nada' using errcode='40001';end if;
delete from clinical_private.consents t where t.clinician_id=p_clinician_id;
delete from clinical_private.consent_models t where t.clinician_id=p_clinician_id;
delete from clinical_private.session_versions t where exists(select 1 from clinical_private.clinical_sessions p where p.id=t.session_id and p.clinician_id=p_clinician_id);
delete from clinical_private.clinical_sessions t where t.clinician_id=p_clinician_id;
delete from clinical_private.appointment_versions t where exists(select 1 from clinical_private.appointments p where p.id=t.appointment_id and p.clinician_id=p_clinician_id);
delete from clinical_private.appointments t where t.clinician_id=p_clinician_id;
delete from clinical_private.exercise_versions t where exists(select 1 from clinical_private.custom_exercises p where p.id=t.exercise_id and p.clinician_id=p_clinician_id);
delete from clinical_private.custom_exercises t where t.clinician_id=p_clinician_id;
delete from clinical_private.patient_versions t where exists(select 1 from clinical_private.patients p where p.id=t.patient_id and p.clinician_id=p_clinician_id);
delete from clinical_private.patients t where t.clinician_id=p_clinician_id;
delete from clinical_private.audit_events t where t.actor_id=p_clinician_id;
if exists(select 1 from jsonb_each(clinical_private.launch_test_snapshot(p_clinician_id)) v where jsonb_array_length(v.value)<>0) then raise exception 'El conjunto clínico no está vacío' using errcode='23514';end if;
 update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference=p_approval_reference||'; archive '||saved.id::text where user_id=p_clinician_id;
 return jsonb_build_object('archive_id',saved.id,'sha256',saved.sha256,'preserved_counts',saved.counts,'data_mode','clinical');
end;$$;
revoke all on function clinical_private.retire_tests_for_clinical_launch(uuid,jsonb,text) from public,anon,authenticated;
commit;
