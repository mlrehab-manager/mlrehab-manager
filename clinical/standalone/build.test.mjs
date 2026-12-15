import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { buildStandalone } from "./build.mjs";
import { PUBLIC_ASSET_NAMES } from "../records/public-assets.mjs";
import { PRIVATE_DOCUMENTS } from "../records/practice-configuration.mjs";

test("the public build cleans stale private assets, omits profile/masters and keeps each backend CSP separate", async () => {
  const directory = new URL("../standalone-dist/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(
    new URL("consent-models.json", directory),
    "PRIVATE-STALE-MASTER",
  );
  const output = await buildStandalone({
    origin: "https://clinic.example.invalid",
    url: "https://synthetic.supabase.co",
    publishableKey: "sb_publishable_synthetic",
    recovery: {
      url: "https://wtlwhokxgskktjcqqtzn.supabase.co",
      publishableKey: "sb_publishable_synthetic_recovery",
    },
  });
  assert.deepEqual(
    (await readdir(output)).sort(),
    [...PUBLIC_ASSET_NAMES, "recovery"].sort(),
  );
  const recovery = new URL("recovery/", output);
  assert.deepEqual(
    (await readdir(recovery)).sort(),
    PUBLIC_ASSET_NAMES.filter((name) => name !== "_headers").sort(),
  );
  const html = await readFile(new URL("index.html", output), "utf8");
  const recoveryHtml = await readFile(new URL("index.html", recovery), "utf8");
  assert.ok(html.includes("connect-src 'self' https://synthetic.supabase.co;"));
  assert.ok(!html.includes("wtlwhokxgskktjcqqtzn"));
  assert.ok(
    recoveryHtml.includes(
      "connect-src 'self' https://wtlwhokxgskktjcqqtzn.supabase.co;",
    ),
  );
  assert.ok(!recoveryHtml.includes("https://synthetic.supabase.co"));
  for (const name of Object.keys(PRIVATE_DOCUMENTS)) {
    assert.ok(html.includes(`data-private-document="${name}"`));
    assert.ok(!html.includes(`href="./${name}"`));
  }
  for (const folder of [output, recovery])
    for (const name of PUBLIC_ASSET_NAMES.filter(
      (name) => name !== "_headers",
    )) {
      const body = await readFile(new URL(name, folder));
      for (const forbidden of [
        "PRIVATE-STALE-MASTER",
        "Profesional de prueba",
        "consulta@example.invalid",
        "chatgpt.site",
      ])
        assert.ok(
          !body.includes(Buffer.from(forbidden)),
          name + " leaked " + forbidden,
        );
    }
  const headers = await readFile(new URL("_headers", output), "utf8");
  assert.equal((headers.match(/Content-Security-Policy:/g) ?? []).length, 1);
  assert.ok(headers.includes("frame-ancestors 'none'"));
  assert.ok(headers.includes("Cache-Control: no-store"));
  await assert.rejects(
    () =>
      buildStandalone({
        origin: "https://mlrehab-manager.github.io",
        url: "https://synthetic.supabase.co",
        publishableKey: "sb_publishable_synthetic",
      }),
    /origen separado/,
  );
});
