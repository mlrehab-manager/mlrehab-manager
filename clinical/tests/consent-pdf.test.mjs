import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { consentFixture } from "../backups/consent-fixture.mjs";
import { consentPdf } from "../records/consent-pdf.mjs";
const fontBytes = await readFile(
  new URL("../access/consent-assets/NotoSans-Regular.ttf", import.meta.url),
);
async function readPdf(bytes) {
  const task = getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      const textItems = (await p.getTextContent()).items;
      const text = textItems.map((v) => v.str).join(" ");
      const bodyText = textItems
        .filter((v) => v.transform[5] < 710 && v.transform[5] > 50)
        .map((v) => v.str)
        .join(" ");
      const ops = await p.getOperatorList();
      pages.push({
        text,
        bodyText,
        images: ops.fnArray.filter((v) =>
          [OPS.paintImageXObject, OPS.paintInlineImageXObject].includes(v),
        ).length,
      });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
test("the consent itself contains full patient identity, document number, declaration and both signatures without an identification appendix", async () => {
  const fixture = await consentFixture("PACIENTE FICTICIO · María de Prueba", {
    inline: true,
  });
  fixture.fields.clinician_name = "Profesional ficticio";
  fixture.fields.registration = "FICT-8288";
  const pages = await readPdf(
    await consentPdf(fixture.model, fixture.fields, { fontBytes, test: true }),
  );
  assert.ok(pages.length >= 2);
  for (const p of pages) {
    assert.ok(p.text.includes(fixture.fields.patient_name));
    assert.ok(p.text.includes("FICT-0001"));
    assert.ok(!p.text.includes("Anexo de identificación"));
    assert.ok(!p.text.includes("Véase anexo"));
  }
  const signing = pages.find((p) => p.images >= 2);
  assert.ok(signing);
  assert.ok(signing.text.includes("En consecuencia"));
  assert.ok(signing.text.includes("Identificación y consentimiento"));
  assert.ok(signing.text.includes("Firma del paciente"));
  assert.ok(signing.text.includes("Firma del fisioterapeuta"));
  assert.ok(signing.text.includes("FICT-8288"));
  assert.ok(signing.text.includes(fixture.fields.document_date));
});
test("long identity and clinical text remain complete inside the document body rather than overflowing or being replaced with an appendix reference", async () => {
  const f = await consentFixture("FICTICIO " + "NombreLargo".repeat(14), {
    inline: true,
  });
  f.fields.patient_document = "FICT-" + "1".repeat(35);
  f.fields.diagnosis = "Diagnóstico ficticio ".repeat(85).trim();
  f.fields.explanation = "Información individual ficticia ".repeat(115).trim();
  const pages = await readPdf(
    await consentPdf(f.model, f.fields, { fontBytes, test: true }),
  );
  const text = pages
    .map((p) => p.bodyText)
    .join(" ")
    .replace(/\s/g, "");
  for (const value of [
    f.fields.patient_name,
    f.fields.patient_document,
    f.fields.diagnosis,
    f.fields.explanation,
  ])
    assert.ok(text.includes(value.replace(/\s/g, "")));
  assert.equal(pages.filter((p) => p.images >= 2).length, 1);
  assert.ok(!text.includes("Véaseanexo"));
});
test("already signed v1 documents keep their archived rendering and remain readable", async () => {
  const f = await consentFixture();
  const pages = await readPdf(
    await consentPdf(f.model, f.fields, { fontBytes, test: true }),
  );
  assert.equal(pages.length, 3);
  assert.ok(pages.at(-1).text.includes("Anexo de identificación y firma"));
});
