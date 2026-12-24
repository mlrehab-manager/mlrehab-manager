import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import { readBillingProfile, readInvoice } from "../records/billing.mjs";
import { invoicePdf } from "../records/invoice-pdf.mjs";
import { invoicePaymentLabel } from "../records/invoice-pdf-table.mjs";
import { INVOICE_FONT_FILES } from "../records/invoice-fonts.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  recoveryDataSql,
  destinationGuard,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";

let source, patient, settings, oldInvoice, newInvoice, font, tableFonts;
const appointments = [];
const profile = {
  name: "Profesional Sintético",
  nif: "12345678Z",
  address: "Calle de Ejemplo 1, 46740 Localidad de Prueba",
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
const chosen = (rows) =>
  JSON.stringify(
    rows.map((a) => ({ appointment_id: a.id, payment_revision: null })),
  );
const issue = (rows) =>
  q("clinical_invoice_issue", [
    crypto.randomUUID(),
    patient.id,
    "2026-11",
    chosen(rows),
    patient.revision,
    settings.revision,
  ]);
before(async () => {
  source = await testSource({ migrationLimit: 25 });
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
      address: "Domicilio sintético 2, 46740 Localidad de Prueba",
    }),
    crypto.randomUUID(),
  ]);
  for (const date of [
    "2026-11-18T10:00",
    "2026-11-19T10:00",
    "2026-11-20T10:00",
  ]) {
    const appointment = await q("clinical_appointment_save_typed", [
      null,
      null,
      patient.id,
      date,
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
    JSON.stringify(profile),
  ]);
  oldInvoice = await issue([appointments[0]]);
  await source.db.exec("reset role");
  await source.db.exec(
    await readFile(
      new URL(
        "../migrations/20261224144403_invoice_reference_layout.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await source.asUser();
  font = await readFile(
    new URL("../access/consent-assets/NotoSans-Regular.ttf", import.meta.url),
  );
  tableFonts = Object.fromEntries(
    await Promise.all(
      Object.entries(INVOICE_FONT_FILES).map(async ([name, file]) => [
        name,
        await readFile(
          new URL("../access/invoice-assets/" + file, import.meta.url),
        ),
      ]),
    ),
  );
});
after(async () => source?.db.close());

test("the layout migration preserves previous invoices and configures only the updated document client", async () => {
  const before = await q("clinical_billing_settings_get");
  assert.equal(before.settings.payload_json, settings.payload_json);
  assert.equal(
    (await q("clinical_invoice_get", [oldInvoice.id])).payload_json,
    oldInvoice.payload_json,
  );
  const updated = await q("clinical_billing_document_get");
  settings = updated.settings;
  assert.equal(updated.next_number, "P0-36");
  assert.equal(JSON.parse(settings.payload_json).invoice_layout, "table-v1");
  assert.equal(
    (await q("clinical_billing_document_get")).settings.revision,
    settings.revision,
  );
  assert.equal(
    (await q("clinical_invoice_get", [oldInvoice.id])).content_sha256,
    oldInvoice.content_sha256,
  );
  await source.asUser(B);
  const empty = await q("clinical_billing_document_get");
  assert.equal(empty.settings, null);
  assert.equal(empty.defaults.invoice_layout, "table-v1");
  await source.asUser();
});

test("the document preference retains live owner MFA checks and cannot be removed by an old fiscal editor", async () => {
  await source.asUser(A, "aal1");
  await denied("42501", () => q("clinical_billing_document_get"));
  await source.asUser(A, "aal2", "", "anon");
  await denied("42501", () => q("clinical_billing_document_get"));
  await source.asUser(B, "aal2", SA);
  await denied("42501", () => q("clinical_billing_document_get"));
  await source.asUser();
  settings = await q("clinical_billing_settings_save", [
    settings.revision,
    JSON.stringify({ ...profile, series: "P0" }),
  ]);
  assert.equal(JSON.parse(settings.payload_json).invoice_layout, "table-v1");
  await denied("22023", () =>
    q("clinical_billing_settings_save", [
      settings.revision,
      JSON.stringify({
        ...JSON.parse(settings.payload_json),
        invoice_layout: "unknown",
      }),
    ]),
  );
});

test("new previews and invoices freeze the reference layout, dates, prices and home-service concepts", async () => {
  const preview = readInvoice(
    await q("clinical_invoice_preview", [
      patient.id,
      "2026-11",
      chosen(appointments.slice(1)),
      patient.revision,
      settings.revision,
    ]),
    { preview: true },
  );
  assert.equal(preview.number, null);
  assert.equal(preview.lines.length, 2);
  assert.equal(
    preview.lines[0].description,
    "Sesión de fisioterapia a domicilio",
  );
  assert.equal(preview.total_cents, 7000);
  const draft = await PDFDocument.load(
    await invoicePdf(preview, font, { preview: true, tableFonts }),
  );
  assert.equal(draft.getTitle(), "Borrador de factura");
  assert.equal(draft.getPageCount(), 1);
  newInvoice = await issue(appointments.slice(1));
  const value = readInvoice(JSON.parse(newInvoice.payload_json));
  assert.equal(value.number, "P0-36");
  const pdf = await PDFDocument.load(
    await invoicePdf(value, font, { tableFonts }),
  );
  assert.equal(pdf.getTitle(), "Factura P0-36");
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(
    (
      await PDFDocument.load(
        await invoicePdf(JSON.parse(oldInvoice.payload_json), font),
      )
    ).getPageCount(),
    1,
  );
  assert.equal((await q("clinical_billing_document_get")).next_number, "P0-37");
  assert.equal(
    invoicePaymentLabel([{ method: "cash" }, { method: "bizum" }]),
    "Efectivo y Bizum",
  );
  assert.equal(invoicePaymentLabel([{ method: null }]), "Pendiente de indicar");
});

test("long fields and many sessions paginate without dropping records; missing fonts or unknown layouts fail before rendering", async () => {
  const value = JSON.parse(newInvoice.payload_json);
  const long = structuredClone(value);
  long.issuer.name = "W".repeat(180);
  long.recipient.name = "W".repeat(180);
  long.issuer.address = "W".repeat(500);
  long.recipient.address = "W".repeat(500);
  long.lines = Array.from({ length: 100 }, (_, i) => ({
    ...value.lines[0],
    appointment_id:
      "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
  }));
  long.total_cents = 350000;
  const pdf = await PDFDocument.load(
    await invoicePdf(long, font, { tableFonts }),
  );
  assert(pdf.getPageCount() > 1 && pdf.getPageCount() < 20);
  for (const page of pdf.getPages())
    assert.deepEqual(page.getSize(), { width: 595.28, height: 841.89 });
  await assert.rejects(() => invoicePdf(value, font), /fuentes/u);
  assert.throws(() =>
    readBillingProfile({ ...value.issuer, invoice_layout: "table-v2" }),
  );
  assert.throws(() =>
    readInvoice({
      ...value,
      lines: value.lines.map((line) => ({
        ...line,
        description: "Fisioterapia asistencial",
      })),
    }),
  );
});

test("backup and isolated restoration retain both document layouts and the same next invoice number", async () => {
  const snapshot = validateSnapshot(await q("clinical_backup_export_test"));
  const digest = await snapshotDigest(snapshot);
  const phrase = "Frase sintética para recuperar el formato de factura";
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
    await target.db.exec(destinationGuard("invoice-layout-isolated-target"));
    await target.db.exec(
      (
        await recoveryDataSql(snapshot, "invoice-layout-isolated-target", {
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
          "select payload->>'invoice_layout' as layout from clinical_private.billing_settings where clinician_id=$1",
          [A],
        )
      ).rows[0].layout,
      "table-v1",
    );
    assert.equal(
      (
        await target.db.query(
          "select clinical_private.invoice_next_sequence($1,'P0',2027,36,true) as n",
          [A],
        )
      ).rows[0].n,
      37,
    );
  } finally {
    await target.db.close();
  }
});
