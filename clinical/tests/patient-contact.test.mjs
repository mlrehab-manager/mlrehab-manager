import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import {
  normalizeIdentity,
  validateClinicalPatient,
} from "../records/identity.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  destinationGuard,
  recoveryDataSql,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";

const identity = {
  given_name: "Persona",
  family_name: "Sintética",
  birth_date: "1990-01-02",
  phone: "",
  email: "",
};
const contact = { address: "Calle de Ejemplo 1, puerta 2", dni: "12345678Z" };
let s, legacy, current, previous;
const call = async (name, args = []) =>
  (
    await s.db.query(
      `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as result`,
      args,
    )
  ).rows[0].result;
const register = (value, id = crypto.randomUUID()) =>
  call("clinical_patient_register", [JSON.stringify(value), id]);
const patch = (id, revision, value) =>
  call("clinical_patient_save_fields_test", [
    id,
    revision,
    JSON.stringify(value),
  ]);
const denied = (code, fn) => assert.rejects(fn, (e) => e.code === code);

before(async () => {
  s = await testSource({ migrationLimit: 19 });
  await s.db.query(
    "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic-contact-test' where user_id=$1",
    [A],
  );
  await s.asUser();
  legacy = await register(identity);
  await patch(legacy.id, 1, { history: "Historia anterior sintética" });
  await s.db.exec("reset role");
  previous = (
    await s.db.query(
      "select p.payload::text,p.revision,p.updated_at,(select jsonb_agg(to_jsonb(v) order by v.revision) from clinical_private.patient_versions v where v.patient_id=p.id) as versions from clinical_private.patients p where p.id=$1",
      [legacy.id],
    )
  ).rows[0];
  await s.db.exec(
    await readFile(
      new URL(
        "../migrations/20261215222612_patient_contact_fields.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await s.asUser();
});
after(async () => {
  await s?.db.close();
});

test("patient contact migration preserves earlier clinical records and their exact history", async () => {
  await s.db.exec("reset role");
  const after = (
    await s.db.query(
      "select p.payload::text,p.revision,p.updated_at,(select jsonb_agg(to_jsonb(v) order by v.revision) from clinical_private.patient_versions v where v.patient_id=p.id) as versions from clinical_private.patients p where p.id=$1",
      [legacy.id],
    )
  ).rows[0];
  assert.deepEqual(after, previous);
  await s.asUser();
  const row = await call("clinical_patient_get", [legacy.id]);
  validateClinicalPatient(row.payload);
  assert.equal(Object.hasOwn(row.payload, "address"), false);
  assert.equal(Object.hasOwn(row.payload, "dni"), false);
  assert.equal(
    (await register({ ...identity, address: "", dni: "" }, legacy.id))
      .already_present,
    true,
  );
});

test("patient contact normalization agrees with the server and retries distinguish changed identity", async () => {
  const input = {
    ...identity,
    address: "  Calle de Ejemplo  1, puerta 2 ",
    dni: " 12345678-z ",
  };
  const normalized = normalizeIdentity(input);
  assert.deepEqual(normalized, { ...identity, ...contact });
  current = await register(input);
  assert.equal((await register(normalized, current.id)).already_present, true);
  await denied("40001", () =>
    register({ ...normalized, dni: "X1234567L" }, current.id),
  );
  const row = await call("clinical_patient_get", [current.id]);
  assert.equal(row.payload.address, contact.address);
  assert.equal(row.payload.dni, contact.dni);
  validateClinicalPatient(row.payload);
  assert.deepEqual(normalizeIdentity(identity), identity);
});

test("patient contact fields reject invalid data on both client and server", async () => {
  for (const fields of [
    { address: "x".repeat(501) },
    { address: "line\nbreak" },
    { address: null },
    { dni: "12" },
    { dni: "x".repeat(21) },
    { dni: "ñ123" },
    { dni: "12/34" },
    { dni: 123 },
  ]) {
    assert.throws(() => normalizeIdentity({ ...identity, ...fields }));
    await denied("22023", () => register({ ...identity, ...fields }));
  }
  for (const fields of [
    { address: "x".repeat(501) },
    { dni: "12/34" },
    { dni: null },
  ])
    await denied("22023", () => patch(current.id, 1, fields));
  const row = await call("clinical_patient_get", [current.id]);
  assert.equal(row.revision, 1);
  assert.equal(row.payload.dni, contact.dni);
});

test("patient contact edits preserve notes, reject stale writes and support explicit clearing", async () => {
  await patch(current.id, 1, {
    history: "Evolución sintética",
    address: "  Otra calle  2 ",
    dni: "x1234567-l",
  });
  await denied("40001", () => patch(current.id, 1, { dni: "12345678Z" }));
  await patch(current.id, 2, { phone: "+34 000 000 000" });
  let row = await call("clinical_patient_get", [current.id]);
  assert.equal(row.payload.address, "Otra calle 2");
  assert.equal(row.payload.dni, "X1234567L");
  assert.equal(row.payload.history, "Evolución sintética");
  await patch(current.id, 3, { address: "", dni: "" });
  row = await call("clinical_patient_get", [current.id]);
  assert.equal(row.payload.address, "");
  assert.equal(row.payload.dni, "");
  assert.equal(row.payload.history, "Evolución sintética");
  await patch(current.id, 4, contact);
  await patch(legacy.id, 2, {
    reason: "Motivo nuevo sin reescribir identificación antigua",
  });
});

test("patient contact updates retain MFA and owner restrictions", async () => {
  await s.asUser(A, "aal1", SA);
  await denied("42501", () => patch(current.id, 5, contact));
  await s.asUser(B);
  await denied("40001", () => patch(current.id, 5, contact));
  await s.asUser();
  assert.equal((await call("clinical_patient_get", [current.id])).revision, 5);
});

test("hour-long appointments reject a conflict in the last quarter and preserve the rejected booking", async () => {
  const saved = await call("clinical_appointment_save_typed", [
    null,
    null,
    current.id,
    "2026-12-01T09:45",
    45,
    "scheduled",
    "follow_up",
  ]);
  await denied("23P01", () =>
    call("clinical_appointment_save_typed", [
      null,
      null,
      current.id,
      "2026-12-01T09:00",
      60,
      "scheduled",
      "follow_up",
    ]),
  );
  const day = await call("clinical_agenda_week", ["2026-12-01"]);
  assert.equal(day.appointments.length, 1);
  assert.equal(day.appointments[0].id, saved.id);
  assert.equal(day.appointments[0].starts_at, saved.starts_at);
  assert.equal(day.appointments[0].ends_at, saved.ends_at);
  const cancelled = await call("clinical_appointment_save_typed", [
    saved.id,
    1,
    current.id,
    "2026-12-01T09:45",
    45,
    "cancelled",
    "follow_up",
  ]);
  assert.equal(cancelled.ends_at, saved.ends_at);
  const hourly = await call("clinical_appointment_save_typed", [
    null,
    null,
    current.id,
    "2026-12-01T09:00",
    60,
    "scheduled",
    "follow_up",
  ]);
  assert.equal(
    Date.parse(hourly.ends_at) - Date.parse(hourly.starts_at),
    3600000,
  );
});

test("patient contact and mixed old/new histories survive encrypted v7 backups and isolated service restore", async () => {
  const raw = await s.rpc("clinical_backup_export_test");
  const snapshot = validateSnapshot(
    raw.version === 7
      ? raw
      : {
          ...raw,
          format: "mlrehab-snapshot",
          version: 7,
          consent_models: [],
          consents: [],
        },
  );
  const payload = JSON.parse(
    snapshot.patients.find((p) => p.id === current.id).payload_json,
  );
  assert.equal(payload.dni, contact.dni);
  assert.equal(payload.address, contact.address);
  assert.equal(
    Object.hasOwn(
      JSON.parse(
        snapshot.patient_versions.find((p) => p.patient_id === legacy.id)
          .payload_json,
      ),
      "dni",
    ),
    false,
  );
  const restored = await restoreEncryptedToSandbox(
    await encryptBackup(snapshot, "Synthetic contact backup passphrase"),
    "Synthetic contact backup passphrase",
  );
  try {
    assert.equal(restored.sourceHash, restored.restoredHash);
  } finally {
    await restored.db.close();
  }
  const target = await testSource();
  try {
    await target.db.exec("delete from clinical_private.authorized_clinicians");
    await target.db.exec(destinationGuard("synthetic-contact-recovery"));
    await target.db.exec(
      (
        await recoveryDataSql(snapshot, "synthetic-contact-recovery", {
          allowClinical: true,
        })
      ).sql,
    );
    const readback = (await target.db.query(snapshotQuery(snapshot))).rows[0]
      .snapshot;
    assert.equal(
      await snapshotDigest(readback),
      await snapshotDigest(snapshot),
    );
  } finally {
    await target.db.close();
  }
});
