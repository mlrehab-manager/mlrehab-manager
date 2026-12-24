import { readInvoice } from "./billing.mjs";
import { invoicePdf as legacyInvoicePdf } from "./invoice-pdf-legacy.mjs";
import { tableInvoicePdf } from "./invoice-pdf-table.mjs";

// The saved issuer selects the document layout; later settings never restyle an issued invoice.
export async function invoicePdf(input, fontBytes, options = {}) {
  const invoice = readInvoice(input, options);
  return invoice.issuer.invoice_layout === "table-v1"
    ? tableInvoicePdf(invoice, fontBytes, options)
    : legacyInvoicePdf(invoice, fontBytes, options);
}
