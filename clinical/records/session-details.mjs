const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join("|") === [...keys].sort().join("|");
const text = (value, max) =>
  typeof value === "string" && [...value].length <= max;
export const emptySessionDetails = () => ({
  incidents: "",
  epi: { area: "", parameters: "", needles: null },
  dry_needling: { area: "", parameters: "", needles: null },
});
export function readSessionDetails(value, withAuthor = true) {
  if (
    !exact(value, [
      "incidents",
      "epi",
      "dry_needling",
      ...(withAuthor ? ["author"] : []),
    ]) ||
    !text(value.incidents, 4000)
  )
    throw new Error("Revisa las incidencias de la sesión");
  for (const name of ["epi", "dry_needling"]) {
    const technique = value[name];
    if (
      !exact(technique, ["area", "parameters", "needles"]) ||
      !text(technique.area, 2000) ||
      !text(technique.parameters, 2000) ||
      (technique.needles !== null &&
        (!Number.isInteger(technique.needles) ||
          technique.needles < 0 ||
          technique.needles > 1000))
    )
      throw new Error("Revisa zona, parámetros y número de agujas");
  }
  if (
    withAuthor &&
    (!exact(value.author, ["name", "registration"]) ||
      !text(value.author.name, 180) ||
      !text(value.author.registration, 40))
  )
    throw new Error("Identificación del profesional no válida");
  return value;
}
export function needleCount(value) {
  if (value === "") return null;
  if (!/^\d{1,4}$/u.test(String(value)) || Number(value) > 1000)
    throw new Error("El número de agujas debe ser un entero entre 0 y 1000");
  return Number(value);
}
