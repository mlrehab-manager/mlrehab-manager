begin;
create index payments_appointment_owner_patient on clinical_private.appointment_payments(appointment_id,clinician_id,patient_id);
create index invoices_patient_owner on clinical_private.invoices(patient_id,clinician_id);
commit;
