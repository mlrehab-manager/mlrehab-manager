export const DEFAULT_FEE_CENTS = 3500;
export const PAYMENT_LABELS = Object.freeze({
  cash: "Efectivo",
  bizum: "Bizum",
});
export const VAT_EXEMPTION =
  "Operación exenta de IVA conforme al artículo 20.Uno.3º de la Ley 37/1992.";
export const BILLING_COLLECTIONS = [
  [
    "appointment_payments",
    "appointment_payments",
    [
      "appointment_id",
      "clinician_id",
      "patient_id",
      "method",
      "amount_cents",
      "received",
      "revision",
      "created_at",
      "updated_at",
    ],
    "appointment_id",
  ],
  [
    "payment_versions",
    "payment_versions",
    ["appointment_id", "revision", "payload_json", "created_at"],
    "appointment_id,revision",
  ],
  [
    "billing_settings",
    "billing_settings",
    ["clinician_id", "payload_json", "revision", "created_at", "updated_at"],
    "clinician_id",
  ],
  [
    "billing_setting_versions",
    "billing_setting_versions",
    ["clinician_id", "revision", "payload_json", "created_at"],
    "clinician_id,revision",
  ],
  [
    "invoices",
    "invoices",
    [
      "id",
      "clinician_id",
      "patient_id",
      "request_id",
      "data_mode",
      "kind",
      "series",
      "year",
      "sequence",
      "rectifies_id",
      "payload_json",
      "content_sha256",
      "created_at",
    ],
    "created_at,id",
  ],
];
export const financialAction = (action) =>
  /^(payment|billing|invoice)\./u.test(action);
export const exact = (value, fields) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join("|") === [...fields].sort().join("|");
export function billingEnsure(value) {
  if (!value)
    throw new Error(
      "Los datos de facturación no son válidos o están incompletos.",
    );
}
const text = (value, max, min = 1) =>
  typeof value === "string" &&
  [...value].length >= min &&
  [...value].length <= max &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
export const validDay = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
export const validCents = (value) =>
  Number.isSafeInteger(value) && value >= 1 && value <= 10000000;
export const validMethod = (value) =>
  value === null || Object.hasOwn(PAYMENT_LABELS, value);
export function amountToCents(value) {
  const normalized = String(value).trim().replace(",", ".");
  billingEnsure(/^\d{1,6}(?:\.\d{1,2})?$/u.test(normalized));
  const [whole, fraction = ""] = normalized.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  billingEnsure(validCents(result));
  return result;
}
export const money = (cents) =>
  new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(
    cents / 100,
  );
export function readBillingProfile(profile) {
  billingEnsure(
    exact(profile, [
      "name",
      "nif",
      "address",
      "email",
      "registration",
      "series",
      ...(profile && Object.hasOwn(profile, "numbering") ? ["numbering"] : []),
      ...(profile && Object.hasOwn(profile, "invoice_layout")
        ? ["invoice_layout"]
        : []),
    ]),
  );
  for (const [field, max] of [
    ["name", 180],
    ["nif", 20],
    ["address", 500],
    ["email", 254],
    ["registration", 40],
    ["series", 12],
  ])
    billingEnsure(text(profile[field], max));
  billingEnsure(
    /^[A-Z0-9]{3,20}$/u.test(profile.nif) &&
      /^\S+@\S+\.\S+$/u.test(profile.email) &&
      /^[A-Z][A-Z0-9-]{1,11}$/u.test(profile.series),
  );
  if (Object.hasOwn(profile, "numbering"))
    billingEnsure(
      exact(profile.numbering, ["format", "first"]) &&
        profile.numbering.format === "continuous" &&
        Number.isInteger(profile.numbering.first) &&
        profile.numbering.first >= 1 &&
        profile.numbering.first <= 999999,
    );
  if (Object.hasOwn(profile, "invoice_layout"))
    billingEnsure(profile.invoice_layout === "table-v1");
  return profile;
}
export function invoiceNumber(series, year, sequence, continuous = false) {
  billingEnsure(
    typeof series === "string" &&
      /^[A-Z][A-Z0-9-]{1,15}$/u.test(series) &&
      Number.isInteger(year) &&
      year >= 2020 &&
      year <= 2100 &&
      Number.isInteger(sequence) &&
      sequence >= 1 &&
      sequence <= 999999,
  );
  return continuous
    ? `${series}-${sequence}`
    : `${series}-${year}-${String(sequence).padStart(6, "0")}`;
}
export function readInvoice(value, { preview = false } = {}) {
  billingEnsure(
    exact(value, [
      "format",
      "version",
      "number",
      "kind",
      "issued_on",
      "period",
      "issuer",
      "recipient",
      "lines",
      "currency",
      "vat_exemption",
      "total_cents",
      "rectifies",
      "reason",
    ]),
  );
  billingEnsure(
    value.format === "mlrehab-invoice" &&
      value.version === 1 &&
      ["invoice", "credit"].includes(value.kind) &&
      validDay(value.issued_on) &&
      /^\d{4}-\d{2}$/u.test(value.period) &&
      value.currency === "EUR" &&
      value.vat_exemption === VAT_EXEMPTION,
  );
  billingEnsure(
    preview ? value.number === null : typeof value.number === "string",
  );
  readBillingProfile(value.issuer);
  if (!preview) {
    const series = value.issuer.series + (value.kind === "credit" ? "-R" : ""),
      continuous = Boolean(value.issuer.numbering),
      prefix = continuous
        ? `${series}-`
        : `${series}-${value.issued_on.slice(0, 4)}-`,
      suffix = value.number.slice(prefix.length),
      sequence = Number(suffix);
    billingEnsure(
      value.number.startsWith(prefix) &&
        (continuous ? /^[1-9][0-9]{0,5}$/u : /^[0-9]{6}$/u).test(suffix) &&
        value.number ===
          invoiceNumber(
            series,
            Number(value.issued_on.slice(0, 4)),
            sequence,
            continuous,
          ) &&
        (!continuous ||
          value.kind === "credit" ||
          sequence >= value.issuer.numbering.first),
    );
  }
  billingEnsure(
    exact(value.recipient, ["name", "tax_id", "address"]) &&
      text(value.recipient.name, 180) &&
      text(value.recipient.tax_id, 20, 3) &&
      text(value.recipient.address, 500),
  );
  billingEnsure(
    Array.isArray(value.lines) &&
      value.lines.length >= 1 &&
      value.lines.length <= 100,
  );
  const ids = new Set();
  let total = 0;
  for (const line of value.lines) {
    billingEnsure(
      exact(line, [
        "appointment_id",
        "service_on",
        "description",
        "quantity",
        "amount_cents",
        "method",
        "received",
      ]) &&
        /^[a-f0-9-]{36}$/u.test(line.appointment_id) &&
        !ids.has(line.appointment_id) &&
        validDay(line.service_on) &&
        line.service_on <= value.issued_on &&
        line.service_on.startsWith(value.period + "-") &&
        line.description ===
          (value.issuer.invoice_layout === "table-v1"
            ? "Sesión de fisioterapia a domicilio"
            : "Fisioterapia asistencial") &&
        line.quantity === 1 &&
        validCents(Math.abs(line.amount_cents)) &&
        (value.kind === "credit"
          ? line.amount_cents < 0
          : line.amount_cents > 0) &&
        validMethod(line.method) &&
        typeof line.received === "boolean" &&
        (!line.received || line.method !== null),
    );
    ids.add(line.appointment_id);
    total += line.amount_cents;
  }
  billingEnsure(Number.isSafeInteger(total) && total === value.total_cents);
  if (value.kind === "credit")
    billingEnsure(
      exact(value.rectifies, ["id", "number", "issued_on"]) &&
        text(value.rectifies.id, 36, 36) &&
        text(value.rectifies.number, 40) &&
        validDay(value.rectifies.issued_on) &&
        text(value.reason, 500),
    );
  else billingEnsure(value.rectifies === null && value.reason === null);
  return value;
}
