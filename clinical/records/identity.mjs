const CORE_IDENTITY_FIELDS = [
  "given_name",
  "family_name",
  "birth_date",
  "phone",
  "email",
];
const OPTIONAL_IDENTITY_FIELDS = ["address", "dni", "sex"];
export const IDENTITY_FIELDS = [
  ...CORE_IDENTITY_FIELDS,
  ...OPTIONAL_IDENTITY_FIELDS,
];
export const SEX_VALUES = ["female", "male", "intersex", "not_specified"];
export const CORE_NOTE_FIELDS = [
  "reason",
  "precautions",
  "history",
  "exam",
  "diagnosis",
  "goals",
];
export const ADDITIONAL_NOTE_FIELDS = [
  "treatment_plan",
  "discharge_date",
  "discharge_summary",
];
export const NOTE_FIELDS = [...CORE_NOTE_FIELDS, ...ADDITIONAL_NOTE_FIELDS];
export const noteLimit = (field) =>
  ["history", "exam", "treatment_plan"].includes(field)
    ? 8000
    : ["precautions", "discharge_summary"].includes(field)
      ? 4000
      : field === "discharge_date"
        ? 10
        : 2000;
export function validClinicalDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith("0000"))
    return false;
  const date = new Date(value + "T00:00:00Z"),
    today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  return (
    Number.isFinite(+date) &&
    date.toISOString().slice(0, 10) === value &&
    value <= today
  );
}
const text = (value) => value.trim().replace(/\s+/gu, " ");
export function normalizeIdentity(value, requireNames = true) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !IDENTITY_FIELDS.includes(k))
  )
    throw new Error("Identificación no válida");
  const result = {};
  for (const field of IDENTITY_FIELDS) {
    if (!CORE_IDENTITY_FIELDS.includes(field) && !Object.hasOwn(value, field))
      continue;
    const raw = Object.hasOwn(value, field) ? value[field] : "";
    if (typeof raw !== "string" || /[\u0000-\u001f\u007f-\u009f]/u.test(raw))
      throw new Error("La identificación requiere texto");
    let v = text(raw);
    if (field === "dni")
      v = v.replace(/[ -]/gu, "").replace(/[a-z]/gu, (c) => c.toUpperCase());
    if (
      ["given_name", "family_name"].includes(field) &&
      ([...v].length > 80 || (requireNames && !v))
    )
      throw new Error("Revisa nombre y apellidos");
    if (field === "birth_date" && v) {
      const date = new Date(v + "T00:00:00Z");
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "Europe/Madrid",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        })
          .formatToParts(new Date())
          .map((p) => [p.type, p.value]),
      );
      const localDay = `${parts.year}-${parts.month}-${parts.day}`;
      if (
        !/^\d{4}-\d{2}-\d{2}$/u.test(v) ||
        !Number.isFinite(+date) ||
        date.toISOString().slice(0, 10) !== v ||
        v > localDay ||
        v.startsWith("0000")
      )
        throw new Error("Fecha de nacimiento no válida");
    }
    if (
      field === "phone" &&
      ([...v].length > 32 ||
        (v &&
          (!/^[+0-9 ()/.-]+$/u.test(v) ||
            !/^\+?[0-9]{6,15}$/u.test(v.replace(/[ ()/.-]/gu, "")))))
    )
      throw new Error("Teléfono no válido");
    if (
      field === "email" &&
      ([...v].length > 254 || (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(v)))
    )
      throw new Error("Correo no válido");
    if (field === "address" && [...v].length > 500)
      throw new Error("El domicilio admite hasta 500 caracteres");
    if (field === "dni" && v && !/^[A-Z0-9]{3,20}$/u.test(v))
      throw new Error("Revisa el DNI/NIE: usa entre 3 y 20 letras o números");
    if (field === "sex" && v && !SEX_VALUES.includes(v))
      throw new Error("Revisa el sexo registrado");
    result[field] = v;
  }
  return result;
}
export function validateClinicalPatient(value) {
  const keys = [
    "record_type",
    "name",
    ...CORE_IDENTITY_FIELDS,
    ...OPTIONAL_IDENTITY_FIELDS.filter((k) => value && Object.hasOwn(value, k)),
    ...CORE_NOTE_FIELDS,
    ...ADDITIONAL_NOTE_FIELDS.filter((k) => value && Object.hasOwn(value, k)),
  ];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    value.record_type !== "clinical-patient-v1"
  )
    throw new Error("Ficha clínica no válida");
  const identity = normalizeIdentity(
    Object.fromEntries(
      IDENTITY_FIELDS.filter((k) => Object.hasOwn(value, k)).map((k) => [
        k,
        value[k],
      ]),
    ),
  );
  if (
    IDENTITY_FIELDS.some((k) => identity[k] !== value[k]) ||
    value.name !== `${identity.given_name} ${identity.family_name}`
  )
    throw new Error("Identificación no canónica");
  for (const field of NOTE_FIELDS) {
    if (ADDITIONAL_NOTE_FIELDS.includes(field) && !Object.hasOwn(value, field))
      continue;
    const max = noteLimit(field);
    if (typeof value[field] !== "string" || [...value[field]].length > max)
      throw new Error("Campo clínico no válido");
    if (
      field === "discharge_date" &&
      value[field] &&
      (!validClinicalDay(value[field]) ||
        (value.birth_date && value[field] < value.birth_date))
    )
      throw new Error("Fecha de alta no válida");
  }
  return value;
}
