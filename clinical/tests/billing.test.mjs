import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { testSource, A, B, SA } from "../backups/test-source.mjs";
import { amountToCents, readInvoice, money } from "../records/billing.mjs";
import { invoicePdf } from "../records/invoice-pdf.mjs";
import { validateSnapshot, snapshotDigest } from "../backups/snapshot.mjs";
import { encryptBackup } from "../backups/crypto.mjs";
import { restoreEncryptedToSandbox } from "../backups/restore-sandbox.mjs";
import {
  recoveryDataSql,
  destinationGuard,
  snapshotQuery,
} from "../recovery/restore-sql.mjs";
let s, patient, secondPatient, first, second, payment, invoice, credit;
const profile = {
  name: "Profesional Sintético",
  nif: "12345678Z",
  address: "Calle de Ejemplo 1",
  email: "synthetic@example.invalid",
  registration: "0000",
  series: "MLR",
};
const q = (name, args = []) =>
  s.db
    .query(
      `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) as result`,
      args,
    )
    .then((r) => r.rows[0].result);
const denied = (code, fn) => assert.rejects(fn, (error) => error.code === code);
const selection = () => [
  { appointment_id: first.id, payment_revision: payment.revision },
  { appointment_id: second.id, payment_revision: null },
];
const preview = (entries = selection(), id = patient.id) =>
  q("clinical_invoice_preview", [
    id,
    "2026-11",
    JSON.stringify(entries),
    patient.revision,
    1,
  ]);
const issue = (request = crypto.randomUUID(), entries = selection()) =>
  q("clinical_invoice_issue", [
    request,
    patient.id,
    "2026-11",
    JSON.stringify(entries),
    patient.revision,
    1,
  ]);
async function book(day, p = patient) {
  const row = await q("clinical_appointment_save_typed", [
    null,
    null,
    p.id,
    day,
    60,
    "scheduled",
    "follow_up",
  ]);
  await q("clinical_session_save_test", [
    null,
    null,
    row.id,
    "Evolución sintética privada",
    "",
    "",
  ]);
  return row;
}
before(async () => {
  s = await testSource();
  await s.db.query(
    "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic' where user_id=$1",
    [A],
  );
  await s.asUser();
  patient = await q("clinical_patient_register", [
    JSON.stringify({
      given_name: "Persona",
      family_name: "Sintética",
      dni: "12345678Z",
      address: "Domicilio sintético 2",
    }),
    crypto.randomUUID(),
  ]);
  secondPatient = await q("clinical_patient_register", [
    JSON.stringify({
      given_name: "Otra",
      family_name: "Persona",
      dni: "87654321X",
      address: "Domicilio sintético 3",
    }),
    crypto.randomUUID(),
  ]);
  first = await book("2026-11-18T20:00");
  second = await book("2026-11-20T09:00");
  await q("clinical_billing_settings_save", [null, JSON.stringify(profile)]);
});
after(async () => s?.db.close());
test("fees use exact euro cents and only cash or Bizum can mark a payment received", async () => {
  assert.equal(amountToCents("35"), 3500);
  assert.equal(amountToCents("41,50"), 4150);
  assert.equal(money(3500), "35,00 €");
  for (const value of ["0", "-35", "35.001", "1e3", "1.000,00", "NaN"])
    assert.throws(() => amountToCents(value));
  const empty = await q("clinical_payment_get", [first.id]);
  assert.equal(empty.payment, null);
  assert.equal(empty.invoiced, false);
  for (const args of [
    ["card", 3500, true],
    [null, 3500, true],
    ["cash", 0, false],
    ["bizum", -1, false],
  ])
    await denied("22023", () =>
      q("clinical_payment_save", [first.id, null, ...args]),
    );
  payment = await q("clinical_payment_save", [
    first.id,
    null,
    "cash",
    3500,
    true,
  ]);
  assert.equal(payment.revision, 1);
  payment = await q("clinical_payment_save", [
    first.id,
    1,
    "bizum",
    4150,
    true,
  ]);
  assert.equal(payment.revision, 2);
  await denied("40001", () =>
    q("clinical_payment_save", [first.id, 1, "cash", 3500, false]),
  );
  assert.equal(
    (await q("clinical_payment_get", [first.id])).payment.amount_cents,
    4150,
  );
  const session = await q("clinical_session_get_test", [first.id]);
  assert.equal(session.evolution, "Evolución sintética privada");
  assert.equal(session.revision, 1);
});
test("financial RPCs enforce current AAL2, ownership and invoker boundaries without exposing tables", async () => {
  for (const args of [
    ["", "aal2", SA, "anon"],
    [A, "aal1", SA],
    [A, "aal2", B],
  ]) {
    await s.asUser(...args);
    await denied("42501", () => q("clinical_payment_get", [first.id]));
    await denied("42501", () => q("clinical_billing_month", ["2026-11"]));
  }
  await s.asUser(B);
  await denied("42501", () => q("clinical_payment_get", [first.id]));
  assert.deepEqual(
    (await q("clinical_billing_month", ["2026-11"])).sessions,
    [],
  );
  await s.asUser();
  await denied("42501", () =>
    s.db.query("select * from clinical_private.invoices"),
  );
  await s.db.exec("reset role");
  const wrappers = await s.db.query(
    "select proname,prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (proname like 'clinical_invoice_%' or proname like 'clinical_payment_%' or proname like 'clinical_billing_%')",
  );
  assert(wrappers.rows.every((r) => !r.prosecdef));
  await s.asUser();
});
test("monthly selection is per patient, excludes cancelled or unfinished appointments and detects changed fees", async () => {
  await q("clinical_appointment_save_typed", [
    null,
    null,
    patient.id,
    "2026-11-19T10:00",
    60,
    "scheduled",
    "follow_up",
  ]);
  const other = await book("2026-11-19T11:00", secondPatient);
  const month = await q("clinical_billing_month", ["2026-11"]);
  assert.equal(month.sessions.length, 3);
  assert.equal(month.sessions[0].service_on, "2026-11-18");
  const value = readInvoice(await preview(), { preview: true });
  assert.equal(value.lines.length, 2);
  assert.equal(value.total_cents, 7650);
  assert.equal(value.recipient.name, "Persona Sintética");
  assert(!JSON.stringify(value).includes("Evolución"));
  await denied("22023", () => preview([selection()[0], selection()[0]]));
  await denied("42501", () =>
    preview([{ appointment_id: other.id, payment_revision: null }]),
  );
  await denied("40001", () =>
    preview([{ appointment_id: first.id, payment_revision: 1 }]),
  );
  await denied("22023", () => q("clinical_billing_month", ["2026-13"]));
  const future = await book("2099-11-18T10:00");
  await denied("22023", () =>
    q("clinical_invoice_preview", [
      patient.id,
      "2099-11",
      JSON.stringify([{ appointment_id: future.id, payment_revision: null }]),
      patient.revision,
      1,
    ]),
  );
  const font = await readFile(
    new URL("../access/consent-assets/NotoSans-Regular.ttf", import.meta.url),
  );
  const bytes = await invoicePdf(value, font, { preview: true, test: true });
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
});
test("issuance is numbered, immutable, idempotent and cannot bill the same session twice", async () => {
  const request = crypto.randomUUID();
  invoice = await issue(request);
  assert.equal(invoice.sequence, 1);
  assert.equal(
    JSON.parse(invoice.payload_json).number,
    "MLR-" + invoice.year + "-000001",
  );
  assert.equal((await issue(request)).id, invoice.id);
  await denied("22023", () => issue(request, [selection()[0]]));
  await denied("23505", () => issue());
  await denied("55000", () =>
    q("clinical_payment_save", [
      first.id,
      payment.revision,
      "cash",
      3500,
      true,
    ]),
  );
  payment = await q("clinical_payment_save", [
    first.id,
    payment.revision,
    "cash",
    4150,
    false,
  ]);
  assert.equal(payment.method, "cash");
  assert.equal(
    JSON.parse((await q("clinical_invoice_get", [invoice.id])).payload_json)
      .lines[0].method,
    "bizum",
  );
  await s.db.exec("reset role");
  await denied("55000", () =>
    s.db.query(
      "update clinical_private.invoices set payload_json='{}' where id=$1",
      [invoice.id],
    ),
  );
  await s.asUser();
  await s.asUser(B);
  await denied("42501", () => q("clinical_invoice_get", [invoice.id]));
  await s.asUser();
  const row = await q("clinical_patient_save_fields_test", [
    patient.id,
    patient.revision,
    JSON.stringify({ address: "Nuevo domicilio sintético 9" }),
  ]);
  patient = row;
  assert.equal(
    JSON.parse((await q("clinical_invoice_get", [invoice.id])).payload_json)
      .recipient.address,
    "Domicilio sintético 2",
  );
});
test("total credit notes retain originals, retry safely and release sessions for a new corrected invoice", async () => {
  const request = crypto.randomUUID();
  credit = await q("clinical_invoice_credit", [
    invoice.id,
    request,
    "Corrección sintética de importe",
  ]);
  assert.equal(JSON.parse(credit.payload_json).total_cents, -7650);
  assert.equal(credit.rectifies_id, invoice.id);
  assert.equal(
    (
      await q("clinical_invoice_credit", [
        invoice.id,
        request,
        "Corrección sintética de importe",
      ])
    ).id,
    credit.id,
  );
  await denied("23505", () =>
    q("clinical_invoice_credit", [
      invoice.id,
      crypto.randomUUID(),
      "Otra corrección",
    ]),
  );
  payment = await q("clinical_payment_save", [
    first.id,
    payment.revision,
    "cash",
    3500,
    true,
  ]);
  const corrected = await issue();
  assert.equal(corrected.sequence, 2);
  assert.equal(JSON.parse(corrected.payload_json).total_cents, 7000);
  const list = await q("clinical_invoice_list", ["2026-11"]);
  assert.equal(list.length, 3);
});
test("financial records and immutable invoice evidence survive encrypted and isolated service recovery", async () => {
  const snapshot = validateSnapshot(await s.rpc("clinical_backup_export_test"));
  assert.equal(snapshot.version, 8);
  assert.equal(snapshot.invoices.length, 3);
  assert.equal(snapshot.appointment_payments.length, 1);
  const hash = await snapshotDigest(snapshot);
  const encrypted = await encryptBackup(
    snapshot,
    "Frase sintética de recuperación financiera",
  );
  const restored = await restoreEncryptedToSandbox(
    encrypted,
    "Frase sintética de recuperación financiera",
  );
  try {
    assert.equal(restored.sourceHash, hash);
    assert.equal(restored.restoredHash, hash);
    assert.equal(
      (await restored.db.query("select count(*)::int n from invoices")).rows[0]
        .n,
      3,
    );
  } finally {
    await restored.db.close();
  }
  const target = await testSource();
  try {
    await target.db.exec("delete from clinical_private.authorized_clinicians");
    await target.db.exec(destinationGuard("billing-isolated-target"));
    await target.db.exec(
      (
        await recoveryDataSql(snapshot, "billing-isolated-target", {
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
  const details = {
    version: 8,
    export_event_id: snapshot.audit_events
      .filter((e) => e.action === "backup.export")
      .at(-1).id,
    encrypted_sha256: "a".repeat(64),
    location: "this_device",
    independent_copy: false,
    phrase_separate: true,
    verified_elsewhere: false,
  };
  const receipt = await q("clinical_backup_check_record", [
    JSON.stringify(details),
    crypto.randomUUID(),
  ]);
  assert.equal(receipt.details.version, 8);
  const missing = structuredClone(snapshot);
  missing.payment_versions.pop();
  assert.throws(() => validateSnapshot(missing));
  const tampered = structuredClone(snapshot);
  tampered.invoices[0].content_sha256 = "0".repeat(64);
  await assert.rejects(() => snapshotDigest(tampered));
});
