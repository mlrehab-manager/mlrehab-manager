import {
  CONSENT_COLUMNS,
  MODEL_COLUMNS,
  CONSENT_BYTES,
  exact,
  ensure,
  uuid,
  sha,
  readConsent,
  readModel,
  readRevocation,
  verifyConsent,
} from "../records/consents.mjs";
const time = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v.slice(0, 23) + "Z";
export function validateConsentSnapshot(s, legacy) {
  ensure(
    exact(s, [
      "format",
      "version",
      "data_mode",
      "clinician_id",
      "created_at",
      "patients",
      "patient_versions",
      "appointments",
      "appointment_versions",
      "sessions",
      "session_versions",
      "custom_exercises",
      "exercise_versions",
      "audit_events",
      "consent_models",
      "consents",
    ]),
  );
  ensure(
    s.format === "mlrehab-snapshot" &&
      s.version === 7 &&
      ["test", "clinical"].includes(s.data_mode) &&
      Array.isArray(s.audit_events) &&
      s.audit_events.length <= 10000,
  );
  const { consents, consent_models, ...core } = s;
  core.version = s.data_mode === "clinical" ? 6 : 5;
  core.format =
    core.version === 6
      ? "mlrehab-clinical-snapshot"
      : "mlrehab-clinical-test-snapshot";
  if (core.version === 5) {
    delete core.data_mode;
    core.test_only = true;
  }
  core.audit_events = s.audit_events.filter(
    (e) => typeof e.action !== "string" || !e.action.startsWith("consent."),
  );
  legacy(core);
  ensure(
    Array.isArray(consents) &&
      consents.length <= 500 &&
      Array.isArray(consent_models) &&
      consent_models.length <= 24,
  );
  const models = new Map(),
    docs = new Map(),
    patients = new Set(s.patients.map((p) => p.id));
  let bytes = 0;
  for (const m of consent_models) {
    ensure(
      exact(m, MODEL_COLUMNS) &&
        sha.test(m.id) &&
        m.clinician_id === s.clinician_id &&
        time(m.created_at) &&
        m.created_at <= s.created_at &&
        !models.has(m.id),
    );
    readModel(m.payload_json);
    models.set(m.id, m);
    bytes += new TextEncoder().encode(m.payload_json).length;
  }
  for (const c of consents) {
    ensure(
      exact(c, CONSENT_COLUMNS) &&
        uuid.test(c.id) &&
        !docs.has(c.id) &&
        c.clinician_id === s.clinician_id &&
        patients.has(c.patient_id) &&
        models.has(c.model_id) &&
        c.data_mode === s.data_mode &&
        sha.test(c.content_sha256) &&
        time(c.signed_at) &&
        c.signed_at <= s.created_at &&
        models.get(c.model_id).created_at <= c.signed_at,
    );
    readConsent(c.payload_json);
    const m = readModel(models.get(c.model_id).payload_json);
    if (s.data_mode === "clinical")
      ensure(m.source === "owner-pdf" && m.review_status === "reviewed");
    if (c.revision === 1)
      ensure(
        c.revoked_at === null &&
          c.revocation_json === null &&
          c.revocation_sha256 === null,
      );
    else {
      ensure(
        c.revision === 2 &&
          time(c.revoked_at) &&
          c.revoked_at >= c.signed_at &&
          c.revoked_at <= s.created_at &&
          sha.test(c.revocation_sha256),
      );
      readRevocation(c.revocation_json);
    }
    docs.set(c.id, c);
    bytes += new TextEncoder().encode(c.payload_json).length;
  }
  ensure(bytes <= CONSENT_BYTES);
  // Every retained model has evidence; no unrelated attachments travel in a backup.
  for (const id of models.keys())
    ensure(consents.some((c) => c.model_id === id));
  const ids = new Set(),
    signs = new Set(),
    revoked = new Set();
  for (const e of s.audit_events) {
    ensure(
      typeof e.id === "string" &&
        /^[1-9][0-9]{0,18}$/.test(e.id) &&
        BigInt(e.id) <= 9223372036854775807n &&
        !ids.has(e.id),
    );
    ids.add(e.id);
    if (!e.action.startsWith("consent.")) continue;
    ensure(
      exact(e, [
        "id",
        "actor_id",
        "patient_id",
        "action",
        "revision",
        "created_at",
        "entity_type",
        "entity_id",
      ]) &&
        e.actor_id === s.clinician_id &&
        patients.has(e.patient_id) &&
        time(e.created_at) &&
        e.created_at <= s.created_at,
    );
    if (e.action === "consent.list") {
      ensure(
        e.entity_type === null && e.entity_id === null && e.revision === null,
      );
      continue;
    }
    const c = docs.get(e.entity_id);
    ensure(
      c &&
        c.patient_id === e.patient_id &&
        e.entity_type === "consent" &&
        [1, 2].includes(e.revision) &&
        e.revision <= c.revision,
    );
    if (e.action === "consent.sign") {
      ensure(e.revision === 1 && !signs.has(c.id));
      signs.add(c.id);
    } else if (e.action === "consent.revoke") {
      ensure(c.revision === 2 && e.revision === 2 && !revoked.has(c.id));
      revoked.add(c.id);
    } else ensure(e.action === "consent.read");
  }
  for (const c of consents)
    ensure(signs.has(c.id) && (c.revision === 1 || revoked.has(c.id)));
  return s;
}
export async function verifySnapshotConsents(s) {
  const models = new Map(s.consent_models.map((m) => [m.id, m]));
  for (const c of s.consents) await verifyConsent(c, models.get(c.model_id));
}
