import { build } from "esbuild";
import { readFile, writeFile, mkdir, copyFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { buildConsents } from "./build-consents.mjs";
import { buildPatientInformation } from "./build-patient-information.mjs";
import { INVOICE_FONT_FILES } from "../records/invoice-fonts.mjs";

const origin = process.env.MLREHAB_ACCESS_ORIGIN;
const url = process.env.MLREHAB_SUPABASE_URL;
const key = process.env.MLREHAB_SUPABASE_PUBLISHABLE_KEY;
const configMode = process.env.MLREHAB_PRIVATE_CONFIG_MODE ?? "bundled";
if (!["bundled", "remote"].includes(configMode))
  throw new Error("El modo de configuración debe ser bundled o remote.");
const remote = configMode === "remote";
const local = origin === "http://127.0.0.1:4180";
const clinicianName = remote
  ? ""
  : (process.env.MLREHAB_CLINICIAN_NAME ??
    (local ? "Profesional de prueba" : ""));
const clinicianRegistration = remote
  ? ""
  : (process.env.MLREHAB_CLINICIAN_REGISTRATION ?? (local ? "FICT-123" : ""));
if (
  !remote &&
  (!clinicianName.trim() ||
    clinicianName !== clinicianName.trim() ||
    [...clinicianName].length > 180 ||
    !clinicianRegistration.trim() ||
    clinicianRegistration !== clinicianRegistration.trim() ||
    [...clinicianRegistration].length > 40 ||
    /[\u0000-\u001f\u007f]/.test(clinicianName + clinicianRegistration))
)
  throw new Error(
    "Configura el nombre del fisioterapeuta y su número de colegiado antes de compilar.",
  );
if (
  !origin ||
  (!local &&
    (!origin.startsWith("https://") || new URL(origin).origin !== origin))
)
  throw new Error(
    "Define MLREHAB_ACCESS_ORIGIN con un origen HTTPS exacto (o localhost de pruebas).",
  );
// Never share a storage/security origin with the demo, even under a different path.
if (new URL(origin).hostname === "mlrehab-manager.github.io")
  throw new Error("El acceso requiere un origen separado de la demo.");
if (!url || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url))
  throw new Error("Falta una URL de proyecto Supabase válida.");
if (!key?.startsWith("sb_publishable_"))
  throw new Error("Usa exclusivamente una clave publicable moderna.");

const out = new URL(
  remote ? "../standalone-dist/" : "../access-dist/",
  import.meta.url,
);
// A public build always starts empty, including after a previous bundled/private build.
if (remote) await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [new URL("./access.js", import.meta.url).pathname],
  outfile: new URL("access.js", out).pathname,
  bundle: true,
  format: "esm",
  minify: true,
  sourcemap: false,
  plugins: [
    {
      name: "canonical-exercise-catalog",
      setup(bundler) {
        bundler.onResolve({ filter: /^mlrehab:exercise-catalog$/ }, () => ({
          path: "catalog",
          namespace: "mlrehab-catalog",
        }));
        bundler.onLoad(
          { filter: /.*/, namespace: "mlrehab-catalog" },
          async () => {
            // Main checkout and the private hosting checkout keep the same source file.
            let contents;
            for (const relative of [
              "../../assets/exercise-catalog.js",
              "../assets/exercise-catalog.js",
            ]) {
              try {
                contents = await readFile(
                  new URL(relative, import.meta.url),
                  "utf8",
                );
                break;
              } catch (error) {
                if (error.code !== "ENOENT") throw error;
              }
            }
            if (!contents)
              throw new Error("Falta el catálogo de ejercicios de referencia.");
            return {
              contents: contents + "\nexport { BUILTIN_EXERCISES };",
              loader: "js",
            };
          },
        );
      },
    },
  ],
  define: {
    REMOTE_PRACTICE_CONFIGURATION: JSON.stringify(remote),
    FIXED_CLINICIAN_NAME: JSON.stringify(clinicianName),
    FIXED_CLINICIAN_REGISTRATION: JSON.stringify(clinicianRegistration),
    ACCESS_ORIGIN: JSON.stringify(origin),
    SUPABASE_URL: JSON.stringify(url),
    SUPABASE_KEY: JSON.stringify(key),
  },
});
const csp = `default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self' ${url}; base-uri 'none'; form-action 'none'; object-src 'none'`;
let html = (
  await readFile(new URL("./index.html", import.meta.url), "utf8")
).replace("__CSP__", csp);
if (remote) {
  html = html.replace(
    /Entra con tu cuenta y tu autenticador\.\s+Utiliza datos ficticios\s+mientras sigamos en pruebas\./,
    "Entra con tu cuenta de MLREHAB y tu autenticador.",
  );
  const { PRIVATE_DOCUMENTS } =
    await import("../records/practice-configuration.mjs");
  for (const name of Object.keys(PRIVATE_DOCUMENTS))
    html = html.replaceAll(
      `href="./${name}"`,
      `href="#" data-private-document="${name}"`,
    );
}
await writeFile(new URL("index.html", out), html);
await copyFile(
  new URL("./access.css", import.meta.url),
  new URL("access.css", out),
);
for (const name of [
  "private.webmanifest",
  "app-icon.png",
  ...(remote
    ? []
    : ["backup-guide.txt", "storage-guide.txt", "privacy-kit.txt"]),
])
  await copyFile(new URL(`./${name}`, import.meta.url), new URL(name, out));
if (!remote) {
  await buildConsents(out, { local });
  await buildPatientInformation(out, { local });
}
await copyFile(
  createRequire(import.meta.url).resolve("pdfjs-dist/build/pdf.worker.min.mjs"),
  new URL("pdf.worker.min.mjs", out),
);
for (const name of ["NotoSans-Regular.ttf", "FONT-LICENSE.txt"])
  await copyFile(
    new URL(`./consent-assets/${name}`, import.meta.url),
    new URL(name, out),
  );
for (const name of Object.values(INVOICE_FONT_FILES))
  await copyFile(
    new URL(`./invoice-assets/${name}`, import.meta.url),
    new URL(name, out),
  );
await writeFile(
  new URL("FONT-LICENSE.txt", out),
  (await readFile(
    new URL("./consent-assets/FONT-LICENSE.txt", import.meta.url),
    "utf8",
  )) +
    "\n\n--- Liberation invoice fonts ---\n\n" +
    (await readFile(
      new URL("./invoice-assets/FONT-LICENSE.txt", import.meta.url),
      "utf8",
    )),
);
// Hosting must actually serve these HTTP headers; the meta CSP cannot prevent framing.
await writeFile(
  new URL("_headers", out),
  `/*\n  Content-Security-Policy: ${csp}; frame-ancestors 'none'\n  Cache-Control: no-store\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Strict-Transport-Security: max-age=31536000\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n`,
);
console.log(
  `Pantalla de acceso preparada en clinical/${remote ? "standalone-dist" : "access-dist"} (sin publicar).`,
);
