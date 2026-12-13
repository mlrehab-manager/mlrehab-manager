import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { fromBase64, readModel, readRevocation } from "./consents.mjs";
import { inlineConsentPdf } from "./consent-pdf-inline.mjs";

export async function consentPdf(
  modelText,
  fields,
  { row = null, fontBytes, includeRevocation = true, test = false } = {},
) {
  if (fields.render_version === 2)
    return inlineConsentPdf(modelText, fields, {
      row,
      fontBytes,
      includeRevocation,
      test,
    });
  const model = readModel(modelText),
    doc = await PDFDocument.load(fromBase64(model.pdf_base64, 1048576), {
      updateMetadata: false,
    });
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: true });
  const supported = new Set(font.getCharacterSet());
  for (const [key, value] of Object.entries(fields)) {
    if (
      typeof value === "string" &&
      !key.endsWith("_signature") &&
      [...value].some(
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
  doc.setSubject("");
  doc.setKeywords([]);
  doc.setCreator("MLREHAB Manager");
  doc.setProducer("MLREHAB Manager");
  // Fit only in genuine blank fields. Overflow stays complete in the annex.
  for (const [key, [n, x, top, width, height]] of Object.entries(
    model.layout,
  )) {
    const page = doc.getPage(n);
    if (key.endsWith("_signature")) {
      if (height < 24) {
        page.drawText("Firma en anexo", {
          x,
          y: page.getHeight() - top - height + 2,
          font,
          size: 7,
        });
      } else if (fields[key]) {
        const img = await doc.embedPng(
          fromBase64(fields[key].slice(22), 16384),
        );
        const scale = Math.min(width / img.width, height / img.height);
        page.drawImage(img, {
          x,
          y: page.getHeight() - top - height,
          width: img.width * scale,
          height: img.height * scale,
        });
      }
    } else {
      let text = fields[key] || "—";
      const size = 8;
      if (font.widthOfTextAtSize(text, size) > width || /[\r\n]/.test(text))
        text = "Véase anexo";
      page.drawText(text, {
        x,
        y: page.getHeight() - top - height + 2,
        font,
        size,
        color: rgb(0, 0, 0),
      });
    }
  }
  let page, y;
  const newPage = () => {
    page = doc.addPage([595.28, 841.89]);
    y = 790;
    page.drawText("Anexo de identificación y firma", {
      x: 48,
      y,
      font,
      size: 16,
    });
    y -= 28;
  };
  const line = (text, size = 10) => {
    for (const paragraph of String(text).split(/\r?\n/)) {
      let current = "";
      for (const char of paragraph) {
        if (font.widthOfTextAtSize(current + char, size) > 499) {
          if (y < 65) newPage();
          page.drawText(current, { x: 48, y, font, size });
          y -= size + 5;
          current = "";
        }
        current += char;
      }
      if (y < 65) newPage();
      if (current) page.drawText(current, { x: 48, y, font, size });
      y -= size + 5;
    }
  };
  newPage();
  line(model.label, 13);
  line("Modelo: " + model.version);
  line("Este anexo forma parte del documento completo mostrado para su firma.");
  for (const [label, key] of [
    ["Paciente", "patient_name"],
    ["Representante o tutor", "representative_name"],
    ["DNI del representante", "representative_id"],
    ["Diagnóstico", "diagnosis"],
    ["Información individual y dudas resueltas", "explanation"],
    ["Fisioterapeuta", "clinician_name"],
    ["Nº de colegiado", "registration"],
    ["Fecha del documento", "document_date"],
  ]) {
    if (fields[key]) {
      y -= 5;
      line(label + ":", 10);
      line(fields[key], 11);
    }
  }
  y -= 8;
  line(
    "Se ha mostrado el documento completo y se ha confirmado la oportunidad de leerlo y resolver las dudas.",
  );
  if (y < 190) newPage();
  for (const [label, key] of [
    ["Firma del paciente / representante", "patient_signature"],
    ["Firma del fisioterapeuta", "clinician_signature"],
  ]) {
    line(label + ":");
    if (fields[key]) {
      const img = await doc.embedPng(fromBase64(fields[key].slice(22), 16384));
      page.drawImage(img, { x: 48, y: y - 52, width: 166.4, height: 52 });
    }
    y -= 68;
  }
  if (row) {
    line("Registro: " + row.id, 8);
    line("Firmado y registrado (UTC): " + row.signed_at, 8);
    line("Huella SHA-256 de los datos y firmas:", 8);
    line(row.content_sha256, 8);
  } else line("Documento preparado. Las firmas aún no están registradas.", 9);
  line("Huella SHA-256 del PDF modelo:", 8);
  line(model.pdf_sha256, 8);
  if (row?.revision === 2 && includeRevocation) {
    const r = readRevocation(row.revocation_json);
    newPage();
    line("Revocación registrada", 14);
    line("Se conserva íntegro el consentimiento originalmente firmado.");
    line("Solicitada por: " + r.requested_by);
    line("Motivo o circunstancias: " + r.reason);
    line("Registro por el profesional (UTC): " + row.revoked_at);
    line("La revocación no implica una nueva firma del paciente.");
    line("Huella de la revocación: " + row.revocation_sha256, 8);
  }
  for (const [i, p] of doc.getPages().entries()) {
    p.drawText(
      `${test ? "PRUEBA · DATOS FICTICIOS · " : ""}${i + 1}/${doc.getPageCount()} · MLREHAB`,
      { x: 48, y: 22, font, size: 7, color: rgb(0.25, 0.25, 0.25) },
    );
  }
  return doc.save();
}
