// Portable consent evidence. Images contain ink only, never pressure or biometric data.
import { validBase64 } from "../backups/base64.mjs";
import { readConsentDocument } from "./consent-document.mjs";
export const CONSENT_LIMIT = 500;
export const CONSENT_BYTES = 24 * 1024 * 1024;
export const CONSENT_FIELDS = [
  "render_version",
  "patient_name",
  "representative_name",
  "representative_id",
  "diagnosis",
  "clinician_name",
  "registration",
  "document_date",
  "explanation",
  "acknowledged",
  "patient_signature",
  "clinician_signature",
];
export const MODEL_FIELDS = [
  "format",
  "key",
  "version",
  "label",
  "pdf_base64",
  "pdf_sha256",
  "source",
  "review_status",
  "layout",
];
export const MODEL_KEYS = [
  "antropometria",
  "manipulacion",
  "acupuntura",
  "puncion-seca",
  "electroterapia",
  "electrolisis",
];
export const MODEL_COLUMNS = [
  "id",
  "clinician_id",
  "payload_json",
  "created_at",
];
export const CONSENT_COLUMNS = [
  "id",
  "clinician_id",
  "patient_id",
  "model_id",
  "data_mode",
  "payload_json",
  "content_sha256",
  "signed_at",
  "revision",
  "revoked_at",
  "revocation_json",
  "revocation_sha256",
];
const encoder = new TextEncoder();
export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const sha = /^[0-9a-f]{64}$/;
export function ensure(ok) {
  if (!ok)
    throw new Error("Documento de consentimiento no válido o incompleto");
}
export function exact(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...fields].sort().join(",")
  );
}
export function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(text);
}
export function fromBase64(value, max) {
  ensure(validBase64(value, max));
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  ensure(bytes.length <= max && toBase64(bytes) === value);
  return bytes;
}
export async function hash(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export const hashParts = (parts) =>
  hash(parts.map((v) => `${encoder.encode(v).length}:${v}`).join("|"));
function parse(text, max) {
  ensure(typeof text === "string" && encoder.encode(text).length <= max);
  try {
    return JSON.parse(text);
  } catch {
    ensure(false);
  }
}
export function validateSignature(value) {
  ensure(
    typeof value === "string" && value.startsWith("data:image/png;base64,"),
  );
  const bytes = fromBase64(value.slice(22), 16384);
  ensure(
    bytes.length >= 100 &&
      bytes[0] === 137 &&
      String.fromCharCode(...bytes.slice(1, 4)) === "PNG" &&
      String.fromCharCode(...bytes.slice(12, 16)) === "IHDR",
  );
  const view = new DataView(bytes.buffer);
  ensure(view.getUint32(16) === 512 && view.getUint32(20) === 160);
  return bytes;
}
export function readModel(text) {
  const m = parse(text, 1500000);
  ensure(
    exact(m, [
      ...MODEL_FIELDS,
      ...(Object.hasOwn(m, "document_text") ? ["document_text"] : []),
    ]) &&
      m.format === "mlrehab-consent-model" &&
      MODEL_KEYS.includes(m.key) &&
      typeof m.label === "string" &&
      m.label.length > 0 &&
      m.label.length <= 100 &&
      typeof m.version === "string" &&
      /^[a-z0-9-]{1,60}$/.test(m.version) &&
      sha.test(m.pdf_sha256) &&
      ["owner-pdf", "synthetic"].includes(m.source) &&
      ["pending", "reviewed"].includes(m.review_status),
  );
  if (Object.hasOwn(m, "document_text")) readConsentDocument(m.document_text);
  const pdf = fromBase64(m.pdf_base64, 1048576);
  ensure(new TextDecoder().decode(pdf.slice(0, 5)) === "%PDF-");
  ensure(
    exact(m.layout, [
      "patient_name",
      "representative_name",
      "representative_id",
      "diagnosis",
      "patient_signature",
      "clinician_signature",
      "document_date",
      "registration",
    ]),
  );
  for (const rect of Object.values(m.layout))
    ensure(
      Array.isArray(rect) &&
        rect.length === 5 &&
        rect.every(Number.isFinite) &&
        Number.isInteger(rect[0]) &&
        rect[0] >= 0 &&
        rect[0] <= 2 &&
        rect[1] >= 0 &&
        rect[2] >= 0 &&
        rect[3] > 0 &&
        rect[4] > 0 &&
        rect[1] + rect[3] <= 596 &&
        rect[2] + rect[4] <= 843,
    );
  return m;
}
export function readConsent(text) {
  const c = parse(text, 65536);
  ensure(
    exact(c, [
      ...CONSENT_FIELDS,
      ...(c.render_version === 2 ? ["patient_document"] : []),
    ]) &&
      [1, 2].includes(c.render_version) &&
      c.acknowledged === true,
  );
  if (c.render_version === 2)
    ensure(
      typeof c.patient_document === "string" &&
        c.patient_document === c.patient_document.trim() &&
        [...c.patient_document].length >= 1 &&
        [...c.patient_document].length <= 40 &&
        !/[\u0000-\u001f\u007f]/.test(c.patient_document),
    );
  for (const [k, min, max] of [
    ["patient_name", 1, 180],
    ["representative_name", 0, 180],
    ["representative_id", 0, 40],
    ["diagnosis", 1, 2000],
    ["clinician_name", 1, 180],
    ["registration", 1, 40],
    ["explanation", 0, 4000],
  ])
    ensure(
      typeof c[k] === "string" &&
        c[k] === c[k].trim() &&
        [...c[k]].length >= min &&
        [...c[k]].length <= max &&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(c[k]),
    );
  ensure(Boolean(c.representative_name) === Boolean(c.representative_id));
  ensure(
    typeof c.document_date === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(c.document_date) &&
      Number.isFinite(Date.parse(c.document_date)) &&
      new Date(c.document_date).toISOString().slice(0, 10) === c.document_date,
  );
  validateSignature(c.patient_signature);
  validateSignature(c.clinician_signature);
  return c;
}
export function readRevocation(text) {
  const r = parse(text, 5000);
  ensure(
    exact(r, ["requested_by", "reason"]) &&
      typeof r.requested_by === "string" &&
      r.requested_by.trim() === r.requested_by &&
      r.requested_by.length > 0 &&
      r.requested_by.length <= 180 &&
      typeof r.reason === "string" &&
      r.reason.trim() === r.reason &&
      r.reason.length > 0 &&
      r.reason.length <= 2000 &&
      !/[\u0000-\u001f\u007f]/.test(r.requested_by + r.reason),
  );
  return r;
}
export const consentHash = (row) =>
  hashParts([
    "mlrehab-consent-1",
    row.id,
    row.clinician_id,
    row.patient_id,
    row.model_id,
    row.data_mode,
    row.payload_json,
    row.signed_at,
  ]);
export const revocationHash = (row) =>
  hashParts([
    "mlrehab-consent-revocation-1",
    row.content_sha256,
    row.revoked_at,
    row.revocation_json,
  ]);
export async function verifyConsent(row, model) {
  const fields = readConsent(row.payload_json);
  const m = readModel(model.payload_json);
  ensure((fields.render_version === 2) === Object.hasOwn(m, "document_text"));
  ensure(
    (await hash(model.payload_json)) === row.model_id &&
      model.id === row.model_id &&
      model.clinician_id === row.clinician_id &&
      (await hash(fromBase64(m.pdf_base64, 1048576))) === m.pdf_sha256 &&
      (await consentHash(row)) === row.content_sha256,
  );
  if (row.revision === 2) {
    readRevocation(row.revocation_json);
    ensure((await revocationHash(row)) === row.revocation_sha256);
  }
  return m;
}
