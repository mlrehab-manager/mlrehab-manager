import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import {
  readBillingProfile,
  readInvoice,
  invoiceNumber,
} from "../records/billing.mjs";
import { invoicePdf } from "../records/invoice-pdf.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  recoveryDataSql,
  destinationGuard,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";

let source, patient, settings, legacy, invoice, credit;
const appointments = [];
const oldProfile = {
  name: "Profesional Sintético",
  nif: "12345678Z",
  address: "Calle de Ejemplo 1",
  email: "synthetic@example.invalid",
  registration: "0000",
  series: "MLR",
};
const q = (name, args = []) =>
  source.db
    .query(
      `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as result`,
      args,
    )
    .then((r) => r.rows[0].result);
const denied = (code, run) =>
  assert.rejects(run, (error) => error.code === code);
const selection = (rows) =>
  rows.map((row) => ({ appointment_id: row.id, payment_revision: null }));
const bill = (rows, request = crypto.randomUUID()) =>
  q("clinical_invoice_issue", [
    request,
    patient.id,
    "2026-11",
    JSON.stringify(selection(rows)),
    patient.revision,
    settings.revision,
  ]);
const preview = (rows) =>
  q("clinical_invoice_preview", [
    patient.id,
    "2026-11",
    JSON.stringify(selection(rows)),
    patient.revision,
    settings.revision,
  ]);
before(async () => {
  source = await testSource();
  await source.db.query(
    "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic' where user_id=$1",
    [A],
  );
  await source.asUser();
  patient = await q("clinical_patient_register", [
    JSON.stringify({
      given_name: "Persona",
      family_name: "Sintética",
      dni: "12345678Z",
      address: "Domicilio sintético 2",
    }),
    crypto.randomUUID(),
  ]);
  for (const day of [2, 3, 4, 5, 6, 9]) {
    const appointment = await q("clinical_appointment_save_typed", [
      null,
      null,
      patient.id,
      `2026-11-${String(day).padStart(2, "0")}T09:00`,
      60,
      "scheduled",
      "follow_up",
    ]);
    await q("clinical_session_save_test", [
      null,
      null,
      appointment.id,
      "Evolución sintética privada",
      "",
      "",
    ]);
    appointments.push(appointment);
  }
  settings = await q("clinical_billing_settings_save", [
    null,
    JSON.stringify(oldProfile),
  ]);
  legacy = await bill([appointments[0]]);
});
after(async () => source?.db.close());

test("the migration preserves old invoices and only the updated client configures P0-36 once", async () => {
  assert.match(JSON.parse(legacy.payload_json).number, /^MLR-\d{4}-000001$/u);
  const previous = await q("clinical_billing_settings_get");
  assert.equal(JSON.parse(previous.settings.payload_json).series, "MLR");
  assert.equal(previous.settings.revision, 1);
  const configured = await q("clinical_billing_continuation_get");
  settings = configured.settings;
  assert.equal(configured.next_number, "P0-36");
  assert.equal(settings.revision, 2);
  assert.deepEqual(JSON.parse(settings.payload_json), {
    ...oldProfile,
    series: "P0",
    numbering: { format: "continuous", first: 36 },
  });
  assert.equal(
    (await q("clinical_billing_continuation_get")).settings.revision,
    2,
  );
  assert.equal(
    (await q("clinical_invoice_get", [legacy.id])).payload_json,
    legacy.payload_json,
  );
  await source.asUser(B);
  const empty = await q("clinical_billing_continuation_get");
  assert.equal(empty.settings, null);
  assert.equal(empty.defaults.series, "P0");
  assert.equal(empty.next_number, "P0-36");
  await source.asUser();
});

test("anonymous, AAL1, wrong-session and foreign-account requests cannot configure or consume another sequence", async () => {
  await source.asUser(A, "aal1");
  await denied("42501", () => q("clinical_billing_continuation_get"));
  await source.asUser(A, "aal2", "", "anon");
  await denied("42501", () => q("clinical_billing_continuation_get"));
  await source.asUser(B, "aal2", SA);
  await denied("42501", () => q("clinical_billing_continuation_get"));
  await source.asUser(B);
  await denied("42501", () => bill([appointments[1]]));
  await source.asUser();
  await denied("42501", () =>
    source.db.query(
      "select clinical_private.invoice_next_sequence($1,'P0',2027,36,true)",
      [A],
    ),
  );
  assert.equal(
    (await q("clinical_billing_continuation_get")).next_number,
    "P0-36",
  );
});

test("previews do not consume numbers; one invoice groups chosen sessions and retries keep P0-36", async () => {
  const a = readInvoice(await preview(appointments.slice(1, 3)), {
    preview: true,
  });
  assert.equal(a.number, null);
  assert.equal(a.lines.length, 2);
  assert.equal(a.total_cents, 7000);
  await preview(appointments.slice(1, 3));
  assert.equal(
    (await q("clinical_billing_continuation_get")).next_number,
    "P0-36",
  );
  const request = crypto.randomUUID();
  invoice = await bill(appointments.slice(1, 3), request);
  assert.equal(readInvoice(JSON.parse(invoice.payload_json)).number, "P0-36");
  assert.equal((await bill(appointments.slice(1, 3), request)).id, invoice.id);
  await denied("22023", () => bill([appointments[1]], request));
  await denied("23505", () => bill(appointments.slice(1, 3)));
  assert.equal(
    (await q("clinical_billing_continuation_get")).next_number,
    "P0-37",
  );
  const font = await readFile(
    new URL("../access/consent-assets/NotoSans-Regular.ttf", import.meta.url),
  );
  const pdf = await PDFDocument.load(
    await invoicePdf(JSON.parse(invoice.payload_json), font),
  );
  assert.equal(pdf.getTitle(), "Factura P0-36");
});

test("separate invoices advance through P0-37 and P0-38 without restarting at a new year", async () => {
  const rows = await Promise.all([
    bill([appointments[3]]),
    bill([appointments[4]]),
  ]);
  assert.deepEqual(
    rows.map((row) => JSON.parse(row.payload_json).number).sort(),
    ["P0-37", "P0-38"],
  );
  await source.db.exec("reset role");
  const next = await source.db.query(
    "select clinical_private.invoice_next_sequence($1,'P0',2027,36,true) as n",
    [A],
  );
  assert.equal(next.rows[0].n, 39);
  assert.equal(invoiceNumber("P0", 2027, next.rows[0].n, true), "P0-39");
  await source.asUser();
});

test("an audit failure rolls back issuance and leaves the next number available", async () => {
  await source.db.exec("reset role");
  await source.db.exec(
    "alter table clinical_private.audit_events add constraint reject_continuation_audit check(false) not valid",
  );
  await source.asUser();
  const request = crypto.randomUUID();
  await denied("23514", () => bill([appointments[5]], request));
  await source.db.exec("reset role");
  await source.db.exec(
    "alter table clinical_private.audit_events drop constraint reject_continuation_audit",
  );
  await source.asUser();
  assert.equal(
    (await q("clinical_billing_continuation_get")).next_number,
    "P0-39",
  );
  assert.equal(
    JSON.parse((await bill([appointments[5]], request)).payload_json).number,
    "P0-39",
  );
});

test("fiscal edits and credit notes preserve the continuation and the original invoice evidence", async () => {
  const saved = await q("clinical_billing_settings_save", [
    settings.revision,
    JSON.stringify({ ...oldProfile, series: "P0" }),
  ]);
  settings = saved;
  assert.deepEqual(JSON.parse(saved.payload_json).numbering, {
    format: "continuous",
    first: 36,
  });
  await denied("22023", () =>
    q("clinical_billing_settings_save", [
      settings.revision,
      JSON.stringify({
        ...oldProfile,
        series: "P0",
        numbering: { format: "continuous", first: 1 },
      }),
    ]),
  );
  credit = await q("clinical_invoice_credit", [
    invoice.id,
    crypto.randomUUID(),
    "Corrección sintética",
  ]);
  const value = readInvoice(JSON.parse(credit.payload_json));
  assert.equal(value.number, "P0-R-1");
  assert.equal(value.rectifies.number, "P0-36");
  assert.equal(
    (await q("clinical_invoice_get", [invoice.id])).payload_json,
    invoice.payload_json,
  );
  assert.equal(
    (await q("clinical_billing_continuation_get")).next_number,
    "P0-40",
  );
  for (const number of ["P0-0", "P0-036", "P0-35", "P1-36", "P0-2026-000036"])
    assert.throws(() =>
      readInvoice({ ...JSON.parse(invoice.payload_json), number }),
    );
  for (const numbering of [
    { format: "continuous", first: 0 },
    { format: "annual", first: 36 },
    { format: "continuous", first: 36, extra: true },
  ])
    assert.throws(() => readBillingProfile({ ...oldProfile, numbering }));
});

test("mixed legacy and continued invoices recover with their frozen numbers and the next P0-40", async () => {
  const snapshot = validateSnapshot(await q("clinical_backup_export_test"));
  const digest = await snapshotDigest(snapshot);
  const phrase = "Frase sintética para recuperar la numeración";
  const restored = await restoreEncryptedToSandbox(
    await encryptBackup(snapshot, phrase),
    phrase,
  );
  try {
    assert.equal(restored.sourceHash, digest);
    assert.equal(restored.restoredHash, digest);
  } finally {
    await restored.db.close();
  }
  const target = await testSource();
  try {
    await target.db.exec("delete from clinical_private.authorized_clinicians");
    await target.db.exec(destinationGuard("continuation-isolated-target"));
    await target.db.exec(
      (
        await recoveryDataSql(snapshot, "continuation-isolated-target", {
          allowClinical: true,
        })
      ).sql,
    );
    assert.equal(
      await snapshotDigest(
        (await target.db.query(snapshotQuery(snapshot))).rows[0].snapshot,
      ),
      digest,
    );
    assert.equal(
      (
        await target.db.query(
          "select clinical_private.invoice_next_sequence($1,'P0',2027,36,true) as n",
          [A],
        )
      ).rows[0].n,
      40,
    );
  } finally {
    await target.db.close();
  }
});
