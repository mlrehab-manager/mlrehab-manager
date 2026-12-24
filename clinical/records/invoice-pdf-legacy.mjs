import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readInvoice, money, PAYMENT_LABELS } from "./billing.mjs";

export async function invoicePdf(
  input,
  fontBytes,
  { preview = false, test = false } = {},
) {
  const invoice = readInvoice(input, { preview });
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(preview ? "Borrador de factura" : `Factura ${invoice.number}`);
  doc.setAuthor("");
  doc.setCreator("MLREHAB Manager");
  doc.setProducer("MLREHAB Manager");
  doc.setCreationDate(new Date(invoice.issued_on + "T12:00:00Z"));
  doc.setModificationDate(new Date(invoice.issued_on + "T12:00:00Z"));
  const font = await doc.embedFont(fontBytes, { subset: true });
  const supported = new Set(font.getCharacterSet());
  for (const char of JSON.stringify(invoice))
    if (!supported.has(char.codePointAt(0)))
      throw new Error(
        "El PDF no puede representar algún símbolo. Revisa los datos antes de emitir.",
      );
  let page, y;
  const newPage = () => {
    page = doc.addPage([595.28, 841.89]);
    y = 790;
    page.drawText(
      preview
        ? "BORRADOR · SIN VALIDEZ FISCAL"
        : invoice.kind === "credit"
          ? "FACTURA RECTIFICATIVA"
          : "FACTURA",
      { x: 45, y, font, size: 17 },
    );
    y -= 25;
    page.drawText(
      preview ? "Pendiente de emitir · sin número" : invoice.number,
      { x: 45, y, font, size: 12 },
    );
    y -= 25;
  };
  function line(text, size = 10) {
    let current = "";
    const put = () => {
      if (y < 65) newPage();
      page.drawText(current, { x: 45, y, font, size });
      y -= size + 5;
      current = "";
    };
    for (const char of String(text)) {
      if (font.widthOfTextAtSize(current + char, size) > 505) put();
      current += char;
    }
    put();
  }
  newPage();
  line(
    `Fecha de expedición: ${invoice.issued_on} · Mes de servicios: ${invoice.period}`,
  );
  y -= 10;
  line("EMISOR", 11);
  line(invoice.issuer.name, 12);
  line(
    `NIF: ${invoice.issuer.nif} · Nº de colegiado: ${invoice.issuer.registration}`,
  );
  line(invoice.issuer.address);
  line(invoice.issuer.email);
  y -= 12;
  line("DESTINATARIO", 11);
  line(invoice.recipient.name, 12);
  line(`NIF/DNI: ${invoice.recipient.tax_id}`);
  line(invoice.recipient.address);
  y -= 14;
  for (const entry of invoice.lines) {
    line(
      `${entry.service_on} · ${entry.description} · 1 sesión · ${money(entry.amount_cents)}`,
      11,
    );
    line(
      `Cobro registrado: ${entry.received ? "cobrado" : "pendiente"}${entry.method ? " · " + PAYMENT_LABELS[entry.method] : ""}`,
      9,
    );
    y -= 5;
  }
  y -= 8;
  line(`Base exenta: ${money(invoice.total_cents)}`, 11);
  line("Cuota de IVA: 0,00 €");
  line(`TOTAL: ${money(invoice.total_cents)}`, 15);
  line(invoice.vat_exemption, 9);
  if (invoice.rectifies) {
    y -= 10;
    line(
      `Rectifica íntegramente la factura ${invoice.rectifies.number}, de ${invoice.rectifies.issued_on}.`,
    );
    line("Motivo: " + invoice.reason);
  }
  for (const [index, sheet] of doc.getPages().entries())
    sheet.drawText(
      `${test ? "PRUEBA · DATOS FICTICIOS · " : ""}${index + 1}/${doc.getPageCount()} · MLREHAB`,
      { x: 45, y: 25, font, size: 8, color: rgb(0.35, 0.35, 0.35) },
    );
  return doc.save();
}
