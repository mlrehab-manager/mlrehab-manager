import { consentFixture } from "../backups/consent-fixture.mjs";
import { CONSENT_CATALOG } from "../records/consent-layouts.mjs";
import { hash, fromBase64 } from "../records/consents.mjs";
import {
  PRIVATE_DOCUMENTS,
  PRACTICE_FORMAT,
} from "../records/practice-configuration.mjs";
export async function configurationFixture({ reviewed = false } = {}) {
  const original = JSON.parse(
    (await consentFixture("FICTICIO · CONFIGURACIÓN")).model,
  );
  const models = CONSENT_CATALOG.map((entry) =>
    JSON.stringify({
      ...original,
      key: entry.key,
      label: entry.label,
      layout: entry.layout,
      source: reviewed ? "owner-pdf" : "synthetic",
      review_status: reviewed ? "reviewed" : "pending",
    }),
  );
  const documents = {};
  for (const [name, mime] of Object.entries(PRIVATE_DOCUMENTS)) {
    const pdf = name.endsWith(".pdf");
    const body = pdf
      ? original.pdf_base64
      : "FICTICIO · Documento de configuración sin pacientes";
    documents[name] = {
      mime,
      encoding: pdf ? "base64" : "utf8",
      body,
      sha256: await hash(pdf ? fromBase64(body, 1048576) : body),
    };
  }
  return {
    format: PRACTICE_FORMAT,
    profile: {
      name: "Profesional de prueba",
      registration: "FICT-123",
      address: "Calle ficticia 1",
      email: "consulta@example.invalid",
    },
    models,
    documents,
  };
}
