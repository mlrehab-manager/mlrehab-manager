import { readFile, writeFile, mkdir } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createHash } from "node:crypto";
import { CONSENT_CATALOG } from "../records/consent-layouts.mjs";
import {
  readConsentDocument,
  syntheticConsentDocument,
} from "../records/consent-document.mjs";
// Test builds use conspicuously synthetic documents. They never substitute for the owner's models.
export async function buildConsents(
  output,
  { models = process.env.MLREHAB_CONSENT_MODELS_DIR, local = false } = {},
) {
  if (!models && !local)
    throw new Error("Faltan los seis modelos privados de consentimiento");
  const catalog = [];
  for (const entry of CONSENT_CATALOG) {
    let bytes;
    if (models)
      bytes = await readFile(
        new URL(
          `${entry.key}.pdf`,
          new URL("file://" + models.replace(/\/$/, "") + "/"),
        ),
      );
    else {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (
        let n = 0;
        n <
        (entry.key === "manipulacion" ||
        ["puncion-seca", "electrolisis"].includes(entry.key)
          ? 3
          : 2);
        n++
      ) {
        const page = doc.addPage([595.28, 841.89]);
        page.drawText("MODELO SINTETICO - SOLO PRUEBAS", {
          x: 60,
          y: 800,
          font,
          size: 16,
        });
        page.drawText(entry.label, { x: 60, y: 775, font, size: 14 });
        page.drawText(
          "Documento ficticio para verificar lectura, firma y recuperacion.",
          { x: 60, y: 750, font, size: 11 },
        );
      }
      bytes = await doc.save();
    }
    const pdf_sha256 = createHash("sha256").update(bytes).digest("hex");
    const document_text = models
      ? await readFile(
          new URL(
            `${entry.key}.json`,
            new URL("file://" + models.replace(/\/$/, "") + "/"),
          ),
          "utf8",
        )
      : syntheticConsentDocument(entry.label);
    readConsentDocument(document_text);
    catalog.push({
      ...entry,
      version: "integrado-2026-12-13",
      document_text,
      source: models ? "owner-pdf" : "synthetic",
      pdf_sha256,
      url: `consent-${entry.key}.pdf`,
    });
    await writeFile(new URL(`consent-${entry.key}.pdf`, output), bytes);
  }
  await writeFile(
    new URL("consent-models.json", output),
    JSON.stringify(catalog),
  );
}
