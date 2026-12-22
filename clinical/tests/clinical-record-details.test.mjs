import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import { validateClinicalPatient } from "../records/identity.mjs";
import {
  emptySessionDetails,
  readSessionDetails,
} from "../records/session-details.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  recoveryDataSql,
  destinationGuard,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";
let s, legacy, patient, appointment, session, oldPayload, oldSession;
const q = (name, args = []) =>
  s.db
    .query(
      `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as result`,
      args,
    )
    .then((r) => r.rows[0].result);
const denied = (code, fn) => assert.rejects(fn, (e) => e.code === code);
before(async () => {
  s = await testSource({ migrationLimit: 23 });
  await s.db.query(
    "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic' where user_id=$1",
    [A],
  );
  await s.asUser();
  legacy = await q("clinical_patient_register", [
    JSON.stringify({ given_name: "Antigua", family_name: "Sintética" }),
    crypto.randomUUID(),
  ]);
  appointment = await q("clinical_appointment_save_typed", [
    null,
    null,
    legacy.id,
    "2026-11-18T09:00",
    60,
    "scheduled",
    "follow_up",
  ]);
  session = await q("clinical_session_save_test", [
    null,
    null,
    appointment.id,
    "Evolución anterior",
    "Pasivo anterior",
    "Ejercicio anterior",
  ]);
  oldPayload = (await q("clinical_patient_get", [legacy.id])).payload;
  oldSession = structuredClone(session);
  await s.db.exec("reset role");
  await s.db.exec(
    await readFile(
      new URL(
        "../migrations/20261222094649_clinical_record_details.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const cfg = JSON.stringify({
    profile: {
      name: "Profesional Sintético",
      registration: "0000",
      address: "Domicilio sintético 1",
      email: "synthetic@example.invalid",
    },
  });
  await s.db.query(
    "insert into clinical_private.practice_configurations(clinician_id,payload_json,sha256,revision)values($1,$2,encode(sha256(convert_to($2,'UTF8')),'hex'),1)",
    [A, cfg],
  );
  await s.asUser();
});
after(async () => s?.db.close());
test("the additive migration preserves previous patient records and session evidence without filling unknown identity", async () => {
  const row = await q("clinical_patient_get", [legacy.id]);
  assert.deepEqual(row.payload, oldPayload);
  assert.equal(row.payload.birth_date, "");
  assert.equal(row.payload.dni, undefined);
  assert.deepEqual(
    await q("clinical_session_get_test", [appointment.id]),
    oldSession,
  );
  assert.equal(
    (await q("clinical_session_get_test", [appointment.id])).details,
    undefined,
  );
  validateClinicalPatient(row.payload);
});
test("complete intake requires birth date and document while legacy incomplete charts remain editable", async () => {
  for (const identity of [
    { given_name: "Persona", family_name: "Sintética" },
    {
      given_name: "Persona",
      family_name: "Sintética",
      birth_date: "1990-01-02",
    },
    {
      given_name: "Persona",
      family_name: "Sintética",
      birth_date: "1990-01-02",
      dni: "12345678Z",
      sex: "guessed",
    },
  ])
    await denied("22023", () =>
      q("clinical_patient_register_complete", [
        JSON.stringify(identity),
        crypto.randomUUID(),
      ]),
    );
  patient = await q("clinical_patient_register_complete", [
    JSON.stringify({
      given_name: "Persona",
      family_name: "Sintética",
      birth_date: "1990-01-02",
      dni: "12345678-z",
      sex: "female",
    }),
    crypto.randomUUID(),
  ]);
  const row = await q("clinical_patient_get", [patient.id]);
  assert.equal(row.payload.sex, "female");
  assert.equal(row.payload.dni, "12345678Z");
  const updated = await q("clinical_patient_save_fields_test", [
    legacy.id,
    1,
    JSON.stringify({
      treatment_plan: "Plan sintético",
      discharge_date: "2026-11-20",
      discharge_summary: "Motivo y recomendaciones sintéticos",
      sex: "not_specified",
    }),
  ]);
  legacy.revision = updated.revision;
  const result = await q("clinical_patient_get", [legacy.id]);
  assert.equal(result.payload.birth_date, "");
  assert.equal(result.payload.dni, undefined);
  assert.equal(result.payload.treatment_plan, "Plan sintético");
  validateClinicalPatient(result.payload);
  for (const fields of [
    { sex: "invented" },
    { discharge_date: "2099-01-01" },
    { discharge_date: "2026-02-31" },
    { treatment_plan: "x".repeat(8001) },
  ])
    await denied("22023", () =>
      q("clinical_patient_save_fields_test", [
        legacy.id,
        legacy.revision,
        JSON.stringify(fields),
      ]),
    );
});
test("new endpoints retain admitted current AAL2, ownership and optimistic version checks", async () => {
  for (const args of [
    ["", "aal2", SA, "anon"],
    [A, "aal1", SA],
    [A, "aal2", B],
  ]) {
    await s.asUser(...args);
    await denied("42501", () =>
      q("clinical_patient_register_complete", [
        JSON.stringify({}),
        crypto.randomUUID(),
      ]),
    );
    await denied("42501", () =>
      q("clinical_session_save_details", [
        session.id,
        session.revision,
        appointment.id,
        "",
        "",
        "",
        JSON.stringify(emptySessionDetails()),
      ]),
    );
  }
  await s.asUser(B);
  await denied("42501", () =>
    q("clinical_session_save_details", [
      session.id,
      1,
      appointment.id,
      "",
      "",
      "",
      JSON.stringify(emptySessionDetails()),
    ]),
  );
  await s.asUser();
  await denied("40001", () =>
    q("clinical_session_save_details", [
      session.id,
      77,
      appointment.id,
      "",
      "",
      "",
      JSON.stringify(emptySessionDetails()),
    ]),
  );
});
test("session incidents and both needling techniques share the clinical revision, frozen author and legacy-safe history", async () => {
  const details = {
    incidents: "Incidencia sintética",
    epi: {
      area: "Zona sintética EPI",
      parameters: "Parámetros sintéticos de registro",
      needles: 2,
    },
    dry_needling: {
      area: "Zona sintética punción",
      parameters: "Parámetros sintéticos de registro",
      needles: 1,
    },
  };
  session = await q("clinical_session_save_details", [
    session.id,
    1,
    appointment.id,
    "Evolución nueva",
    "Pasivo anterior",
    "Ejercicio anterior",
    JSON.stringify(details),
  ]);
  assert.equal(session.revision, 2);
  assert.equal(session.details.epi.needles, 2);
  assert.equal(session.details.dry_needling.needles, 1);
  assert.deepEqual(session.details.author, {
    name: "Profesional Sintético",
    registration: "0000",
  });
  assert(session.created_at);
  assert.equal(session.clinician_id, A);
  readSessionDetails(session.details);
  await denied("22023", () =>
    q("clinical_session_save_details", [
      session.id,
      2,
      appointment.id,
      "",
      "",
      "",
      JSON.stringify({
        ...details,
        author: { name: "Suplantado", registration: "9999" },
      }),
    ]),
  );
  for (const needles of [-1, 1.5, "2", 1001])
    await denied("22023", () =>
      q("clinical_session_save_details", [
        session.id,
        2,
        appointment.id,
        "",
        "",
        "",
        JSON.stringify({ ...details, epi: { ...details.epi, needles } }),
      ]),
    );
  session = await q("clinical_session_save_test", [
    session.id,
    2,
    appointment.id,
    "Edición desde cliente previo",
    "Pasivo anterior",
    "Ejercicio anterior",
  ]);
  assert.equal(session.revision, 3);
  assert.equal(session.details.incidents, "Incidencia sintética");
  await s.db.exec("reset role");
  await s.db.query(
    "update clinical_private.practice_configurations set payload_json=$2 where clinician_id=$1",
    [
      A,
      JSON.stringify({
        profile: { name: "Otro nombre sintético", registration: "9999" },
      }),
    ],
  );
  await s.asUser();
  session = await q("clinical_session_save_details", [
    session.id,
    3,
    appointment.id,
    "Evolución final",
    "Pasivo anterior",
    "Ejercicio anterior",
    JSON.stringify(details),
  ]);
  assert.equal(session.details.author.name, "Profesional Sintético");
});
test("extended identities, discharge, incidents, needles and author survive encrypted and isolated service recovery", async () => {
  const legacyFormat = validateSnapshot(
    await s.rpc("clinical_backup_export_test"),
  );
  assert.equal(legacyFormat.version, 6);
  await q("clinical_billing_settings_get");
  const snapshot = validateSnapshot(await s.rpc("clinical_backup_export_test"));
  assert.equal(snapshot.version, 8);
  const hash = await snapshotDigest(snapshot);
  const restored = await restoreEncryptedToSandbox(
    await encryptBackup(snapshot, "Frase sintética de historia completa"),
    "Frase sintética de historia completa",
  );
  try {
    assert.equal(restored.sourceHash, hash);
    assert.equal(restored.restoredHash, hash);
    assert.equal(
      (
        await restored.db.query(
          "select details->'epi'->>'needles' n from clinical_sessions where id=$1",
          [session.id],
        )
      ).rows[0].n,
      "2",
    );
  } finally {
    await restored.db.close();
  }
  const target = await testSource();
  try {
    await target.db.exec("delete from clinical_private.authorized_clinicians");
    await target.db.exec(destinationGuard("clinical-details-isolated"));
    await target.db.exec(
      (
        await recoveryDataSql(snapshot, "clinical-details-isolated", {
          allowClinical: true,
        })
      ).sql,
    );
    assert.equal(
      await snapshotDigest(
        (await target.db.query(snapshotQuery(snapshot))).rows[0].snapshot,
      ),
      hash,
    );
  } finally {
    await target.db.close();
  }
  const malformed = structuredClone(snapshot);
  malformed.sessions[0].details.epi.needles = "2";
  assert.throws(() => validateSnapshot(malformed));
});
