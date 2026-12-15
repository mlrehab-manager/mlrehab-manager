import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { buildConsents } from "../access/build-consents.mjs";
import { buildPatientInformation } from "../access/build-patient-information.mjs";
import {
  PRACTICE_FORMAT,
  PRIVATE_DOCUMENTS,
  readPracticeConfiguration,
} from "../records/practice-configuration.mjs";

// One-time, private handoff. This file must never be included in the public ZIP.
export async function prepareConfiguration(privateRoot, destination) {
  const root = pathToFileURL(resolve(privateRoot) + "/");
  const profile = JSON.parse(
    await readFile(new URL("privacy-profile.json", root), "utf8"),
  );
  const reviews = await readFile(new URL("consent-reviews.json", root), "utf8");
  const dir = await mkdtemp(join(tmpdir(), "mlrehab-private-config-"));
  const out = pathToFileURL(dir + "/");
  try {
    await buildConsents(out, {
      models: fileURLToPath(new URL("consent-models/", root)),
      reviews,
    });
    const providerGuide = await readFile(
      new URL("./provider-review.txt", import.meta.url),
      "utf8",
    );
    const source = (
      await readFile(
        new URL("../access/patient-information.txt", import.meta.url),
        "utf8",
      )
    ).replace(
      "los servicios necesarios para el alojamiento y acceso privado a MLREHAB",
      "Cloudflare para alojar la interfaz de MLREHAB, cuyo acceso a datos se protege con la cuenta del profesional",
    );
    await buildPatientInformation(out, { profile, source, providerGuide });
    const catalog = JSON.parse(
      await readFile(new URL("consent-models.json", out), "utf8"),
    );
    const models = [];
    for (const entry of catalog) {
      const { url, ...meta } = entry;
      const bytes = await readFile(new URL(url, out));
      models.push(
        JSON.stringify({
          format: "mlrehab-consent-model",
          ...meta,
          pdf_base64: bytes.toString("base64"),
        }),
      );
    }
    const documents = {};
    for (const [name, mime] of Object.entries(PRIVATE_DOCUMENTS)) {
      let bytes;
      if (["patient-information.pdf", "provider-review.txt"].includes(name))
        bytes = await readFile(new URL(name, out));
      else if (name === "storage-guide.txt")
        bytes = await readFile(new URL("./storage-guide.txt", import.meta.url));
      else {
        let text = await readFile(
          new URL("../access/" + name, import.meta.url),
          "utf8",
        );
        if (name === "privacy-kit.txt")
          text = text
            .replace(
              "ChatGPT Sites para servir la interfaz privada",
              "Cloudflare para servir la interfaz con acceso clínico protegido por Supabase",
            )
            .replace("de Supabase y Sites", "de Supabase y Cloudflare")
            .replace(
              "Los seis modelos propios se conservan en su versión original y permiten ensayos de firma con datos ficticios. El titular ha dejado su revisión pendiente; no se habilita su firma en modo clínico hasta que exista una versión revisada.",
              "Los seis modelos propios se conservan en su versión original. Su aprobación se vincula a la huella exacta del PDF; una sustitución no hereda esa aprobación. El profesional verifica su adecuación al procedimiento y al paciente.",
            )
            .replace(
              "Sites DPA personal y condiciones de alojamiento:\nhttps://openai.com/policies/chatgpt-sites-data-processing-addendum/\nhttps://openai.com/policies/chatgpt-sites-terms/",
              "Cloudflare DPA y condiciones de alojamiento:\nhttps://www.cloudflare.com/cloudflare-customer-dpa/\nhttps://www.cloudflare.com/terms/",
            );
        if (name === "backup-guide.txt")
          text =
            text.replace(
              "El modo actual sigue siendo de pruebas.",
              "El modo autorizado se comprueba al entrar; la recuperación de ensayo sigue separada de la consulta habitual.",
            ) +
            "\nCONFIGURACIÓN DE CONSULTA\nGuarda por separado el JSON de configuración privada (perfil, modelos y guías). No contiene pacientes ni forma parte de la copia clínica cifrada. Descárgalo desde Acceso después de actualizarlo y guárdalo en tu almacenamiento protegido. Para reconstruir la app, restaura también esta configuración tras recuperar la cuenta y el esquema. Las cuentas y los autenticadores se recuperan por separado.\n";
        bytes = Buffer.from(text);
      }
      documents[name] = {
        mime,
        encoding: name.endsWith(".pdf") ? "base64" : "utf8",
        body: name.endsWith(".pdf")
          ? bytes.toString("base64")
          : bytes.toString("utf8"),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }
    const text = JSON.stringify({
      format: PRACTICE_FORMAT,
      profile,
      models,
      documents,
    });
    await readPracticeConfiguration(text);
    await writeFile(destination, text, { mode: 0o600 });
    return {
      models: models.length,
      bytes: Buffer.byteLength(text),
      sha256: createHash("sha256").update(text).digest("hex"),
    };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(
    JSON.stringify(
      await prepareConfiguration(process.argv[2], process.argv[3]),
    ),
  );
