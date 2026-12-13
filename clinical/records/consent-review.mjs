import { CONSENT_CATALOG } from "./consent-layouts.mjs";

// Approval is deployment configuration tied to the exact original PDF, never a default.
export function readConsentReviews(raw) {
  if (!raw) return {};
  const reviews = JSON.parse(raw);
  if (!reviews || typeof reviews !== "object" || Array.isArray(reviews))
    throw new Error("Configuración de aprobación de modelos no válida");
  for (const [key, review] of Object.entries(reviews)) {
    if (
      !CONSENT_CATALOG.some((entry) => entry.key === key) ||
      !review ||
      Object.keys(review).sort().join(",") !== "pdf_sha256,reference" ||
      !/^[a-f0-9]{64}$/.test(review.pdf_sha256) ||
      typeof review.reference !== "string" ||
      !review.reference.trim() ||
      review.reference.length > 200
    )
      throw new Error(
        "Falta la referencia o huella de aprobación de un modelo",
      );
  }
  return reviews;
}
export function applyConsentReview(entry, hash, review, original) {
  if (!review) return entry;
  if (!original || review.pdf_sha256 !== hash)
    throw new Error(
      "La aprobación no corresponde al PDF original; no se publica como revisado",
    );
  return {
    ...entry,
    review_status: "reviewed",
    version: `${entry.version}-reviewed-${hash.slice(0, 12)}`,
  };
}
