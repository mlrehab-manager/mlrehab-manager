import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readModel, fromBase64, readRevocation } from "./consents.mjs";
import { readConsentDocument } from "./consent-document.mjs";

// Render version 2: identity, declaration and both signatures belong to the
// consent's own page flow. There is no identification/signature appendix.
export async function inlineConsentPdf(
  modelText,
  fields,
  { row = null, fontBytes, includeRevocation = true, test = false } = {},
) {
  const model = readModel(modelText),
    content = readConsentDocument(model.document_text),
    doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: true }),
    supported = new Set(font.getCharacterSet());
  for (const text of [
    ...Object.entries(fields)
      .filter(([k, v]) => typeof v === "string" && !k.endsWith("_signature"))
      .map(([, v]) => v),
    ...Object.values(content),
  ]) {
    if (
      [...text].some(
        (c) => !/[\r\n\t]/.test(c) && !supported.has(c.codePointAt(0)),
      )
    )
      throw Object.assign(
        new Error(
          "El PDF no puede representar algún carácter. Revisa los símbolos o emojis antes de firmar.",
        ),
        { code: "UNSUPPORTED_CHARACTER" },
      );
  }
  doc.setTitle("Consentimiento informado");
  doc.setAuthor("");
  doc.setCreator("MLREHAB Manager");
  doc.setProducer("MLREHAB Manager");
  if (row)
    doc.setSubject(
      `Registro ${row.id}; huella de los datos ${row.content_sha256}`,
    );
  const width = 499,
    left = 48,
    leading = 14.5;
  const wrap = (value, size = 10.5, max = width) => {
    const lines = [];
    let line = "";
    for (const word of String(value).trim().split(/\s+/u)) {
      const candidate = line ? line + " " + word : word;
      if (font.widthOfTextAtSize(candidate, size) <= max) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (font.widthOfTextAtSize(line + char, size) > max) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    if (line) lines.push(line);
    return lines;
  };
  let page, y, contentTop;
  const newPage = () => {
    page = doc.addPage([595.28, 841.89]);
    y = 800;
    page.drawText("MLREHAB", { x: left, y, font, size: 12 });
    y -= 24;
    for (const line of wrap("Consentimiento informado · " + model.label, 15)) {
      page.drawText(line, { x: left, y, font, size: 15 });
      y -= 19;
    }
    for (const line of wrap("Paciente: " + fields.patient_name, 9.5)) {
      page.drawText(line, { x: left, y, font, size: 9.5 });
      y -= 13;
    }
    for (const line of wrap("DNI/NIE: " + fields.patient_document, 9.5)) {
      page.drawText(line, { x: left, y, font, size: 9.5 });
      y -= 13;
    }
    page.drawLine({
      start: { x: left, y: y - 3 },
      end: { x: left + width, y: y - 3 },
      thickness: 0.6,
      color: rgb(0.6, 0.6, 0.6),
    });
    y -= 23;
    contentTop = y;
  };
  const need = (height) => {
    if (y - height < 54) newPage();
  };
  const paragraph = (
    value,
    { size = 10.5, after = 8, tailReserve = 0 } = {},
  ) => {
    const lines = wrap(value, size);
    for (let i = 0; i < lines.length; i++) {
      need(leading + (lines.length - i <= 4 ? tailReserve : 0));
      page.drawText(lines[i], {
        x: left,
        y,
        font,
        size,
        color: rgb(0.08, 0.08, 0.08),
      });
      y -= leading;
    }
    y -= after;
  };
  const heading = (text) => {
    need(40);
    paragraph(text, { size: 12, after: 5 });
  };
  newPage();
  for (const p of content.body.split(/\n\s*\n/u)) paragraph(p);
  if (fields.explanation) {
    heading("Información individual y dudas resueltas");
    for (const p of fields.explanation.split(/\n+/u)) paragraph(p);
  }
  const signer = fields.representative_name || fields.patient_name,
    signerId = fields.representative_name
      ? fields.representative_id
      : fields.patient_document;
  const patientLines = wrap(
      `Firmante: ${signer} · DNI/NIE: ${signerId}`,
      9,
      235,
    ),
    doctorLines = wrap(
      `${fields.clinician_name} · Colegiado: ${fields.registration}`,
      9,
      235,
    );
  const signatureHeight =
    112 + Math.max(patientLines.length, doctorLines.length) * 12;
  const closingParagraphs = [
    `D/Dña. ${fields.patient_name}, con DNI/NIE nº ${fields.patient_document}, en calidad de paciente.`,
    ...(fields.representative_name
      ? [
          `D/Dña. ${fields.representative_name}, con DNI nº ${fields.representative_id}, como representante y/o tutor del paciente.`,
        ]
      : []),
    `Fisioterapeuta: ${fields.clinician_name} · Nº de colegiado: ${fields.registration}.`,
  ];
  const declaration = content.declaration.replace(
    "{{diagnosis}}",
    () => fields.diagnosis,
  );
  const closingHeight =
    40 +
    closingParagraphs.reduce(
      (height, text) => height + wrap(text).length * leading + 8,
      0,
    ) +
    wrap(declaration).length * leading +
    8 +
    signatureHeight +
    160;
  if (closingHeight <= contentTop - 54) need(closingHeight);
  heading("Identificación y consentimiento");
  closingParagraphs.forEach((text) => paragraph(text));
  paragraph(declaration, {
    tailReserve: signatureHeight + 160,
  });
  need(signatureHeight + 150);
  for (const [x, label, key, lines] of [
    [
      48,
      "Firma del paciente / representante",
      "patient_signature",
      patientLines,
    ],
    [312, "Firma del fisioterapeuta", "clinician_signature", doctorLines],
  ]) {
    page.drawText(label, { x, y, font, size: 10 });
    page.drawRectangle({
      x,
      y: y - 80,
      width: 235,
      height: 70,
      borderColor: rgb(0.7, 0.7, 0.7),
      borderWidth: 0.6,
    });
    if (fields[key]) {
      const image = await doc.embedPng(
        fromBase64(fields[key].slice(22), 16384),
      );
      page.drawImage(image, { x: x + 6, y: y - 77, width: 217.6, height: 68 });
    }
    let baseline = y - 94;
    for (const line of lines) {
      page.drawText(line, { x, y: baseline, font, size: 9 });
      baseline -= 12;
    }
  }
  y -= signatureHeight;
  paragraph("Fecha: " + fields.document_date, { size: 10, after: 14 });
  heading("Revocación");
  if (row?.revision === 2 && includeRevocation) {
    const revocation = readRevocation(row.revocation_json);
    paragraph(content.revocation);
    paragraph("Solicitada por: " + revocation.requested_by);
    paragraph("Motivo o circunstancias: " + revocation.reason);
    paragraph("Registrada por el profesional (UTC): " + row.revoked_at, {
      size: 9,
    });
    paragraph(
      "La revocación se registra a solicitud del paciente o representante. No implica una nueva firma manuscrita.",
      { size: 9 },
    );
  } else {
    paragraph("Cumplimentar solo si se retira el consentimiento.", {
      size: 9,
      after: 5,
    });
    paragraph(content.revocation, { size: 9, after: 5 });
    paragraph("Nombre: ____________________________  DNI: __________________", {
      size: 9,
      after: 6,
    });
    paragraph(
      "Fecha: __________________  Firma: ____________________________",
      { size: 9, after: 0 },
    );
  }
  for (const [i, p] of doc.getPages().entries()) {
    const status = test
      ? "PRUEBA · DATOS FICTICIOS · "
      : row?.revision === 2 && includeRevocation
        ? "REVOCADO · "
        : "";
    p.drawText(`${status}${i + 1}/${doc.getPageCount()} · MLREHAB`, {
      x: left,
      y: 30,
      font,
      size: 7,
      color: rgb(0.3, 0.3, 0.3),
    });
    if (row)
      p.drawText(`Registro: ${row.id} · ${row.signed_at}`, {
        x: left,
        y: 18,
        font,
        size: 6.5,
        color: rgb(0.35, 0.35, 0.35),
      });
  }
  return doc.save();
}
