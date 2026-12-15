import { ensure, readModel, hash, fromBase64 } from "./consents.mjs";
export const PRACTICE_FORMAT = "mlrehab-practice-configuration-v1";
export const PRACTICE_LIMIT = 16 * 1024 * 1024;
export const PRIVATE_DOCUMENTS = {
  "patient-information.pdf": "application/pdf",
  "privacy-kit.txt": "text/plain",
  "provider-review.txt": "text/plain",
  "backup-guide.txt": "text/plain",
  "storage-guide.txt": "text/plain",
};
const keys = [
  "antropometria",
  "manipulacion",
  "acupuntura",
  "puncion-seca",
  "electroterapia",
  "electrolisis",
];
const exact = (object, fields) =>
  object &&
  typeof object === "object" &&
  !Array.isArray(object) &&
  Object.keys(object).sort().join("|") === [...fields].sort().join("|");
export function readPracticeProfile(profile) {
  ensure(exact(profile, ["name", "registration", "address", "email"]));
  for (const [field, max] of [
    ["name", 180],
    ["registration", 40],
    ["address", 500],
    ["email", 254],
  ])
    ensure(
      typeof profile[field] === "string" &&
        profile[field].trim() === profile[field] &&
        profile[field].length > 0 &&
        [...profile[field]].length <= max &&
        !/[\u0000-\u001f\u007f]/u.test(profile[field]),
    );
  ensure(/^\S+@\S+\.\S+$/u.test(profile.email));
  return profile;
}
export async function privateDocumentBytes(name, document) {
  ensure(
    Object.hasOwn(PRIVATE_DOCUMENTS, name) &&
      exact(document, ["mime", "encoding", "body", "sha256"]) &&
      document.mime === PRIVATE_DOCUMENTS[name] &&
      typeof document.body === "string" &&
      /^[a-f0-9]{64}$/.test(document.sha256),
  );
  let bytes;
  if (name.endsWith(".pdf")) {
    ensure(document.encoding === "base64");
    bytes = fromBase64(document.body, 1048576);
    ensure(new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-");
  } else {
    ensure(document.encoding === "utf8");
    bytes = new TextEncoder().encode(document.body);
    ensure(bytes.length > 0 && bytes.length <= 204800);
  }
  ensure((await hash(bytes)) === document.sha256);
  return bytes;
}
export async function readPracticeConfiguration(text) {
  ensure(
    typeof text === "string" &&
      new TextEncoder().encode(text).length <= PRACTICE_LIMIT,
  );
  const config = JSON.parse(text);
  ensure(
    exact(config, ["format", "profile", "models", "documents"]) &&
      config.format === PRACTICE_FORMAT,
  );
  readPracticeProfile(config.profile);
  ensure(
    Array.isArray(config.models) &&
      config.models.length === 6 &&
      exact(config.documents, Object.keys(PRIVATE_DOCUMENTS)),
  );
  const seen = new Set();
  for (const value of config.models) {
    const model = readModel(value);
    ensure(
      !Object.hasOwn(model, "document_text") &&
        keys.includes(model.key) &&
        !seen.has(model.key),
    );
    ensure(
      (await hash(fromBase64(model.pdf_base64, 1048576))) === model.pdf_sha256,
    );
    seen.add(model.key);
  }
  for (const name of Object.keys(PRIVATE_DOCUMENTS))
    await privateDocumentBytes(name, config.documents[name]);
  return config;
}
