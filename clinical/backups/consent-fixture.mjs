// Generated blank PDF and static ink for isolated tests only. No owner's PDFs or patient signatures.
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { CONSENT_CATALOG } from "../records/consent-layouts.mjs";
import { hash, toBase64 } from "../records/consents.mjs";
import { syntheticConsentDocument } from "../records/consent-document.mjs";
export async function consentFixture(
  patientName = "FICTICIO · Consentimiento",
  { inline = false } = {},
) {
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  doc.addPage([595.28, 841.89]);
  const bytes = await doc.save(),
    signature = JSON.parse(
      await readFile(
        new URL("../access-tests/consent-signature.json", import.meta.url),
      ),
    );
  const entry = CONSENT_CATALOG[0];
  const model = JSON.stringify({
    format: "mlrehab-consent-model",
    ...entry,
    ...(inline
      ? {
          version: "integrado-2026-12-13",
          document_text: syntheticConsentDocument(entry.label),
        }
      : {}),
    source: "synthetic",
    pdf_sha256: await hash(bytes),
    pdf_base64: toBase64(bytes),
  });
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  const fields = {
    render_version: inline ? 2 : 1,
    ...(inline ? { patient_document: "FICT-0001" } : {}),
    patient_name: patientName,
    representative_name: "",
    representative_id: "",
    diagnosis: "Diagnóstico ficticio\nPrueba de anexo",
    clinician_name: "Profesional ficticio",
    registration: "FICT-123",
    document_date: `${parts.year}-${parts.month}-${parts.day}`,
    explanation: "Información de prueba",
    acknowledged: true,
    patient_signature: signature,
    clinician_signature: signature,
  };
  return { model, fields, payload: JSON.stringify(fields) };
}
