// Coordinates in PDF points, from the top left. Blank master PDFs stay in the private Site.
export const CONSENT_CATALOG = [
  ["antropometria", "Antropometría", 91.6, 269, 346.5, 1, 50],
  ["manipulacion", "Manipulación articular", 535.1, 712.5, 139.4, 2, 44],
  ["acupuntura", "Acupuntura", 353, 530.6, 592.5, 1, 39],
  ["puncion-seca", "Punción seca", 446.1, 623.5, 701.2, 1, 48],
  ["electroterapia", "Electroterapia", 415.1, 592.5, 623.5, 1, 13],
  ["electrolisis", "Electrólisis", 445.6, 623.2, 700.7, 1, 48],
].map(([key, label, top, sign, date, datePage, height]) => ({
  key,
  label,
  version: "original-2026-12-13",
  source: "owner-pdf",
  review_status: "pending",
  layout: {
    patient_name: [1, 128, top + 1, 140, 11],
    representative_name: [1, 128, top + 16.5, 140, 11],
    representative_id: [1, 333, top + 16.5, 134, 11],
    diagnosis: [1, 429, top + 47, 78, 11],
    patient_signature: [1, 86, sign + 15, 170, height],
    clinician_signature: [1, 369, sign + 15, 138, height],
    document_date: [datePage, 132, date + 1, 130, 11],
    registration: [datePage, 447, date + 1, 62, 11],
  },
}));
export const CONSENT_ASSET_NAMES = [
  "provider-review.txt",
  "patient-information.pdf",
  "consent-models.json",
  ...CONSENT_CATALOG.map((m) => `consent-${m.key}.pdf`),
  "pdf.worker.min.mjs",
  "NotoSans-Regular.ttf",
  "FONT-LICENSE.txt",
];
