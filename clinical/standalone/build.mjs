import { spawnSync } from "node:child_process";
import { readFile, writeFile, mkdir, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLIC_ASSET_NAMES } from "../records/public-assets.mjs";
import { buildRecoveryAccess } from "../recovery/build-access.mjs";

// The configuration file holds only origins and publishable keys, never clinical data.
export async function buildStandalone(config) {
  const builder = fileURLToPath(
    new URL("../access/build.mjs", import.meta.url),
  );
  const output = new URL("../standalone-dist/", import.meta.url);
  const recoveryOutput = new URL(
    "../standalone-recovery-dist/",
    import.meta.url,
  );
  const env = {
    ...process.env,
    MLREHAB_PRIVATE_CONFIG_MODE: "remote",
    MLREHAB_ACCESS_ORIGIN: config.origin,
    MLREHAB_SUPABASE_URL: config.url,
    MLREHAB_SUPABASE_PUBLISHABLE_KEY: config.publishableKey,
  };
  const built = spawnSync(process.execPath, [builder], {
    env,
    encoding: "utf8",
  });
  if (built.status !== 0)
    throw new Error(
      "No se pudo compilar el acceso independiente: " + built.stderr,
    );
  if (config.recovery) {
    await rm(recoveryOutput, { recursive: true, force: true });
    await buildRecoveryAccess(builder, fileURLToPath(recoveryOutput), {
      ...env,
      MLREHAB_SUPABASE_URL: config.recovery.url,
      MLREHAB_SUPABASE_PUBLISHABLE_KEY: config.recovery.publishableKey,
    });
    const target = new URL("recovery/", output);
    await mkdir(target, { recursive: true });
    for (const name of PUBLIC_ASSET_NAMES.filter((name) => name !== "_headers"))
      await copyFile(new URL(name, recoveryOutput), new URL(name, target));
    // Both HTML entries keep a stricter per-project meta CSP. Avoid overlapping
    // _headers rules, which Cloudflare combines rather than replacing.
    const headers = await readFile(new URL("_headers", output), "utf8");
    await writeFile(
      new URL("_headers", output),
      headers.replace(
        `connect-src 'self' ${config.url};`,
        `connect-src 'self' ${config.url} ${config.recovery.url};`,
      ),
    );
  }
  return output;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const output = await buildStandalone(config);
  console.log(
    "Instalación pública preparada en " +
      fileURLToPath(output) +
      " (sin publicar).",
  );
}
