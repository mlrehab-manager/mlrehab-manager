begin;

-- Keep legacy profiles and issued invoices valid; new profiles may carry a frozen numbering policy.
create or replace function clinical_private.validate_billing_profile(p jsonb) returns void language plpgsql immutable set search_path=pg_catalog as $$
declare k text;n integer;policy jsonb;
begin
 if p is null or jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p)) not in (6,7) or exists(select 1 from jsonb_object_keys(p) as keys(key) where keys.key not in ('name','nif','address','email','registration','series','numbering')) then raise exception 'Datos fiscales incompletos' using errcode='22023';end if;
 foreach k in array array['name','nif','address','email','registration','series'] loop
  n:=case k when 'name' then 180 when 'nif' then 20 when 'address' then 500 when 'email' then 254 when 'registration' then 40 else 12 end;
  if jsonb_typeof(p->k) is distinct from 'string' or length(p->>k) not between 1 and n or (p->>k)<>btrim(p->>k) or (p->>k)~'[[:cntrl:]]' then raise exception 'Datos fiscales no válidos' using errcode='22023';end if;
 end loop;
 if p->>'nif' !~ '^[A-Z0-9]{3,20}$' or p->>'series' !~ '^[A-Z][A-Z0-9-]{1,11}$' or p->>'email' !~ '^[^[:space:]]+@[^[:space:]]+[.][^[:space:]]+$' then raise exception 'Revisa NIF, correo y serie' using errcode='22023';end if;
 if p ? 'numbering' then
  policy:=p->'numbering';
  if jsonb_typeof(policy) is distinct from 'object' or (select count(*) from jsonb_object_keys(policy))<>2 or policy->>'format' is distinct from 'continuous' or jsonb_typeof(policy->'first') is distinct from 'number' or policy->>'first' !~ '^[1-9][0-9]{0,5}$' then raise exception 'Numeración no válida' using errcode='22023';end if;
 end if;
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
 perform clinical_private.validate_billing_profile(effective);
 insert into clinical_private.billing_settings(clinician_id,payload,revision) values(actor,effective,1) on conflict(clinician_id) do update set payload=excluded.payload,revision=clinical_private.billing_settings.revision+1,updated_at=now() returning * into p;
 insert into clinical_private.billing_setting_versions values(actor,p.revision,p.payload,now());
 insert into clinical_private.audit_events(actor_id,action,revision,entity_type,entity_id) values(actor,'billing.save',p.revision,'billing_settings',actor);
 return clinical_private.billing_settings_json(p);
end;$$;

create function clinical_private.invoice_next_sequence(p_actor uuid,p_series text,p_year integer,p_first integer,p_continuous boolean) returns integer language plpgsql stable set search_path=pg_catalog as $$
declare result integer;
begin
 if p_actor is null or p_series is null or p_series !~ '^[A-Z][A-Z0-9-]{1,15}$' or p_year is null or p_year not between 2020 and 2100 or p_first is null or p_first not between 1 and 999999 or p_continuous is null then raise exception 'Numeración no válida' using errcode='22023';end if;
 select greatest(coalesce(max(i.sequence),0)+1,p_first) into result from clinical_private.invoices i where clinician_id=p_actor and i.series=p_series and (p_continuous or i.year=p_year);
 if result>999999 then raise exception 'La serie ha agotado su numeración' using errcode='54000';end if;
 return result;
end;$$;
create function clinical_private.invoice_display_number(p_series text,p_year integer,p_sequence integer,p_continuous boolean) returns text language sql immutable set search_path=pg_catalog as $$
 select case when p_continuous then p_series||'-'||p_sequence::text else p_series||'-'||p_year::text||'-'||lpad(p_sequence::text,6,'0') end
$$;
revoke all on function clinical_private.invoice_next_sequence(uuid,text,integer,integer,boolean),clinical_private.invoice_display_number(text,integer,integer,boolean) from public,anon,authenticated;

-- Called only by the updated app. Installing this migration does not switch the still-published app.
create function clinical_private.clinical_billing_continuation_get() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();config jsonb;profile jsonb;saved jsonb;yr integer:=extract(year from now() at time zone 'Europe/Madrid');seq integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 config:=clinical_private.clinical_billing_settings_get();
 profile:=(config->'settings'->>'payload_json')::jsonb;
 if profile is not null and not profile ? 'numbering' then
  profile:=profile||jsonb_build_object('series','P0','numbering',jsonb_build_object('format','continuous','first',36));
  saved:=clinical_private.clinical_billing_settings_save((config->'settings'->>'revision')::integer,profile);
  config:=jsonb_set(config,'{settings}',saved);
 end if;
 if profile is null then
  profile:=coalesce(nullif(config->'defaults','null'::jsonb),'{}'::jsonb)||jsonb_build_object('series','P0','numbering',jsonb_build_object('format','continuous','first',36));
  config:=jsonb_set(config,'{defaults}',profile);
 end if;
 seq:=clinical_private.invoice_next_sequence(actor,profile->>'series',yr,(profile->'numbering'->>'first')::integer,true);
 return config||jsonb_build_object('next_number',clinical_private.invoice_display_number(profile->>'series',yr,seq,true));
end;$$;
revoke all on function clinical_private.clinical_billing_continuation_get() from public,anon;
grant execute on function clinical_private.clinical_billing_continuation_get() to authenticated;
create function public.clinical_billing_continuation_get() returns jsonb language sql volatile security invoker set search_path=pg_catalog as $$select clinical_private.clinical_billing_continuation_get()$$;
revoke all on function public.clinical_billing_continuation_get() from public,anon;
grant execute on function public.clinical_billing_continuation_get() to authenticated;

create or replace function clinical_private.clinical_invoice_issue(p_request_id uuid,p_patient_id uuid,p_month text,p_selection jsonb,p_patient_revision integer,p_settings_revision integer) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare actor uuid:=clinical_private.require_clinician();saved clinical_private.invoices;value jsonb;v_series text;yr integer;seq integer;begin
 if p_request_id is null then raise exception 'Falta identificador de solicitud' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('billing:'||actor::text,0));
 select * into saved from clinical_private.invoices where clinician_id=actor and request_id=p_request_id;
 if found then
  if saved.kind<>'invoice' or saved.patient_id<>p_patient_id or saved.payload_json::jsonb->>'period'<>p_month or (select array_agg(l->>'appointment_id' order by l->>'appointment_id') from jsonb_array_elements(saved.payload_json::jsonb->'lines') l) is distinct from (select array_agg(l->>'appointment_id' order by l->>'appointment_id') from jsonb_array_elements(p_selection) l) then raise exception 'La solicitud se reutilizó con otra selección' using errcode='22023';end if;
  return clinical_private.invoice_json(saved);
 end if;
 value:=clinical_private.invoice_build(actor,p_patient_id,p_month,p_selection,p_patient_revision,p_settings_revision);v_series:=value->'issuer'->>'series';yr:=extract(year from now() at time zone 'Europe/Madrid');
 seq:=clinical_private.invoice_next_sequence(actor,v_series,yr,coalesce((value->'issuer'->'numbering'->>'first')::integer,1),value->'issuer' ? 'numbering');
 value:=jsonb_set(value,'{number}',to_jsonb(clinical_private.invoice_display_number(v_series,yr,seq,value->'issuer' ? 'numbering')));
 insert into clinical_private.invoices(clinician_id,patient_id,request_id,data_mode,kind,series,year,sequence,payload_json,content_sha256) values(actor,p_patient_id,p_request_id,(select data_mode from clinical_private.authorized_clinicians where user_id=actor),'invoice',v_series,yr,seq,value::text,encode(sha256(convert_to(value::text,'UTF8')),'hex')) returning * into saved;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,p_patient_id,'invoice.issue',1,'invoice',saved.id);
 return clinical_private.invoice_json(saved);
end;$$;
create or replace function clinical_private.clinical_invoice_credit(p_id uuid,p_request_id uuid,p_reason text) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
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
 seq:=clinical_private.invoice_next_sequence(actor,v_series,yr,1,value->'issuer' ? 'numbering');
 value:=value||jsonb_build_object('kind','credit','number',clinical_private.invoice_display_number(v_series,yr,seq,value->'issuer' ? 'numbering'),'issued_on',to_char(now() at time zone 'Europe/Madrid','YYYY-MM-DD'),'total_cents',-(value->>'total_cents')::bigint,'rectifies',jsonb_build_object('id',original.id,'number',value->>'number','issued_on',value->>'issued_on'),'reason',btrim(p_reason),'lines',(select jsonb_agg(l||jsonb_build_object('amount_cents',-(l->>'amount_cents')::integer) order by n) from jsonb_array_elements(value->'lines') with ordinality x(l,n)));
 insert into clinical_private.invoices(clinician_id,patient_id,request_id,data_mode,kind,series,year,sequence,rectifies_id,payload_json,content_sha256) values(actor,original.patient_id,p_request_id,original.data_mode,'credit',v_series,yr,seq,original.id,value::text,encode(sha256(convert_to(value::text,'UTF8')),'hex')) returning * into saved;
 insert into clinical_private.audit_events(actor_id,patient_id,action,revision,entity_type,entity_id) values(actor,saved.patient_id,'invoice.credit',1,'invoice',saved.id);return clinical_private.invoice_json(saved);
end;$$;

-- Also prevent repeated rendered numbers across years at the database boundary.
create unique index invoices_number_owner on clinical_private.invoices(clinician_id,((payload_json::jsonb)->>'number'));
commit;
