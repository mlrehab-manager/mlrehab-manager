begin;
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
  lines:=lines||jsonb_build_array(jsonb_build_object('appointment_id',a.id,'service_on',to_char(a.starts_at at time zone 'Europe/Madrid','YYYY-MM-DD'),'description','Fisioterapia asistencial','quantity',1,'amount_cents',coalesce(pay.amount_cents,3500),'method',pay.method,'received',coalesce(pay.received,false)));
 end loop;
 return jsonb_build_object('format','mlrehab-invoice','version',1,'number',null,'kind','invoice','issued_on',to_char(now() at time zone 'Europe/Madrid','YYYY-MM-DD'),'period',p_month,'issuer',settings.payload,'recipient',jsonb_build_object('name',pt.payload->>'name','tax_id',pt.payload->>'dni','address',pt.payload->>'address'),'lines',lines,'currency','EUR','vat_exemption','Operación exenta de IVA conforme al artículo 20.Uno.3º de la Ley 37/1992.','total_cents',total,'rectifies',null,'reason',null);
end;$$;
commit;
