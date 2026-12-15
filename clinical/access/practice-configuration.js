import { ensure, readModel, hash, toBase64 } from "../records/consents.mjs";
import {
  PRIVATE_DOCUMENTS,
  PRACTICE_LIMIT,
  readPracticeConfiguration,
  privateDocumentBytes,
  readPracticeProfile,
} from "../records/practice-configuration.mjs";
export const remotePractice =
  typeof REMOTE_PRACTICE_CONFIGURATION !== "undefined" &&
  REMOTE_PRACTICE_CONFIGURATION;
let configurationEpoch = 0;
const $ = (id) => document.getElementById(id);
export function clearPracticeConfiguration() {
  configurationEpoch++;
  if ($("practice-file")) $("practice-file").value = "";
  if ($("practice-result")) $("practice-result").textContent = "";
}
export async function practicePart(client, part) {
  const { data, error } = await client.rpc("clinical_configuration_get", {
    p_part: part,
  });
  if (error)
    throw Object.assign(
      new Error(
        "No se pudo cargar la configuración privada. Instálala desde Acceso si todavía no lo has hecho.",
      ),
      { code: error.code },
    );
  ensure(
    data &&
      Number.isInteger(data.revision) &&
      data.revision > 0 &&
      Object.hasOwn(data, "value"),
  );
  return data;
}
export async function consentCatalog(client) {
  if (remotePractice) {
    const data = await practicePart(client, "catalog");
    ensure(Array.isArray(data.value) && data.value.length === 6);
    return data.value.map((entry) => ({
      ...entry,
      configuration_revision: data.revision,
    }));
  }
  const response = await fetch(
    new URL("./consent-models.json", location.href),
    { cache: "no-store" },
  );
  ensure(response.ok);
  return response.json();
}
export async function consentSource(client, entry) {
  if (!remotePractice) {
    const response = await fetch(new URL(entry.url, location.href), {
      cache: "no-store",
    });
    ensure(response.ok);
    const bytes = new Uint8Array(await response.arrayBuffer());
    ensure((await hash(bytes)) === entry.pdf_sha256);
    const { url, ...meta } = entry;
    const model = JSON.stringify({
      format: "mlrehab-consent-model",
      ...meta,
      pdf_base64: toBase64(bytes),
    });
    readModel(model);
    return {
      model,
      profile: {
        name: FIXED_CLINICIAN_NAME,
        registration: FIXED_CLINICIAN_REGISTRATION,
      },
    };
  }
  const [profile, document] = await Promise.all([
    practicePart(client, "profile"),
    practicePart(client, "model:" + entry.key),
  ]);
  ensure(
    profile.revision === entry.configuration_revision &&
      document.revision === entry.configuration_revision,
  );
  const model = readModel(document.value);
  ensure(
    model.key === entry.key &&
      model.version === entry.version &&
      model.pdf_sha256 === entry.pdf_sha256,
  );
  return { model: document.value, profile: readPracticeProfile(profile.value) };
}
function download(bytes, mime, filename) {
  const link = document.createElement("a"),
    url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function installPracticeConfiguration({
  client,
  run,
  isAuthorized,
  message,
}) {
  const panel = $("practice-configuration");
  panel.hidden = !remotePractice;
  if (!remotePractice) return;
  const result = (value) => {
    $("practice-result").textContent = value;
  };
  $("practice-load").addEventListener("click", () =>
    run(async (current) => {
      if (!isAuthorized()) return;
      const { data, error } = await client.rpc("clinical_configuration_status");
      if (!current()) return;
      result(
        error
          ? "No se pudo consultar la configuración."
          : data?.ready
            ? `Configuración privada instalada · Revisión ${data.revision}`
            : "Falta instalar el archivo privado de configuración de la consulta.",
      );
    }),
  );
  $("practice-import").addEventListener("submit", (event) => {
    event.preventDefault();
    const file = $("practice-file").files[0],
      e = configurationEpoch;
    if (!file || file.size > PRACTICE_LIMIT) {
      result("Selecciona un archivo de configuración válido, de hasta 16 MiB.");
      return;
    }
    run(async (current) => {
      if (!isAuthorized()) return;
      $("practice-fields").disabled = true;
      try {
        const text = await file.text();
        await readPracticeConfiguration(text);
        if (
          !current() ||
          e !== configurationEpoch ||
          $("practice-file").files[0] !== file
        )
          return;
        const before = await client.rpc("clinical_configuration_status");
        if (!current() || e !== configurationEpoch) return;
        if (before.error) throw before.error;
        const saved = await client.rpc("clinical_configuration_save", {
          p_expected_revision: before.data.revision,
          p_payload_json: text,
        });
        if (!current() || e !== configurationEpoch) return;
        if (saved.error) throw saved.error;
        ensure(
          saved.data?.ready === true && Number.isInteger(saved.data.revision),
        );
        $("practice-file").value = "";
        result(
          `Configuración privada instalada · 6 modelos · Revisión ${saved.data.revision}`,
        );
        message(
          "Configuración de la consulta guardada. Se conservan las fichas y documentos ya firmados.",
        );
      } catch (error) {
        if (current() && e === configurationEpoch)
          result(
            error.code === "40001"
              ? "La configuración cambió. Consulta su estado antes de reintentar."
              : "No se ha podido confirmar la instalación. Comprueba el archivo y consulta el estado antes de reintentar. Usa aquí la configuración de consulta; las copias clínicas se comprueban en Copias.",
          );
      } finally {
        $("practice-fields").disabled = false;
      }
    });
  });
  $("practice-export").addEventListener("click", () =>
    run(async (current) => {
      if (!isAuthorized()) return;
      const e = configurationEpoch;
      try {
        const { value } = await practicePart(client, "bundle");
        await readPracticeConfiguration(value);
        if (!current() || e !== configurationEpoch) return;
        download(
          new TextEncoder().encode(value),
          "application/json",
          `MLREHAB-configuracion-privada-${new Date().toISOString().slice(0, 10)}.json`,
        );
        result(
          "Configuración privada descargada. Consérvala aparte de las copias clínicas.",
        );
      } catch {
        if (current() && e === configurationEpoch)
          result(
            "No se pudo descargar la configuración. Comprueba que esté instalada.",
          );
      }
    }),
  );
  for (const link of document.querySelectorAll("[data-private-document]"))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const name = link.dataset.privateDocument;
      if (!Object.hasOwn(PRIVATE_DOCUMENTS, name)) return;
      run(async (current) => {
        if (!isAuthorized()) return;
        const e = configurationEpoch;
        try {
          const { value } = await practicePart(client, "document:" + name);
          const bytes = await privateDocumentBytes(name, value);
          if (current() && e === configurationEpoch)
            download(bytes, PRIVATE_DOCUMENTS[name], "MLREHAB-" + name);
        } catch {
          if (current() && e === configurationEpoch)
            message(
              "No se pudo descargar el documento. Revisa la configuración privada de la consulta en Acceso.",
            );
        }
      });
    });
}
