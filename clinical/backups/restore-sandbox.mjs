// Node-only: always creates a NEW in-memory PostgreSQL database. No URL/target parameter.
import { PGlite } from "@electric-sql/pglite";
import { decryptBackup } from "./crypto.mjs";
import { validateSnapshot, snapshotDigest } from "./snapshot.mjs";
import { MODEL_COLUMNS, CONSENT_COLUMNS } from "../records/consents.mjs";
import { BILLING_COLLECTIONS } from "../records/billing.mjs";
export async function restoreEncryptedToSandbox(encrypted, password) {
  const source = validateSnapshot(await decryptBackup(encrypted, password)),
    db = new PGlite();
  try {
    await snapshotDigest(source);
    await db.exec(`begin;
      create table patients(id uuid primary key,clinician_id uuid not null,payload jsonb not null,revision integer not null check(revision>0),created_at timestamptz not null,updated_at timestamptz not null,archived_at timestamptz);
      create table patient_versions(patient_id uuid references patients(id),revision integer check(revision>0),payload jsonb not null,archived boolean not null,created_at timestamptz not null,primary key(patient_id,revision));
      create table audit_events(id bigint generated always as identity primary key,actor_id uuid not null,patient_id uuid references patients(id),action text not null,revision integer,created_at timestamptz not null,entity_type text,entity_id uuid);`);
    for (const p of source.patients)
      await db.query(
        "insert into patients values($1,$2,$3::jsonb,$4,$5,$6,$7)",
        [
          p.id,
          p.clinician_id,
          p.payload_json,
          p.revision,
          p.created_at,
          p.updated_at,
          p.archived_at,
        ],
      );
    for (const v of source.patient_versions)
      await db.query(
        "insert into patient_versions values($1,$2,$3::jsonb,$4,$5)",
        [v.patient_id, v.revision, v.payload_json, v.archived, v.created_at],
      );
    if (source.version >= 2) {
      await db.exec(`create table appointments(id uuid primary key,clinician_id uuid not null,patient_id uuid not null references patients(id),starts_at timestamptz not null,ends_at timestamptz not null,status text not null check(status in ('scheduled','cancelled','completed')),revision integer not null check(revision>0),created_at timestamptz not null,updated_at timestamptz not null,visit_type text not null default 'unclassified' check(visit_type in ('unclassified','first_visit','follow_up','gym')),check(ends_at>starts_at));
        create table appointment_versions(appointment_id uuid references appointments(id),revision integer check(revision>0),payload jsonb not null,created_at timestamptz not null,primary key(appointment_id,revision));
        create table clinical_sessions(id uuid primary key,clinician_id uuid not null,patient_id uuid not null references patients(id),appointment_id uuid not null unique references appointments(id),evolution text not null,passive text not null,exercise text not null,revision integer not null check(revision>0),created_at timestamptz not null,updated_at timestamptz not null);
        create table session_versions(session_id uuid references clinical_sessions(id),revision integer check(revision>0),payload jsonb not null,created_at timestamptz not null,primary key(session_id,revision));`);
      await db.exec(
        "alter table clinical_sessions add column details jsonb not null default '{}'::jsonb",
      );
      for (const a of source.appointments)
        await db.query(
          "insert into appointments values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            a.id,
            a.clinician_id,
            a.patient_id,
            a.starts_at,
            a.ends_at,
            a.status,
            a.revision,
            a.created_at,
            a.updated_at,
            a.visit_type ?? "unclassified",
          ],
        );
      for (const v of source.appointment_versions)
        await db.query(
          "insert into appointment_versions values($1,$2,$3::jsonb,$4)",
          [v.appointment_id, v.revision, v.payload_json, v.created_at],
        );
      for (const s of source.sessions)
        await db.query(
          "insert into clinical_sessions values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)",
          [
            s.id,
            s.clinician_id,
            s.patient_id,
            s.appointment_id,
            s.evolution,
            s.passive,
            s.exercise,
            s.revision,
            s.created_at,
            s.updated_at,
            JSON.stringify(s.details ?? {}),
          ],
        );
      for (const v of source.session_versions)
        await db.query(
          "insert into session_versions values($1,$2,$3::jsonb,$4)",
          [v.session_id, v.revision, v.payload_json, v.created_at],
        );
    }
    if (source.version >= 3) {
      await db.exec(
        "create table custom_exercises(id uuid primary key,clinician_id uuid not null,name text not null,category text not null,regions text[] not null,created_at timestamptz not null)",
      );
      for (const e of source.custom_exercises)
        await db.query(
          "insert into custom_exercises values($1,$2,$3,$4,$5,$6)",
          [e.id, e.clinician_id, e.name, e.category, e.regions, e.created_at],
        );
    }
    if (source.version >= 4) {
      await db.exec(
        "alter table custom_exercises add column revision integer,add column updated_at timestamptz,add column archived_at timestamptz;create table exercise_versions(exercise_id uuid references custom_exercises(id),revision integer,payload jsonb,created_at timestamptz,primary key(exercise_id,revision))",
      );
      for (const e of source.custom_exercises)
        await db.query(
          "update custom_exercises set revision=$2,updated_at=$3,archived_at=$4 where id=$1",
          [e.id, e.revision, e.updated_at, e.archived_at],
        );
      for (const v of source.exercise_versions)
        await db.query(
          "insert into exercise_versions values($1,$2,$3::jsonb,$4)",
          [v.exercise_id, v.revision, v.payload_json, v.created_at],
        );
    }
    if (source.version >= 7) {
      await db.exec(`create table consent_models(id text not null,clinician_id uuid not null,payload_json text not null,created_at timestamptz not null,primary key(clinician_id,id));
      create table consents(id uuid primary key,clinician_id uuid not null,patient_id uuid references patients(id),model_id text not null,data_mode text not null,payload_json text not null,content_sha256 text not null,signed_at timestamptz not null,revision integer not null,revoked_at timestamptz,revocation_json text,revocation_sha256 text,foreign key(clinician_id,model_id) references consent_models(clinician_id,id));`);
      for (const [name, columns] of [
        ["consent_models", MODEL_COLUMNS],
        ["consents", CONSENT_COLUMNS],
      ])
        for (const row of source[name])
          await db.query(
            `insert into ${name}(${columns.join(",")}) values(${columns.map((_, i) => "$" + (i + 1)).join(",")})`,
            columns.map((k) => row[k]),
          );
    }
    if (source.version === 8) {
      for (const [name, , columns] of BILLING_COLLECTIONS) {
        const physical = (key) =>
          key === "payload_json" && name !== "invoices" ? "payload" : key;
        const type = (key) =>
          key === "received"
            ? "boolean"
            : ["revision", "amount_cents", "year", "sequence"].includes(key)
              ? "integer"
              : key.endsWith("_at")
                ? "timestamptz"
                : [
                      "id",
                      "appointment_id",
                      "clinician_id",
                      "patient_id",
                      "request_id",
                      "rectifies_id",
                    ].includes(key)
                  ? "uuid"
                  : key === "payload_json" && name !== "invoices"
                    ? "jsonb"
                    : "text";
        await db.exec(
          `create table ${name}(${columns.map((key) => physical(key) + " " + type(key)).join(",")})`,
        );
        for (const row of source[name])
          await db.query(
            `insert into ${name}(${columns.map(physical).join(",")}) values(${columns.map((_, i) => "$" + (i + 1)).join(",")})`,
            columns.map((key) => row[key]),
          );
      }
    }
    for (const e of source.audit_events)
      await db.query(
        "insert into audit_events(id,actor_id,patient_id,action,revision,created_at,entity_type,entity_id) overriding system value values($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          e.id,
          e.actor_id,
          e.patient_id,
          e.action,
          e.revision,
          e.created_at,
          e.entity_type ?? null,
          e.entity_id ?? null,
        ],
      );
    await db.query(
      "select setval(pg_get_serial_sequence('audit_events','id'),$1::bigint,true)",
      [
        source.audit_events.reduce(
          (max, e) => (BigInt(e.id) > BigInt(max) ? e.id : max),
          "1",
        ),
      ],
    );
    // Identifiers below are code constants; every imported value above is a SQL parameter.
    async function rows(table, fields, times, order, casts = {}) {
      const projection = fields
        .map(
          (field) =>
            `'${field}',${times.includes(field) ? `to_char(${field} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` : (casts[field] ?? field)}`,
        )
        .join(",");
      return (
        await db.query(
          `select (jsonb_build_object(${projection})${table === "appointments" ? " || case when visit_type='unclassified' then '{}'::jsonb else jsonb_build_object('visit_type',visit_type) end" : table === "clinical_sessions" ? " || case when details='{}'::jsonb then '{}'::jsonb else jsonb_build_object('details',details) end" : ""}) as record from ${table} order by ${order}`,
        )
      ).rows.map((r) => r.record);
    }
    const restored = {
      format: source.format,
      version: source.version,
      ...(source.version >= 6
        ? { data_mode: source.data_mode }
        : { test_only: source.test_only }),
      clinician_id: source.clinician_id,
      created_at: source.created_at,
      patients: await rows(
        "patients",
        [
          "id",
          "clinician_id",
          "payload_json",
          "revision",
          "created_at",
          "updated_at",
          "archived_at",
        ],
        ["created_at", "updated_at", "archived_at"],
        "id",
        { payload_json: "payload::text" },
      ),
      patient_versions: await rows(
        "patient_versions",
        ["patient_id", "revision", "payload_json", "archived", "created_at"],
        ["created_at"],
        "patient_id,revision",
        { payload_json: "payload::text" },
      ),
      audit_events: await rows(
        "audit_events",
        [
          "id",
          "actor_id",
          "patient_id",
          "action",
          "revision",
          "created_at",
          ...(source.version >= 2 ? ["entity_type", "entity_id"] : []),
        ],
        ["created_at"],
        "id",
        { id: "id::text" },
      ),
    };
    let agendaCounts = null;
    if (source.version >= 2) {
      Object.assign(restored, {
        appointments: await rows(
          "appointments",
          [
            "id",
            "clinician_id",
            "patient_id",
            "starts_at",
            "ends_at",
            "status",
            "revision",
            "created_at",
            "updated_at",
          ],
          ["starts_at", "ends_at", "created_at", "updated_at"],
          "id",
        ),
        appointment_versions: await rows(
          "appointment_versions",
          ["appointment_id", "revision", "payload_json", "created_at"],
          ["created_at"],
          "appointment_id,revision",
          { payload_json: "payload::text" },
        ),
        sessions: await rows(
          "clinical_sessions",
          [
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
          ],
          ["created_at", "updated_at"],
          "id",
        ),
        session_versions: await rows(
          "session_versions",
          ["session_id", "revision", "payload_json", "created_at"],
          ["created_at"],
          "session_id,revision",
          { payload_json: "payload::text" },
        ),
      });
      agendaCounts = {
        appointments: restored.appointments.length,
        appointmentVersions: restored.appointment_versions.length,
        sessions: restored.sessions.length,
        sessionVersions: restored.session_versions.length,
      };
    }
    if (source.version >= 3)
      restored.custom_exercises = await rows(
        "custom_exercises",
        [
          "id",
          "clinician_id",
          "name",
          "category",
          "regions",
          "created_at",
          ...(source.version >= 4
            ? ["revision", "updated_at", "archived_at"]
            : []),
        ],
        ["created_at", "updated_at", "archived_at"],
        "id",
      );
    if (source.version >= 4)
      restored.exercise_versions = await rows(
        "exercise_versions",
        ["exercise_id", "revision", "payload_json", "created_at"],
        ["created_at"],
        "exercise_id,revision",
        { payload_json: "payload::text" },
      );
    if (source.version >= 7) {
      restored.consent_models = await rows(
        "consent_models",
        MODEL_COLUMNS,
        ["created_at"],
        "id",
      );
      restored.consents = await rows(
        "consents",
        CONSENT_COLUMNS,
        ["signed_at", "revoked_at"],
        "id",
      );
    }
    if (source.version === 8)
      for (const [name, , columns, order] of BILLING_COLLECTIONS)
        restored[name] = await rows(
          name,
          columns,
          columns.filter((key) => key.endsWith("_at")),
          order,
          name === "invoices" ? {} : { payload_json: "payload::text" },
        );
    const sourceHash = await snapshotDigest(source),
      restoredHash = await snapshotDigest(restored);
    if (sourceHash !== restoredHash) throw new Error();
    await db.exec("commit");
    return {
      db,
      sourceHash,
      restoredHash,
      counts: {
        patients: restored.patients.length,
        versions: restored.patient_versions.length,
        events: restored.audit_events.length,
      },
      agendaCounts,
      exerciseVersionsCount:
        source.version >= 4 ? restored.exercise_versions.length : null,
      exerciseCount:
        source.version >= 3 ? restored.custom_exercises.length : null,
    };
  } catch {
    await db.exec("rollback").catch(() => {});
    await db.close();
    throw new Error("No se ha podido restaurar la copia en el entorno aislado");
  }
}
