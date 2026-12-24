import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { money, PAYMENT_LABELS } from "./billing.mjs";

const A4 = [595.28, 841.89];
const LEFT = 64;
const WIDTH = A4[0] - LEFT * 2;
const GRAY = rgb(0.93, 0.93, 0.93);
const RULE = rgb(0.75, 0.75, 0.75);
const SMALL = rgb(0.5, 0.5, 0.5);
const day = (value) => value.split("-").reverse().join("/");
function addressLines(value) {
  const match = /^(.*?)\s*,?\s*(\b\d{5}\b.*)$/u.exec(value);
  return match && match[1].trim()
    ? [match[1].trim().replace(/[,;]\s*$/u, ""), match[2].trim()]
    : [value, ""];
}
export function invoicePaymentLabel(lines) {
  const labels = [
    ...new Set(lines.map((line) => line.method).filter(Boolean)),
  ].map((method) => PAYMENT_LABELS[method]);
  const missing = lines.some((line) => !line.method);
  return labels.length
    ? labels.join(" y ") +
        (missing ? " · Algunas sesiones pendientes de indicar" : "")
    : "Pendiente de indicar";
}
export async function tableInvoicePdf(
  invoice,
  fontBytes,
  { preview = false, test = false, tableFonts } = {},
) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(preview ? "Borrador de factura" : `Factura ${invoice.number}`);
  doc.setAuthor("");
  doc.setCreator("MLREHAB Manager");
  doc.setProducer("MLREHAB Manager");
  doc.setCreationDate(new Date(invoice.issued_on + "T12:00:00Z"));
  doc.setModificationDate(new Date(invoice.issued_on + "T12:00:00Z"));
  if (
    !tableFonts ||
    ["regular", "bold", "italic", "sans"].some(
      (key) => !(tableFonts[key] instanceof Uint8Array),
    )
  )
    throw new Error(
      "No se han podido cargar las fuentes de la factura. Vuelve a abrir la aplicación.",
    );
  const [regular, bold, italic, sans, fallback] = await Promise.all([
    doc.embedFont(tableFonts.regular, { subset: true }),
    doc.embedFont(tableFonts.bold, { subset: true }),
    doc.embedFont(tableFonts.italic, { subset: true }),
    doc.embedFont(tableFonts.sans, { subset: true }),
    doc.embedFont(fontBytes, { subset: true }),
  ]);
  const sets = new Map(
    [regular, bold, italic, sans, fallback].map((font) => [
      font,
      new Set(font.getCharacterSet()),
    ]),
  );
  function fontFor(text, preferred) {
    const chars = [...String(text)].map((char) => char.codePointAt(0));
    if (chars.every((char) => sets.get(preferred).has(char))) return preferred;
    if (chars.every((char) => sets.get(fallback).has(char))) return fallback;
    throw new Error(
      "El PDF no puede representar algún símbolo. Revisa los datos antes de emitir.",
    );
  }
  function block(value, width, size = 10, preferred = regular) {
    const text = String(value),
      font = fontFor(text, preferred),
      lines = [];
    let current = "";
    for (const word of text.split(/\s+/u)) {
      const together = current ? current + " " + word : word;
      if (font.widthOfTextAtSize(together, size) <= width) {
        current = together;
        continue;
      }
      if (current) {
        lines.push(current);
        current = "";
      }
      for (const char of word) {
        if (current && font.widthOfTextAtSize(current + char, size) > width) {
          lines.push(current);
          current = "";
        }
        current += char;
      }
    }
    if (current || !lines.length) lines.push(current);
    return { font, size, lines, height: lines.length * (size + 2) };
  }
  let page, y;
  function paintBlock(text, x, top, color = rgb(0, 0, 0)) {
    for (let i = 0; i < text.lines.length; i++)
      page.drawText(text.lines[i], {
        x,
        y: top - i * (text.size + 2),
        font: text.font,
        size: text.size,
        color,
      });
    return top - text.height;
  }
  function paragraph(
    text,
    size = 10,
    preferred = sans,
    color = rgb(0, 0, 0),
    gap = 0,
  ) {
    const wrapped = block(text, WIDTH, size, preferred);
    y = paintBlock(wrapped, LEFT, y, color) - gap;
  }
  function gridRow(values, widths, { header = false, right = [] } = {}) {
    const cells = values.map((text, i) =>
      block(text, widths[i] - 12, 10, header ? bold : regular),
    );
    const height = Math.max(22, ...cells.map((cell) => cell.height + 10));
    let x = LEFT;
    for (let i = 0; i < cells.length; i++) {
      page.drawRectangle({
        x,
        y: y - height,
        width: widths[i],
        height,
        color: header ? GRAY : undefined,
        borderColor: RULE,
        borderWidth: 0.6,
      });
      const cell = cells[i];
      for (let j = 0; j < cell.lines.length; j++) {
        const line = cell.lines[j];
        const tx = right.includes(i)
          ? x + widths[i] - 6 - cell.font.widthOfTextAtSize(line, cell.size)
          : x + 6;
        page.drawText(line, {
          x: tx,
          y: y - 15 - j * 12,
          font: cell.font,
          size: cell.size,
        });
      }
      x += widths[i];
    }
    y -= height;
    return height;
  }
  function newPage(initial = false) {
    page = doc.addPage(A4);
    if (preview || test)
      page.drawText(
        preview ? "BORRADOR · SIN VALIDEZ FISCAL" : "PRUEBA · DATOS FICTICIOS",
        {
          x: LEFT,
          y: A4[1] - 25,
          font: sans,
          size: 8,
          color: SMALL,
        },
      );
    y = 785;
    paragraph(invoice.issuer.name.toLocaleUpperCase("es-ES"), 13, bold);
    paragraph("Fisioterapeuta", 10, italic, rgb(0, 0, 0), 13);
    paragraph(
      invoice.kind === "credit"
        ? "F A C T U R A  R E C T I F I C A T I V A"
        : "F A C T U R A",
      12,
      bold,
    );
    paragraph(
      `Nº ${preview ? "Pendiente de emitir" : invoice.number} · ${day(invoice.issued_on)}`,
      9,
      sans,
      rgb(0, 0, 0),
      6,
    );
    if (initial) {
      gridRow(["DE", "CLIENTE (PACIENTE)"], [WIDTH / 2, WIDTH / 2], {
        header: true,
      });
      const issuer = [
        invoice.issuer.name.toLocaleUpperCase("es-ES"),
        `NIF ${invoice.issuer.nif}`,
        ...addressLines(invoice.issuer.address),
      ];
      const patient = [
        invoice.recipient.name,
        invoice.recipient.tax_id,
        ...addressLines(invoice.recipient.address),
      ];
      for (let i = 0; i < issuer.length; i++)
        gridRow([issuer[i], patient[i]], [WIDTH / 2, WIDTH / 2]);
    } else {
      paragraph(
        `CLIENTE (PACIENTE): ${invoice.recipient.name} · ${invoice.recipient.tax_id}`,
        10,
        regular,
      );
    }
    y -= 14;
  }
  const columns = [WIDTH - 104, 104];
  const conceptsHeader = () =>
    gridRow(["CONCEPTO", "IMPORTE"], columns, { header: true });
  newPage(true);
  conceptsHeader();
  for (const entry of invoice.lines) {
    const description = `${entry.description} (${day(entry.service_on)})`;
    const height = Math.max(
      22,
      block(description, columns[0] - 12).height + 10,
    );
    if (y - height < 80) {
      newPage();
      conceptsHeader();
    }
    gridRow([description, money(entry.amount_cents)], columns);
  }
  const ending = [
    [`Base imponible: ${money(invoice.total_cents)}`, 10, sans, 2],
    ["IVA exento (art. 20.Uno.3º Ley 37/1992)", 10, sans, 12],
    [`Total a cobrar: ${money(invoice.total_cents)}`, 11, bold, 12],
    [
      `${invoice.kind === "credit" ? "Forma de pago original" : "Forma de pago"}: ${invoicePaymentLabel(invoice.lines)}`,
      9,
      sans,
      12,
    ],
  ];
  if (invoice.rectifies)
    ending.push(
      [
        `Rectifica íntegramente la factura ${invoice.rectifies.number}, de ${day(invoice.rectifies.issued_on)}.`,
        9,
        sans,
        2,
      ],
      [`Motivo: ${invoice.reason}`, 9, sans, 8],
    );
  ending.push(
    [invoice.vat_exemption, 8, sans, 2, SMALL],
    [
      "Sin retención de IRPF cuando el destinatario no esté obligado a retener (art. 99 LIRPF).",
      8,
      sans,
      0,
      SMALL,
    ],
  );
  const endingHeight =
    20 +
    ending.reduce(
      (sum, [text, size, font, gap]) =>
        sum + block(text, WIDTH, size, font).height + gap,
      0,
    );
  if (y - endingHeight < 44) newPage();
  y -= 20;
  for (const [text, size, font, gap, color] of ending)
    paragraph(text, size, font, color, gap);
  if (doc.getPageCount() > 1)
    for (const [index, sheet] of doc.getPages().entries())
      sheet.drawText(`${index + 1}/${doc.getPageCount()}`, {
        x: A4[0] - LEFT - 25,
        y: 25,
        font: sans,
        size: 8,
        color: SMALL,
      });
  return doc.save();
}
