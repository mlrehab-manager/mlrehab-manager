import {
  validateClinicalPatient,
  validClinicalDay,
  SEX_VALUES,
} from "../records/identity.mjs";
import { readSessionDetails } from "../records/session-details.mjs";
import { VISIT_TYPES } from "../records/visit-types.mjs";
import { MAX_PLAINTEXT_BYTES } from "./crypto.mjs";
import {
  validateBillingSnapshot,
  verifySnapshotInvoices,
} from "./billing-snapshot.mjs";
import { BILLING_COLLECTIONS } from "../records/billing.mjs";
import {
  validateConsentSnapshot,
  verifySnapshotConsents,
} from "./consent-snapshot.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const actions = new Set([
  "patient.list",
  "patient.read",
  "patient.create",
  "patient.update",
  "patient.archive",
  "backup.export",
  "agenda.read",
  "appointment.create",
  "appointment.update",
  "appointment.cancel",
  "appointment.complete",
  "session.read",
  "session.create",
  "session.update",
  "exercise.list",
  "exercise.create",
  "exercise.update",
  "exercise.archive",
]);
const encoder = new TextEncoder();
function requireValue(ok) {
  if (!ok)
    throw new Error(
      "La copia de prueba no es completa o tiene un formato no válido",
    );
}
function keys(value, expected) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...expected].sort().join(",")
  );
}
function timestamp(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value.slice(0, 23) + "Z"
  );
}
function revision(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5000;
}
function payload(value, version) {
  requireValue(
    typeof value === "string" && encoder.encode(value).length <= 1048576,
  );
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    requireValue(false);
  }
  if (version === 6) {
    validateClinicalPatient(parsed);
    return;
  }
  requireValue(
    parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof parsed.name === "string" &&
      [...parsed.name.trim()].length >= 1 &&
      [...parsed.name].length <= 150 &&
      parsed.testOnly === true &&
      (parsed.fixture === "backup-roundtrip-v1" ||
        (version >= 5 && parsed.fixture === "patient-workflow-v1")),
  );
  // Optional additions to v5: old files and histories may omit these keys.
  if (version >= 5)
    for (const [field, max] of [
      ["reason", 2000],
      ["precautions", 4000],
      ["treatment_plan", 8000],
      ["discharge_summary", 4000],
      ["discharge_date", 10],
    ])
      if (Object.hasOwn(parsed, field))
        requireValue(
          typeof parsed[field] === "string" && [...parsed[field]].length <= max,
        );
  if (version >= 5 && Object.hasOwn(parsed, "sex"))
    requireValue(
      typeof parsed.sex === "string" &&
        (!parsed.sex || SEX_VALUES.includes(parsed.sex)),
    );
  if (version >= 5 && parsed.discharge_date)
    requireValue(validClinicalDay(parsed.discharge_date));
  if (parsed.fixture === "patient-workflow-v1") {
    requireValue(
      typeof parsed.alias === "string" &&
        [...parsed.alias].length >= 1 &&
        [...parsed.alias].length <= 80 &&
        parsed.alias === parsed.alias.trim().replace(/\s+/g, " ") &&
        !/[\u0000-\u001f\u007f-\u009f]/.test(parsed.alias) &&
        parsed.name === "FICTICIO · " + parsed.alias,
    );
    for (const [field, max] of [
      ["history", 8000],
      ["exam", 8000],
      ["diagnosis", 2000],
      ["goals", 2000],
    ])
      requireValue(
        typeof parsed[field] === "string" && [...parsed[field]].length <= max,
      );
  }
}

export function validateSnapshot(value) {
  if (value?.version === 8) {
    requireValue(
      encoder.encode(JSON.stringify(value)).length <= MAX_PLAINTEXT_BYTES,
    );
    return validateBillingSnapshot(value, validateSnapshot);
  }
  if (value?.version === 7) {
    requireValue(
      encoder.encode(JSON.stringify(value)).length <= MAX_PLAINTEXT_BYTES,
    );
    return validateConsentSnapshot(value, validateSnapshot);
  }
  requireValue(
    keys(value, [
      "format",
      "version",
      ...(value.version === 6 ? ["data_mode"] : ["test_only"]),
      "clinician_id",
      "created_at",
      "patients",
      "patient_versions",
      "audit_events",
      ...(value.version >= 3 ? ["custom_exercises"] : []),
      ...(value.version >= 4 ? ["exercise_versions"] : []),
      ...(value.version >= 2
        ? [
            "appointments",
            "appointment_versions",
            "sessions",
            "session_versions",
          ]
        : []),
    ]),
  );
  requireValue(
    (value.version === 6
      ? value.format === "mlrehab-clinical-snapshot" &&
        value.data_mode === "clinical"
      : value.format === "mlrehab-clinical-test-snapshot" &&
        value.test_only === true) &&
      [1, 2, 3, 4, 5, 6].includes(value.version) &&
      uuid.test(value.clinician_id) &&
      timestamp(value.created_at),
  );
  requireValue(
    Array.isArray(value.patients) &&
      (value.version >= 5
        ? value.patients.length <= 500
        : value.patients.length === 2) &&
      Array.isArray(value.patient_versions) &&
      value.patient_versions.length >= (value.version >= 5 ? 0 : 2) &&
      value.patient_versions.length <= 5000 &&
      Array.isArray(value.audit_events) &&
      value.audit_events.length <= 10000,
  );
  requireValue(encoder.encode(JSON.stringify(value)).length <= 4 * 1024 * 1024);
  const patients = new Map(),
    versions = new Map();
  for (const p of value.patients) {
    requireValue(
      keys(p, [
        "id",
        "clinician_id",
        "payload_json",
        "revision",
        "created_at",
        "updated_at",
        "archived_at",
      ]),
    );
    requireValue(
      uuid.test(p.id) &&
        !patients.has(p.id) &&
        p.clinician_id === value.clinician_id &&
        revision(p.revision) &&
        timestamp(p.created_at) &&
        timestamp(p.updated_at) &&
        (p.archived_at === null || timestamp(p.archived_at)),
    );
    payload(p.payload_json, value.version);
    patients.set(p.id, p);
    versions.set(p.id, new Map());
  }
  for (const v of value.patient_versions) {
    requireValue(
      keys(v, [
        "patient_id",
        "revision",
        "payload_json",
        "archived",
        "created_at",
      ]),
    );
    requireValue(
      patients.has(v.patient_id) &&
        revision(v.revision) &&
        typeof v.archived === "boolean" &&
        timestamp(v.created_at) &&
        !versions.get(v.patient_id).has(v.revision),
    );
    payload(v.payload_json, value.version);
    versions.get(v.patient_id).set(v.revision, v);
  }
  for (const p of patients.values()) {
    const history = versions.get(p.id);
    requireValue(history.size === p.revision);
    for (let i = 1; i <= p.revision; i++) requireValue(history.has(i));
    const latest = history.get(p.revision);
    requireValue(
      latest.payload_json === p.payload_json &&
        latest.archived === (p.archived_at !== null),
    );
  }
  const agenda = readAgenda(value, patients);
  const exercises = readExercises(value);
  const ids = new Set(),
    changes = new Set();
  for (const e of value.audit_events) {
    requireValue(
      keys(e, [
        "id",
        "actor_id",
        "patient_id",
        "action",
        "revision",
        "created_at",
        ...(value.version >= 2 ? ["entity_type", "entity_id"] : []),
      ]),
    );
    requireValue(
      typeof e.id === "string" &&
        /^[1-9][0-9]{0,18}$/.test(e.id) &&
        BigInt(e.id) <= 9223372036854775807n &&
        !ids.has(e.id) &&
        e.actor_id === value.clinician_id &&
        actions.has(e.action) &&
        timestamp(e.created_at),
    );
    ids.add(e.id);
    if (e.action.startsWith("exercise.")) {
      requireValue(value.version >= 3 && e.patient_id === null);
      if (e.action === "exercise.list")
        requireValue(
          e.entity_type === null && e.entity_id === null && e.revision === null,
        );
      else {
        requireValue(
          e.entity_type === "exercise" &&
            exercises.has(e.entity_id) &&
            (value.version === 3
              ? e.action === "exercise.create" && e.revision === 1
              : exercises.history.get(e.entity_id).has(e.revision)),
        );
        changes.add(
          value.version === 3
            ? `exercise:${e.entity_id}`
            : `exercise:${e.entity_id}:${e.revision}:${e.action}`,
        );
      }
      continue;
    }
    if (e.action === "agenda.read") requireValue(value.version >= 2);
    if (/^(appointment|session)\./.test(e.action)) {
      requireValue(value.version >= 2);
      validateEntityAudit(e, agenda, changes);
      continue;
    }
    if (value.version >= 2)
      requireValue(e.entity_type === null && e.entity_id === null);
    if (["patient.list", "backup.export", "agenda.read"].includes(e.action))
      requireValue(e.patient_id === null && e.revision === null);
    else {
      requireValue(
        patients.has(e.patient_id) &&
          revision(e.revision) &&
          versions.get(e.patient_id).has(e.revision),
      );
      changes.add(`${e.patient_id}:${e.revision}:${e.action}`);
    }
  }
  for (const v of value.patient_versions)
    requireValue(
      changes.has(
        `${v.patient_id}:${v.revision}:${v.archived ? "patient.archive" : v.revision === 1 ? "patient.create" : "patient.update"}`,
      ),
    );
  requireValue(value.audit_events.some((e) => e.action === "backup.export"));
  for (const [kind, config] of Object.entries(agenda))
    for (const rows of config.history.values())
      for (const v of rows.values()) {
        const action =
          kind === "session"
            ? v.revision === 1
              ? "session.create"
              : "session.update"
            : v.revision === 1
              ? "appointment.create"
              : v.status === "cancelled"
                ? "appointment.cancel"
                : v.status === "completed"
                  ? "appointment.complete"
                  : "appointment.update";
        requireValue(changes.has(`${kind}:${v.id}:${v.revision}:${action}`));
      }
  for (const id of exercises.keys()) {
    if (value.version === 3) requireValue(changes.has(`exercise:${id}`));
    else
      for (const row of exercises.history.get(id).values())
        requireValue(
          changes.has(
            `exercise:${id}:${row.revision}:${row.revision === 1 ? "exercise.create" : row.archived_at ? "exercise.archive" : "exercise.update"}`,
          ),
        );
  }
  return structuredClone(value);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
export async function snapshotDigest(value) {
  const s = validateSnapshot(value);
  if (s.version >= 7) await verifySnapshotConsents(s);
  if (s.version === 8) await verifySnapshotInvoices(s);
  const rows = {
    clinician_id: s.clinician_id,
    patients: s.patients.sort((a, b) => a.id.localeCompare(b.id)),
    patient_versions: s.patient_versions.sort(
      (a, b) =>
        a.patient_id.localeCompare(b.patient_id) || a.revision - b.revision,
    ),
    audit_events: s.audit_events.sort((a, b) =>
      BigInt(a.id) < BigInt(b.id) ? -1 : 1,
    ),
  };
  if (s.version >= 2)
    Object.assign(rows, {
      appointments: s.appointments.sort((a, b) => a.id.localeCompare(b.id)),
      appointment_versions: s.appointment_versions.sort(
        (a, b) =>
          a.appointment_id.localeCompare(b.appointment_id) ||
          a.revision - b.revision,
      ),
      sessions: s.sessions.sort((a, b) => a.id.localeCompare(b.id)),
      session_versions: s.session_versions.sort(
        (a, b) =>
          a.session_id.localeCompare(b.session_id) || a.revision - b.revision,
      ),
    });
  if (s.version >= 3)
    rows.custom_exercises = s.custom_exercises.sort((a, b) =>
      a.id.localeCompare(b.id),
    );
  if (s.version >= 4)
    rows.exercise_versions = s.exercise_versions.sort(
      (a, b) =>
        a.exercise_id.localeCompare(b.exercise_id) || a.revision - b.revision,
    );
  if (s.version >= 7) {
    rows.consent_models = [...s.consent_models].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    rows.consents = [...s.consents].sort((a, b) => a.id.localeCompare(b.id));
    rows.data_mode = s.data_mode;
  }
  if (s.version === 8)
    for (const [name] of BILLING_COLLECTIONS)
      rows[name] = [...s[name]].sort((a, b) =>
        JSON.stringify(canonical(a)).localeCompare(
          JSON.stringify(canonical(b)),
        ),
      );
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify(canonical(rows))),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function readAgenda(snapshot, patients) {
  if (snapshot.version === 1) return {};
  for (const [name, limit] of [
    ["appointments", 500],
    ["appointment_versions", 2000],
    ["sessions", 500],
    ["session_versions", 2000],
  ])
    requireValue(
      Array.isArray(snapshot[name]) && snapshot[name].length <= limit,
    );
  const appointment = { rows: new Map(), history: new Map() },
    session = { rows: new Map(), history: new Map() };
  function validateRow(row, kind) {
    const expected =
      kind === "appointment"
        ? [
            "id",
            "clinician_id",
            "patient_id",
            "starts_at",
            "ends_at",
            "status",
            "revision",
            "created_at",
            "updated_at",
          ]
        : [
            "id",
            "clinician_id",
            "patient_id",
            "appointment_id",
            "evolution",
            "passive",
            "exercise",
            "revision",
            "created_at",
            "updated_at",
          ];
    if (kind === "appointment" && Object.hasOwn(row, "visit_type")) {
      requireValue(
        snapshot.version >= 5 && VISIT_TYPES.includes(row.visit_type),
      );
      expected.push("visit_type");
    }
    if (kind === "session" && Object.hasOwn(row, "details")) {
      requireValue(snapshot.version >= 5);
      readSessionDetails(row.details);
      expected.push("details");
    }
    requireValue(
      keys(row, expected) &&
        uuid.test(row.id) &&
        row.clinician_id === snapshot.clinician_id &&
        patients.has(row.patient_id) &&
        Number.isInteger(row.revision) &&
        row.revision >= 1 &&
        row.revision <= 2000 &&
        timestamp(row.created_at) &&
        timestamp(row.updated_at),
    );
    if (kind === "appointment") {
      requireValue(
        timestamp(row.starts_at) &&
          timestamp(row.ends_at) &&
          ["scheduled", "cancelled", "completed"].includes(row.status),
      );
      const minutes =
        (Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60000;
      requireValue(
        Number.isInteger(minutes) &&
          minutes >= 5 &&
          minutes <= 240 &&
          minutes % 5 === 0,
      );
    } else {
      const app = appointment.rows.get(row.appointment_id);
      requireValue(
        app && app.patient_id === row.patient_id && app.status === "completed",
      );
      for (const [field, max] of [
        ["evolution", 8000],
        ["passive", 4000],
        ["exercise", 4000],
      ])
        requireValue(
          typeof row[field] === "string" && [...row[field]].length <= max,
        );
    }
  }
  for (const [kind, config, list, versionsList, idKey] of [
    [
      "appointment",
      appointment,
      snapshot.appointments,
      snapshot.appointment_versions,
      "appointment_id",
    ],
    [
      "session",
      session,
      snapshot.sessions,
      snapshot.session_versions,
      "session_id",
    ],
  ]) {
    const appointmentSessions = new Set();
    for (const row of list) {
      validateRow(row, kind);
      requireValue(!config.rows.has(row.id));
      if (kind === "session") {
        requireValue(!appointmentSessions.has(row.appointment_id));
        appointmentSessions.add(row.appointment_id);
      }
      config.rows.set(row.id, row);
      config.history.set(row.id, new Map());
    }
    for (const version of versionsList) {
      requireValue(
        keys(version, [idKey, "revision", "payload_json", "created_at"]) &&
          config.rows.has(version[idKey]) &&
          Number.isInteger(version.revision) &&
          timestamp(version.created_at) &&
          typeof version.payload_json === "string" &&
          encoder.encode(version.payload_json).length <= 1048576,
      );
      let row;
      try {
        row = JSON.parse(version.payload_json);
      } catch {
        requireValue(false);
      }
      validateRow(row, kind);
      const current = config.rows.get(version[idKey]),
        history = config.history.get(version[idKey]);
      requireValue(
        row.id === version[idKey] &&
          row.revision === version.revision &&
          !history.has(row.revision) &&
          row.patient_id === current.patient_id &&
          row.created_at === current.created_at,
      );
      if (kind === "session")
        requireValue(row.appointment_id === current.appointment_id);
      history.set(row.revision, row);
    }
    for (const row of list) {
      const history = config.history.get(row.id);
      requireValue(history.size === row.revision);
      for (let i = 1; i <= row.revision; i++) requireValue(history.has(i));
      requireValue(
        JSON.stringify(canonical(history.get(row.revision))) ===
          JSON.stringify(canonical(row)),
      );
    }
  }
  for (const app of appointment.rows.values())
    requireValue(
      (app.status === "completed") ===
        [...session.rows.values()].some((s) => s.appointment_id === app.id),
    );
  return { appointment, session };
}
function validateEntityAudit(event, agenda, changes) {
  const kind = event.action.startsWith("appointment.")
    ? "appointment"
    : "session";
  const entity = agenda[kind].rows.get(event.entity_id),
    history = agenda[kind].history.get(event.entity_id);
  requireValue(
    event.entity_type === kind &&
      entity &&
      event.patient_id === entity.patient_id &&
      Number.isInteger(event.revision) &&
      history.has(event.revision),
  );
  changes.add(`${kind}:${event.entity_id}:${event.revision}:${event.action}`);
}

function readExercises(snapshot) {
  const result = new Map();
  result.history = new Map();
  if (snapshot.version < 3) return result;
  requireValue(
    Array.isArray(snapshot.custom_exercises) &&
      snapshot.custom_exercises.length <= 500,
  );
  const categories = [
      "isometric",
      "dynamic",
      "concentric",
      "eccentric",
      "plyometric",
      "other",
    ],
    regions = [
      "cervical",
      "shoulder",
      "elbow-forearm",
      "wrist-hand",
      "trunk",
      "hip",
      "knee",
      "ankle-foot",
    ],
    names = new Set();
  function validateRow(row) {
    requireValue(
      keys(row, [
        "id",
        "clinician_id",
        "name",
        "category",
        "regions",
        "created_at",
        ...(snapshot.version >= 4
          ? ["revision", "updated_at", "archived_at"]
          : []),
      ]) &&
        uuid.test(row.id) &&
        row.clinician_id === snapshot.clinician_id &&
        typeof row.name === "string" &&
        [...row.name.trim()].length >= 1 &&
        [...row.name].length <= 120 &&
        !/[\u0000-\u001f\u007f-\u009f]/.test(row.name) &&
        categories.includes(row.category) &&
        Array.isArray(row.regions) &&
        row.regions.length <= 8 &&
        new Set(row.regions).size === row.regions.length &&
        row.regions.every((r) => regions.includes(r)) &&
        timestamp(row.created_at),
    );
    if (snapshot.version >= 4)
      requireValue(
        Number.isInteger(row.revision) &&
          row.revision >= 1 &&
          row.revision <= 2000 &&
          timestamp(row.updated_at) &&
          (row.archived_at === null || timestamp(row.archived_at)),
      );
  }
  for (const row of snapshot.custom_exercises) {
    validateRow(row);
    const name = row.name
      .trim()
      .replace(/\s+/g, " ")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("es");
    requireValue(!result.has(row.id) && !names.has(name));
    names.add(name);
    result.set(row.id, row);
    result.history.set(row.id, new Map());
  }
  if (snapshot.version >= 4) {
    requireValue(
      Array.isArray(snapshot.exercise_versions) &&
        snapshot.exercise_versions.length <= 2000,
    );
    for (const version of snapshot.exercise_versions) {
      requireValue(
        keys(version, [
          "exercise_id",
          "revision",
          "payload_json",
          "created_at",
        ]) &&
          result.has(version.exercise_id) &&
          timestamp(version.created_at) &&
          typeof version.payload_json === "string" &&
          encoder.encode(version.payload_json).length <= 1048576,
      );
      let row;
      try {
        row = JSON.parse(version.payload_json);
      } catch {
        requireValue(false);
      }
      validateRow(row);
      const current = result.get(version.exercise_id),
        history = result.history.get(version.exercise_id);
      requireValue(
        row.id === version.exercise_id &&
          row.revision === version.revision &&
          row.created_at === current.created_at &&
          !history.has(row.revision),
      );
      history.set(row.revision, row);
    }
    for (const row of result.values()) {
      const history = result.history.get(row.id);
      requireValue(history.size === row.revision);
      for (let i = 1; i <= row.revision; i++) requireValue(history.has(i));
      requireValue(
        JSON.stringify(canonical(history.get(row.revision))) ===
          JSON.stringify(canonical(row)),
      );
      requireValue(history.get(1).archived_at === null);
    }
  }
  return result;
}
