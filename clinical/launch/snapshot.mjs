// Administrative retirement of the owner's declared fictional dataset only.
// This native PostgreSQL snapshot preserves every column and is never exposed by the Data API.
export const TEST_COLLECTIONS = [
  ["patients", "patients", "t.clinician_id=p_clinician_id", "id"],
  [
    "patient_versions",
    "patient_versions",
    "exists(select 1 from clinical_private.patients p where p.id=t.patient_id and p.clinician_id=p_clinician_id)",
    "patient_id,revision",
  ],
  ["appointments", "appointments", "t.clinician_id=p_clinician_id", "id"],
  [
    "appointment_versions",
    "appointment_versions",
    "exists(select 1 from clinical_private.appointments p where p.id=t.appointment_id and p.clinician_id=p_clinician_id)",
    "appointment_id,revision",
  ],
  ["sessions", "clinical_sessions", "t.clinician_id=p_clinician_id", "id"],
  [
    "session_versions",
    "session_versions",
    "exists(select 1 from clinical_private.clinical_sessions p where p.id=t.session_id and p.clinician_id=p_clinician_id)",
    "session_id,revision",
  ],
  [
    "custom_exercises",
    "custom_exercises",
    "t.clinician_id=p_clinician_id",
    "id",
  ],
  [
    "exercise_versions",
    "exercise_versions",
    "exists(select 1 from clinical_private.custom_exercises p where p.id=t.exercise_id and p.clinician_id=p_clinician_id)",
    "exercise_id,revision",
  ],
  ["consent_models", "consent_models", "t.clinician_id=p_clinician_id", "id"],
  ["consents", "consents", "t.clinician_id=p_clinician_id", "id"],
  ["audit_events", "audit_events", "t.actor_id=p_clinician_id", "id"],
];
export const snapshotSelect = () =>
  `select jsonb_build_object(${TEST_COLLECTIONS.map(
    ([key, table, where, order]) =>
      `'${key}',(select coalesce(jsonb_agg(to_jsonb(t) order by ${order
        .split(",")
        .map((k) => "t." + k)
        .join(
          ",",
        )}),'[]'::jsonb) from clinical_private.${table} t where ${where})`,
  ).join(",")})`;
