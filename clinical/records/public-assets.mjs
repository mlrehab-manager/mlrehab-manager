import { INVOICE_FONT_FILES } from "./invoice-fonts.mjs";
// Shared by the main and private hosting checkouts. Safe to serve before authentication.
export const PUBLIC_ASSET_NAMES = [
  "index.html",
  "access.js",
  "access.css",
  "_headers",
  "private.webmanifest",
  "app-icon.png",
  "pdf.worker.min.mjs",
  "NotoSans-Regular.ttf",
  "FONT-LICENSE.txt",
  ...Object.values(INVOICE_FONT_FILES),
];
