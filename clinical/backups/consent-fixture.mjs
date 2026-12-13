// Generated blank PDF and static ink for isolated tests only. No owner's PDFs or patient signatures.
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { CONSENT_CATALOG } from "../records/consent-layouts.mjs";
import { hash, toBase64 } from "../records/consents.mjs";
export async function consentFixture(
  patientName = "FICTICIO · Consentimiento",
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
    render_version: 1,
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
