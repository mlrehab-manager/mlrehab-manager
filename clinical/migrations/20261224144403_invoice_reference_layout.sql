begin;

create or replace function clinical_private.validate_billing_profile(p jsonb) returns void language plpgsql immutable set search_path=pg_catalog as $$
declare k text;n integer;policy jsonb;
begin
 if p is null or jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p)) not in (6,7,8) or exists(select 1 from jsonb_object_keys(p) as keys(key) where keys.key not in ('name','nif','address','email','registration','series','numbering','invoice_layout')) then raise exception 'Datos fiscales incompletos' using errcode='22023';end if;
 foreach k in array array['name','nif','address','email','registration','series'] loop
  n:=case k when 'name' then 180 when 'nif' then 20 when 'address' then 500 when 'email' then 254 when 'registration' then 40 else 12 end;
  if jsonb_typeof(p->k) is distinct from 'string' or length(p->>k) not between 1 and n or (p->>k)<>btrim(p->>k) or (p->>k)~'[[:cntrl:]]' then raise exception 'Datos fiscales no válidos' using errcode='22023';end if;
 end loop;
 if p->>'nif' !~ '^[A-Z0-9]{3,20}$' or p->>'series' !~ '^[A-Z][A-Z0-9-]{1,11}$' or p->>'email' !~ '^[^[:space:]]+@[^[:space:]]+[.][^[:space:]]+$' then raise exception 'Revisa NIF, correo y serie' using errcode='22023';end if;
 if p ? 'numbering' then
  policy:=p->'numbering';
  if jsonb_typeof(policy) is distinct from 'object' or (select count(*) from jsonb_object_keys(policy))<>2 or policy->>'format' is distinct from 'continuous' or jsonb_typeof(policy->'first') is distinct from 'number' or policy->>'first' !~ '^[1-9][0-9]{0,5}$' then raise exception 'Numeración no válida' using errcode='22023';end if;
 end if;
 if p ? 'invoice_layout' and p->>'invoice_layout' is distinct from 'table-v1' then raise exception 'Modelo de factura no válido' using errcode='22023';end if;
end;$$;

create or replace function clinical_private.clinical_billing_settings_save(p_expected_revision integer,p_profile jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();p clinical_private.billing_settings;effective jsonb:=p_profile;
begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 select * into p from clinical_private.billing_settings where clinician_id=actor for update;
 if p.revision is distinct from p_expected_revision then raise exception 'Configuración antigua' using errcode='40001';end if;
 -- A stale application cannot silently remove or restart a configured continuation.
 if p.payload ? 'numbering' then
  if not effective ? 'numbering' then effective:=effective||jsonb_build_object('numbering',p.payload->'numbering');end if;
  if effective->>'series'=p.payload->>'series' and effective->'numbering' is distinct from p.payload->'numbering' then raise exception 'Se conserva el inicio de la numeración ya configurada' using errcode='22023';end if;
 end if;
 if p.payload ? 'invoice_layout' and not effective ? 'invoice_layout' then effective:=effective||jsonb_build_object('invoice_layout',p.payload->'invoice_layout');end if;
 perform clinical_private.validate_billing_profile(effective);
 insert into clinical_private.billing_settings(clinician_id,payload,revision) values(actor,effective,1) on conflict(clinician_id) do update set payload=excluded.payload,revision=clinical_private.billing_settings.revision+1,updated_at=now() returning * into p;
 insert into clinical_private.billing_setting_versions values(actor,p.revision,p.payload,now());
 insert into clinical_private.audit_events(actor_id,action,revision,entity_type,entity_id) values(actor,'billing.save',p.revision,'billing_settings',actor);
 return clinical_private.billing_settings_json(p);
end;$$;

-- Only the updated document client opts in. Existing issued payloads and still-published clients keep their renderer.
create function clinical_private.clinical_billing_document_get() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();config jsonb;profile jsonb;saved jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 config:=clinical_private.clinical_billing_continuation_get();
 profile:=(config->'settings'->>'payload_json')::jsonb;
 if profile is not null then
  if not profile ? 'invoice_layout' then
   profile:=profile||jsonb_build_object('invoice_layout','table-v1');
   saved:=clinical_private.clinical_billing_settings_save((config->'settings'->>'revision')::integer,profile);
   config:=jsonb_set(config,'{settings}',saved);
  end if;
 else
  config:=jsonb_set(config,'{defaults}',config->'defaults'||jsonb_build_object('invoice_layout','table-v1'));
 end if;
 return config;
end;$$;
revoke all on function clinical_private.clinical_billing_document_get() from public,anon;
grant execute on function clinical_private.clinical_billing_document_get() to authenticated;
create function public.clinical_billing_document_get() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_billing_document_get()$$;
revoke all on function public.clinical_billing_document_get() from public,anon;
grant execute on function public.clinical_billing_document_get() to authenticated;

create or replace function clinical_private.invoice_build(p_actor uuid,p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language plpgsql stable set search_path=pg_catalog as $$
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
  if (a.starts_at at time zone 'Europe/Madrid')::date>(now() at time zone 'Europe/Madrid')::date or a.status<>'completed' or a.starts_at<d::timestamp at time zone 'Europe/Madrid' or a.starts_at>=(d+interval '1 month')::timestamp at time zone 'Europe/Madrid' then raise exception 'La sesión debe estar realizada y pertenecer al mes' using errcode='22023';end if;
  if clinical_private.appointment_is_invoiced(p_actor,a.id) then raise exception 'Una sesión ya está facturada' using errcode='23505';end if;
  select * into pay from clinical_private.appointment_payments where appointment_id=a.id;
  if pay.revision is distinct from (entry->>'payment_revision')::integer then raise exception 'El cobro ha cambiado' using errcode='40001';end if;
  total:=total+coalesce(pay.amount_cents,3500);
  lines:=lines||jsonb_build_array(jsonb_build_object('appointment_id',a.id,'service_on',to_char(a.starts_at at time zone 'Europe/Madrid','YYYY-MM-DD'),'description',case when settings.payload->>'invoice_layout'='table-v1' then 'Sesión de fisioterapia a domicilio' else 'Fisioterapia asistencial' end,'quantity',1,'amount_cents',coalesce(pay.amount_cents,3500),'method',pay.method,'received',coalesce(pay.received,false)));
 end loop;
 return jsonb_build_object('format','mlrehab-invoice','version',1,'number',null,'kind','invoice','issued_on',to_char(now() at time zone 'Europe/Madrid','YYYY-MM-DD'),'period',p_month,'issuer',settings.payload,'recipient',jsonb_build_object('name',pt.payload->>'name','tax_id',pt.payload->>'dni','address',pt.payload->>'address'),'lines',lines,'currency','EUR','vat_exemption','Operación exenta de IVA conforme al artículo 20.Uno.3º de la Ley 37/1992.','total_cents',total,'rectifies',null,'reason',null);
end;$$;

commit;
