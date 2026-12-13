import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import { consentFixture } from "../backups/consent-fixture.mjs";
import {
  verifyConsent,
  readModel,
  readConsent,
  hash,
} from "../records/consents.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  recoveryDataSql,
  destinationGuard,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";
let s, patient, fixture, saved;
const call = async (name, args = []) => {
  const placeholders = args.map((_, i) => "$" + (i + 1)).join(",");
  return (
    await s.db.query(`select public.${name}(${placeholders}) result`, args)
  ).rows[0].result;
};
const denied = (code, fn) => assert.rejects(fn, (e) => e.code === code);
before(async () => {
  s = await testSource();
  await s.asUser();
  patient = await call("clinical_patient_create_test", [
    "Consentimiento",
    crypto.randomUUID(),
  ]);
  patient = await call("clinical_patient_get", [patient.id]);
  fixture = await consentFixture(patient.payload.name);
});
after(async () => s?.db.close());
test("consent endpoints require admission, current AAL2 and the owner live session", async () => {
  for (const args of [
    ["", "aal2", SA, "anon"],
    [A, "aal1", SA],
    [A, "aal2", B],
  ]) {
    await s.asUser(...args);
    for (const [name, values] of [
      ["clinical_consent_list", [patient.id]],
      ["clinical_consent_get", [patient.id, crypto.randomUUID()]],
      [
        "clinical_consent_sign",
        [patient.id, crypto.randomUUID(), fixture.model, fixture.payload],
      ],
      ["clinical_consent_revoke", [patient.id, crypto.randomUUID(), "{}"]],
    ])
      await denied("42501", () => call(name, values));
  }
  await s.asUser();
});
test("signing is immutable, patient-scoped and idempotent after a lost response", async () => {
  const id = crypto.randomUUID();
  saved = await call("clinical_consent_sign", [
    patient.id,
    id,
    fixture.model,
    fixture.payload,
  ]);
  assert.equal(saved.revision, 1);
  assert.deepEqual(
    await call("clinical_consent_sign", [
      patient.id,
      id,
      fixture.model,
      fixture.payload,
    ]),
    saved,
  );
  await denied("40001", () =>
    call("clinical_consent_sign", [
      patient.id,
      id,
      fixture.model,
      JSON.stringify({ ...fixture.fields, explanation: "Otro texto" }),
    ]),
  );
  const r = await call("clinical_consent_get", [patient.id, id]);
  await verifyConsent(r.consent, r.model);
  assert.equal((await call("clinical_consent_list", [patient.id])).length, 1);
  await s.db.exec("reset role");
  await denied("23514", () =>
    s.db.query(
      "update clinical_private.consents set payload_json=$1 where id=$2",
      ["{}", id],
    ),
  );
  assert.equal(
    (
      await s.db.query(
        "select count(*)::int n from information_schema.role_table_grants where table_schema='clinical_private' and table_name in ('consents','consent_models') and grantee in ('anon','authenticated')",
      )
    ).rows[0].n,
    0,
  );
  await s.asUser(B);
  await denied("22023", () => call("clinical_consent_get", [patient.id, id]));
  await denied("22023", () => call("clinical_consent_list", [patient.id]));
  await denied("42501", () =>
    call("clinical_consent_sign", [
      patient.id,
      id,
      fixture.model,
      fixture.payload,
    ]),
  );
  await s.asUser();
  await denied("42501", () =>
    s.db.query("select * from clinical_private.consents"),
  );
});
test("missing ink, wrong patient name, malformed original, extra fields and archived patients are refused", async () => {
  for (const fields of [
    { ...fixture.fields, patient_name: "Otra persona" },
    { ...fixture.fields, acknowledged: false },
    { ...fixture.fields, patient_signature: "" },
    {
      ...fixture.fields,
      clinician_signature: fixture.fields.patient_signature.replace(
        "data:image/png",
        "data:image/svg+xml",
      ),
    },
    { ...fixture.fields, representative_name: "Tutor sin identificación" },
    { ...fixture.fields, extra: "No admitido" },
  ]) {
    await denied("22023", () =>
      call("clinical_consent_sign", [
        patient.id,
        crypto.randomUUID(),
        fixture.model,
        JSON.stringify(fields),
      ]),
    );
  }
  const bad = { ...JSON.parse(fixture.model), pdf_sha256: "0".repeat(64) };
  await denied("22023", () =>
    call("clinical_consent_sign", [
      patient.id,
      crypto.randomUUID(),
      JSON.stringify(bad),
      fixture.payload,
    ]),
  );
  const p = await call("clinical_patient_create_test", [
    "Archivado consentimiento",
    crypto.randomUUID(),
  ]);
  await call("clinical_patient_archive_test", [p.id, p.revision]);
  const stored = await call("clinical_patient_get", [p.id]);
  const f = await consentFixture(stored.payload.name);
  await denied("22023", () =>
    call("clinical_consent_sign", [
      p.id,
      crypto.randomUUID(),
      f.model,
      f.payload,
    ]),
  );
});
test("revocation preserves the original and can be retried without modifying its evidence", async () => {
  const payload = JSON.stringify({
    requested_by: "Paciente ficticio",
    reason: "Solicitud de prueba",
  });
  const revoked = await call("clinical_consent_revoke", [
    patient.id,
    saved.id,
    payload,
  ]);
  assert.equal(revoked.revision, 2);
  assert.equal(revoked.payload_json, saved.payload_json);
  assert.equal(revoked.content_sha256, saved.content_sha256);
  assert.deepEqual(
    await call("clinical_consent_revoke", [patient.id, saved.id, payload]),
    revoked,
  );
  await denied("40001", () =>
    call("clinical_consent_revoke", [
      patient.id,
      saved.id,
      JSON.stringify({ requested_by: "Otro", reason: "Diferente" }),
    ]),
  );
  const r = await call("clinical_consent_get", [patient.id, saved.id]);
  await verifyConsent(r.consent, r.model);
});
test("v7 encrypted backup recovers originals, both signatures, revocation and audit; tampering is refused", async () => {
  const snapshot = await s.rpc("clinical_backup_export_test");
  validateSnapshot(snapshot);
  assert.equal(snapshot.version, 7);
  assert.equal(snapshot.consents.length, 1);
  assert.equal(snapshot.consent_models.length, 1);
  const originalHash = await snapshotDigest(snapshot);
  const restored = await restoreEncryptedToSandbox(
    await encryptBackup(snapshot, "frase ficticia para prueba de copia"),
    "frase ficticia para prueba de copia",
  );
  assert.equal(restored.sourceHash, originalHash);
  assert.equal(restored.restoredHash, originalHash);
  await restored.db?.close();
  const tampered = structuredClone(snapshot);
  tampered.consents[0].payload_json = tampered.consents[0].payload_json.replace(
    "Información",
    "Información cambiada",
  );
  await assert.rejects(() => snapshotDigest(tampered));
  const wrong = structuredClone(snapshot);
  wrong.consents[0].patient_id = crypto.randomUUID();
  assert.throws(() => validateSnapshot(wrong));
  const dest = await testSource();
  try {
    await dest.db.exec("delete from clinical_private.authorized_clinicians");
    await dest.db.exec(destinationGuard("synthetic-consent-recovery"));
    const recovery = await recoveryDataSql(
      snapshot,
      "synthetic-consent-recovery",
    );
    await dest.db.exec(recovery.sql);
    const readback = (await dest.db.query(snapshotQuery(snapshot))).rows[0]
      .snapshot;
    assert.equal(await snapshotDigest(readback), originalHash);
  } finally {
    await dest.db.close();
  }
});
test("test consent evidence cannot silently enter clinical mode; unreviewed models are refused in clinical mode", async () => {
  await s.db.exec("reset role");
  await denied("23514", () =>
    s.db.query(
      "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic only' where user_id=$1",
      [A],
    ),
  );
  await s.db.query(
    "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic only' where user_id=$1",
    [B],
  );
  await s.asUser(B);
  const identity = JSON.stringify({
    given_name: "Persona",
    family_name: "Ficticia",
    birth_date: "",
    phone: "",
    email: "",
  });
  const p = await call("clinical_patient_register", [
    identity,
    crypto.randomUUID(),
  ]);
  const stored = await call("clinical_patient_get", [p.id]);
  const f = await consentFixture(stored.payload.name);
  await denied("22023", () =>
    call("clinical_consent_sign", [
      p.id,
      crypto.randomUUID(),
      f.model,
      f.payload,
    ]),
  );
  // Simulate an independently reviewed model in a local database, never on the hosted account.
  const reviewed = JSON.stringify({
    ...JSON.parse(f.model),
    source: "owner-pdf",
    review_status: "reviewed",
  });
  await call("clinical_consent_sign", [
    p.id,
    crypto.randomUUID(),
    reviewed,
    f.payload,
  ]);
  const clinicalSnapshot = await s.rpc("clinical_backup_export_test");
  validateSnapshot(clinicalSnapshot);
  await snapshotDigest(clinicalSnapshot);
  assert.equal(clinicalSnapshot.version, 7);
  assert.equal(clinicalSnapshot.data_mode, "clinical");
  await assert.rejects(() =>
    recoveryDataSql(clinicalSnapshot, "synthetic-clinical-consents"),
  );
  const dest = await testSource();
  try {
    await dest.db.exec("delete from clinical_private.authorized_clinicians");
    await dest.db.exec(destinationGuard("synthetic-clinical-consents"));
    await dest.db.exec(
      (
        await recoveryDataSql(clinicalSnapshot, "synthetic-clinical-consents", {
          allowClinical: true,
        })
      ).sql,
    );
    assert.equal(
      (
        await dest.db.query(
          "select data_mode from clinical_private.authorized_clinicians",
        )
      ).rows[0].data_mode,
      "suspended",
    );
    assert.equal(
      await snapshotDigest(
        (await dest.db.query(snapshotQuery(clinicalSnapshot))).rows[0].snapshot,
      ),
      await snapshotDigest(clinicalSnapshot),
    );
  } finally {
    await dest.db.close();
  }
  await s.asUser();
});

test("an audit failure rolls back the signed document and its model atomically", async () => {
  await s.db.exec("reset role");
  await s.db.exec(
    "alter table clinical_private.audit_events add constraint reject_consent_audit check(action<>'consent.sign') not valid",
  );
  await s.asUser();
  const id = crypto.randomUUID();
  await denied("23514", () =>
    call("clinical_consent_sign", [
      patient.id,
      id,
      fixture.model,
      fixture.payload,
    ]),
  );
  await s.db.exec("reset role");
  assert.equal(
    (
      await s.db.query(
        "select count(*)::int n from clinical_private.consents where id=$1",
        [id],
      )
    ).rows[0].n,
    0,
  );
  await s.db.exec(
    "alter table clinical_private.audit_events drop constraint reject_consent_audit",
  );
  await s.asUser();
});

test("integrated v2 requires the patient document number and preserves it with mixed-version encrypted recovery", async () => {
  await s.asUser();
  const f = await consentFixture(patient.payload.name, { inline: true });
  for (const fields of [
    { ...f.fields, patient_document: "" },
    { ...f.fields, patient_document: "a".repeat(41) },
    { ...f.fields, patient_document: "FICT\n0001" },
    { ...f.fields, render_version: 1 },
  ])
    await denied("22023", () =>
      call("clinical_consent_sign", [
        patient.id,
        crypto.randomUUID(),
        f.model,
        JSON.stringify(fields),
      ]),
    );
  const badModel = {
    ...JSON.parse(f.model),
    document_text: JSON.stringify({
      body: "Prueba",
      declaration: "Sin campo de diagnóstico",
      revocation: "Retirada",
    }),
  };
  await denied("22023", () =>
    call("clinical_consent_sign", [
      patient.id,
      crypto.randomUUID(),
      JSON.stringify(badModel),
      f.payload,
    ]),
  );
  const id = crypto.randomUUID(),
    savedV2 = await call("clinical_consent_sign", [
      patient.id,
      id,
      f.model,
      f.payload,
    ]);
  assert.equal(readConsent(savedV2.payload_json).patient_document, "FICT-0001");
  const retrieved = await call("clinical_consent_get", [patient.id, id]);
  await verifyConsent(retrieved.consent, retrieved.model);
  assert.deepEqual(
    await call("clinical_consent_sign", [patient.id, id, f.model, f.payload]),
    savedV2,
  );
  const snapshot = validateSnapshot(await s.rpc("clinical_backup_export_test"));
  assert.ok(
    snapshot.consents.some(
      (c) => JSON.parse(c.payload_json).render_version === 1,
    ),
  );
  assert.ok(
    snapshot.consents.some(
      (c) => JSON.parse(c.payload_json).render_version === 2,
    ),
  );
  const phrase = "frase ficticia de documento integrado";
  const restored = await restoreEncryptedToSandbox(
    await encryptBackup(snapshot, phrase),
    phrase,
  );
  try {
    assert.equal(restored.restoredHash, await snapshotDigest(snapshot));
  } finally {
    await restored.db.close();
  }
  const target = await testSource();
  try {
    await target.db.exec("delete from clinical_private.authorized_clinicians");
    await target.db.exec(destinationGuard("integrated-consent-target"));
    await target.db.exec(
      (await recoveryDataSql(snapshot, "integrated-consent-target")).sql,
    );
    assert.equal(
      await snapshotDigest(
        (await target.db.query(snapshotQuery(snapshot))).rows[0].snapshot,
      ),
      await snapshotDigest(snapshot),
    );
  } finally {
    await target.db.close();
  }
});
