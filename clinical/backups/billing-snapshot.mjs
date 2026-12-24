import {
  BILLING_COLLECTIONS,
  financialAction,
  exact,
  billingEnsure as ensure,
  readBillingProfile,
  readInvoice,
  invoiceNumber,
  validCents,
  validMethod,
} from "../records/billing.mjs";
import { hash } from "../records/consents.mjs";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const time = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v.slice(0, 23) + "Z";
const stable = (v) =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, stable(v[k])]),
        )
      : v;
const equal = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export function validateBillingSnapshot(s, legacy) {
  ensure(Array.isArray(s.audit_events) && s.audit_events.length <= 10000);
  const names = BILLING_COLLECTIONS.map(([name]) => name),
    core = { ...s };
  ensure(s.version === 8 && names.every((name) => Array.isArray(s[name])));
  for (const name of names) delete core[name];
  core.version = 7;
  core.audit_events = s.audit_events.filter((e) => !financialAction(e.action));
  legacy(core);
  const allowed = new Set([...Object.keys(core), ...names]);
  ensure(
    Object.keys(s).length === allowed.size &&
      Object.keys(s).every((key) => allowed.has(key)),
  );
  const appointments = new Map(s.appointments.map((a) => [a.id, a])),
    payments = new Map(),
    settings = new Map(),
    invoices = new Map();
  for (const [name, , columns] of BILLING_COLLECTIONS) {
    ensure(
      s[name].length <=
        (name === "appointment_payments"
          ? 500
          : name === "billing_settings"
            ? 1
            : 2000),
    );
    for (const row of s[name]) {
      ensure(exact(row, columns));
      for (const key of columns.filter((k) => k.endsWith("_at")))
        ensure(time(row[key]) && row[key] <= s.created_at);
    }
  }
  for (const p of s.appointment_payments) {
    const a = appointments.get(p.appointment_id);
    ensure(
      a &&
        a.patient_id === p.patient_id &&
        p.clinician_id === s.clinician_id &&
        !payments.has(p.appointment_id) &&
        validMethod(p.method) &&
        validCents(p.amount_cents) &&
        typeof p.received === "boolean" &&
        (!p.received || p.method !== null) &&
        Number.isInteger(p.revision) &&
        p.revision >= 1 &&
        p.revision <= 2000,
    );
    payments.set(p.appointment_id, p);
  }
  for (const p of s.billing_settings) {
    ensure(
      p.clinician_id === s.clinician_id &&
        Number.isInteger(p.revision) &&
        p.revision >= 1 &&
        p.revision <= 2000,
    );
    readBillingProfile(JSON.parse(p.payload_json));
    settings.set(p.clinician_id, p);
  }
  const histories = new Map();
  for (const [name, map, key] of [
    ["payment_versions", payments, "appointment_id"],
    ["billing_setting_versions", settings, "clinician_id"],
  ]) {
    const groups = new Map();
    for (const v of s[name]) {
      const current = map.get(v[key]),
        group = groups.get(v[key]) ?? new Map();
      ensure(
        current &&
          Number.isInteger(v.revision) &&
          v.revision >= 1 &&
          v.revision <= current.revision &&
          !group.has(v.revision) &&
          typeof v.payload_json === "string" &&
          v.payload_json.length <= 8192,
      );
      const payload = JSON.parse(v.payload_json);
      if (name === "payment_versions")
        ensure(
          exact(payload, BILLING_COLLECTIONS[0][2]) &&
            payload.appointment_id === v.appointment_id &&
            payload.clinician_id === s.clinician_id &&
            payload.patient_id === current.patient_id &&
            payload.revision === v.revision &&
            validCents(payload.amount_cents) &&
            validMethod(payload.method) &&
            typeof payload.received === "boolean" &&
            (!payload.received || payload.method !== null) &&
            time(payload.created_at) &&
            time(payload.updated_at),
        );
      else readBillingProfile(payload);
      group.set(v.revision, v);
      groups.set(v[key], group);
      histories.set(`${name}:${v[key]}:${v.revision}`, v);
    }
    for (const [id, current] of map) {
      const group = groups.get(id);
      ensure(group?.size === current.revision);
      for (let revision = 1; revision <= current.revision; revision++)
        ensure(group.has(revision));
      const latest = group.get(current.revision);
      ensure(
        name === "payment_versions"
          ? equal(JSON.parse(latest.payload_json), current)
          : latest.payload_json === current.payload_json,
      );
    }
  }
  const numbers = new Set(),
    requests = new Set(),
    credits = new Map(),
    activeLines = new Set();
  for (const row of s.invoices) {
    ensure(
      uuid.test(row.id) &&
        uuid.test(row.request_id) &&
        !invoices.has(row.id) &&
        !requests.has(row.request_id) &&
        row.clinician_id === s.clinician_id &&
        s.patients.some((p) => p.id === row.patient_id) &&
        row.data_mode === s.data_mode &&
        typeof row.payload_json === "string" &&
        new TextEncoder().encode(row.payload_json).length <= 131072 &&
        /^[a-f0-9]{64}$/u.test(row.content_sha256),
    );
    const invoice = readInvoice(JSON.parse(row.payload_json));
    ensure(
      row.kind === invoice.kind &&
        Number.isInteger(row.year) &&
        Number.isInteger(row.sequence) &&
        row.sequence >= 1 &&
        row.sequence <= 999999 &&
        row.series ===
          invoice.issuer.series + (row.kind === "credit" ? "-R" : "") &&
        invoice.number ===
          invoiceNumber(
            row.series,
            row.year,
            row.sequence,
            Boolean(invoice.issuer.numbering),
          ) &&
        invoice.issued_on.startsWith(String(row.year) + "-") &&
        !numbers.has(invoice.number),
    );
    for (const line of invoice.lines)
      ensure(
        appointments.get(line.appointment_id)?.patient_id === row.patient_id &&
          line.service_on <= invoice.issued_on,
      );
    numbers.add(invoice.number);
    requests.add(row.request_id);
    invoices.set(row.id, row);
    if (row.kind === "credit") {
      ensure(
        row.rectifies_id === invoice.rectifies.id &&
          !credits.has(row.rectifies_id),
      );
      credits.set(row.rectifies_id, row);
    } else ensure(row.rectifies_id === null);
  }
  for (const row of s.invoices) {
    const value = JSON.parse(row.payload_json);
    if (row.kind === "credit") {
      const original = invoices.get(row.rectifies_id);
      ensure(
        original?.kind === "invoice" && original.patient_id === row.patient_id,
      );
      const before = JSON.parse(original.payload_json);
      ensure(
        value.rectifies.number === before.number &&
          value.rectifies.issued_on === before.issued_on &&
          value.total_cents === -before.total_cents &&
          equal(value.recipient, before.recipient) &&
          equal(value.issuer, before.issuer) &&
          equal(
            value.lines,
            before.lines.map((l) => ({ ...l, amount_cents: -l.amount_cents })),
          ),
      );
    } else if (!credits.has(row.id))
      for (const line of value.lines) {
        ensure(!activeLines.has(line.appointment_id));
        activeLines.add(line.appointment_id);
      }
  }
  const eventIds = new Set(),
    saves = new Set();
  for (const e of s.audit_events) {
    ensure(
      typeof e.id === "string" &&
        /^[1-9][0-9]{0,18}$/u.test(e.id) &&
        BigInt(e.id) <= 9223372036854775807n &&
        !eventIds.has(e.id),
    );
    eventIds.add(e.id);
    if (!financialAction(e.action)) continue;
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
        time(e.created_at) &&
        e.created_at <= s.created_at,
    );
    if (["billing.read", "invoice.list"].includes(e.action)) {
      ensure(
        e.patient_id === null &&
          e.revision === null &&
          e.entity_type === null &&
          e.entity_id === null,
      );
      continue;
    }
    if (e.action === "billing.save")
      ensure(
        e.entity_type === "billing_settings" &&
          e.entity_id === s.clinician_id &&
          e.patient_id === null &&
          histories.has(
            `billing_setting_versions:${s.clinician_id}:${e.revision}`,
          ),
      );
    else if (["payment.read", "payment.save"].includes(e.action)) {
      ensure(
        e.entity_type === "payment" &&
          appointments.get(e.entity_id)?.patient_id === e.patient_id &&
          (e.action === "payment.read"
            ? e.revision === null ||
              histories.has(`payment_versions:${e.entity_id}:${e.revision}`)
            : histories.has(`payment_versions:${e.entity_id}:${e.revision}`)),
      );
    } else {
      const row = invoices.get(e.entity_id);
      ensure(
        row &&
          row.patient_id === e.patient_id &&
          e.entity_type === "invoice" &&
          e.revision === 1 &&
          [
            "invoice.read",
            row.kind === "credit" ? "invoice.credit" : "invoice.issue",
          ].includes(e.action),
      );
    }
    if (e.action !== "payment.read" && e.action !== "invoice.read") {
      const key = `${e.action}:${e.entity_id}:${e.revision}`;
      ensure(!saves.has(key));
      saves.add(key);
    }
  }
  for (const v of s.payment_versions)
    ensure(saves.has(`payment.save:${v.appointment_id}:${v.revision}`));
  for (const v of s.billing_setting_versions)
    ensure(saves.has(`billing.save:${v.clinician_id}:${v.revision}`));
  for (const i of s.invoices)
    ensure(
      saves.has(
        `${i.kind === "credit" ? "invoice.credit" : "invoice.issue"}:${i.id}:1`,
      ),
    );
  return structuredClone(s);
}
export async function verifySnapshotInvoices(s) {
  for (const row of s.invoices)
    ensure((await hash(row.payload_json)) === row.content_sha256);
}
