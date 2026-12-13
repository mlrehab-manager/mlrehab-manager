// Frozen text extracted from the owner's model. It is rendered as part of the
// consent itself, never executed as markup or instructions.
export function readConsentDocument(value) {
  if (
    typeof value !== "string" ||
    new TextEncoder().encode(value).length > 40000
  )
    throw new Error("Texto del modelo no válido");
  let doc;
  try {
    doc = JSON.parse(value);
  } catch {
    throw new Error("Texto del modelo no válido");
  }
  if (
    !doc ||
    typeof doc !== "object" ||
    Array.isArray(doc) ||
    Object.keys(doc).sort().join(",") !== "body,declaration,revocation" ||
    Object.values(doc).some(
      (v) =>
        typeof v !== "string" ||
        !v.trim() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v),
    ) ||
    doc.declaration.split("{{diagnosis}}").length !== 2
  )
    throw new Error("Texto del modelo no válido");
  return doc;
}
export function syntheticConsentDocument(label) {
  return JSON.stringify({
    body:
      `MODELO SINTÉTICO · ${label}\n\n` +
      Array.from(
        { length: 28 },
        () =>
          "Este párrafo es ficticio y permite comprobar la lectura de todas las páginas y la firma integrada en el documento. No corresponde a un consentimiento clínico.",
      ).join("\n\n"),
    declaration:
      "Declaro que este documento es una prueba, con diagnóstico ficticio {{diagnosis}}. He podido leerlo completo y resolver las dudas de esta simulación. En consecuencia, doy mi consentimiento de prueba.",
    revocation:
      "He decidido revocar mi anterior autorización y no deseo proseguir el tratamiento, que doy con esta fecha finalizado.",
  });
}
