import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { testSource, A, B, SA, SB } from "../backups/test-source.mjs";
import { configurationFixture } from "./configuration-fixture.mjs";
import { readPracticeConfiguration } from "../records/practice-configuration.mjs";
let s, config, payload;
before(async () => {
  s = await testSource();
  config = await configurationFixture();
  payload = JSON.stringify(config);
});
after(async () => s?.db.close());
beforeEach(async () => {
  await s.db.exec(
    "reset role;truncate clinical_private.practice_configurations,clinical_private.practice_configuration_events;update clinical_private.authorized_clinicians set enabled=true",
  );
});
async function save(value = payload, revision = null, source = s) {
  return (
    await source.db.query(
      "select public.clinical_configuration_save($1,$2) result",
      [revision, value],
    )
  ).rows[0].result;
}
async function get(part, source = s) {
  return (
    await source.db.query(
      "select public.clinical_configuration_get($1) result",
      [part],
    )
  ).rows[0].result;
}
test("private configuration endpoints require an admitted live MFA session before touching payloads", async () => {
  for (const [actor, aal, session, role] of [
    ["", "aal2", SA, "anon"],
    [A, "aal1", SA, "authenticated"],
    [A, "aal2", SB, "authenticated"],
  ]) {
    await s.asUser(actor, aal, session, role);
    for (const query of [
      () => save("not json"),
      () => get("profile"),
      () => s.rpc("clinical_configuration_status"),
    ])
      await assert.rejects(query, (e) => e.code === "42501");
  }
  await s.db.exec(
    "reset role;update clinical_private.authorized_clinicians set enabled=false",
  );
  await s.asUser();
  await assert.rejects(
    () => save(),
    (e) => e.code === "42501",
  );
});
test("a private configuration remains owner scoped and returns metadata without exposing master PDFs in the catalog", async () => {
  await s.asUser();
  assert.equal((await s.rpc("clinical_configuration_status")).ready, false);
  assert.equal((await save()).revision, 1);
  const catalog = await get("catalog");
  assert.equal(catalog.value.length, 6);
  assert.ok(
    catalog.value.every(
      (m) => !Object.hasOwn(m, "pdf_base64") && !Object.hasOwn(m, "layout"),
    ),
  );
  assert.deepEqual((await get("profile")).value, config.profile);
  assert.equal((await get("model:antropometria")).value, config.models[0]);
  assert.equal(
    (await get("document:privacy-kit.txt")).value.body,
    config.documents["privacy-kit.txt"].body,
  );
  assert.equal((await get("bundle")).value, payload);
  await s.asUser(B);
  assert.equal((await s.rpc("clinical_configuration_status")).ready, false);
  await assert.rejects(
    () => get("profile"),
    (e) => e.code === "22023",
  );
  await assert.rejects(
    () => get("model:../../secret"),
    (e) => e.code === "22023",
  );
});
test("save is atomic, retry safe and revision aware without modifying patient collections", async () => {
  await s.asUser();
  const first = await save();
  assert.deepEqual(await save(), first);
  const next = structuredClone(config);
  next.profile.name = "Profesional de prueba actualizado";
  assert.equal((await save(JSON.stringify(next), 1)).revision, 2);
  await assert.rejects(
    () => save(payload, 1),
    (e) => e.code === "40001",
  );
  assert.equal((await get("profile")).value.name, next.profile.name);
  await s.db.exec("reset role");
  for (const table of [
    "patients",
    "appointments",
    "clinical_sessions",
    "consents",
    "consent_models",
  ])
    assert.equal(
      (
        await s.db.query(
          `select count(*)::int n from clinical_private.${table}`,
        )
      ).rows[0].n,
      0,
    );
});
test("missing entries, replaced PDF bytes and invalid document hashes fail before replacing existing configuration", async () => {
  await s.asUser();
  await save();
  const altered = [];
  const missing = structuredClone(config);
  missing.models.pop();
  altered.push(missing);
  const duplicate = structuredClone(config);
  duplicate.models[1] = duplicate.models[0];
  altered.push(duplicate);
  const bad = structuredClone(config);
  bad.documents["privacy-kit.txt"].body += " alterado";
  altered.push(bad);
  const extra = structuredClone(config);
  extra.profile.secret = "SYNTHETIC";
  altered.push(extra);
  for (const value of altered) {
    await assert.rejects(
      () => save(JSON.stringify(value), 1),
      (e) => e.code === "22023",
    );
    await assert.rejects(() =>
      readPracticeConfiguration(JSON.stringify(value)),
    );
  }
  assert.equal((await get("bundle")).value, payload);
});
test("an audit failure rolls back configuration writes and client table access stays denied", async () => {
  await s.db.exec(
    "alter table clinical_private.practice_configuration_events add constraint reject_write check(action<>'configuration.write') not valid",
  );
  try {
    await s.asUser();
    await assert.rejects(
      () => save(),
      (e) => e.code === "23514",
    );
  } finally {
    await s.db.exec(
      "reset role;alter table clinical_private.practice_configuration_events drop constraint reject_write",
    );
  }
  assert.equal(
    (
      await s.db.query(
        "select count(*)::int n from clinical_private.practice_configurations",
      )
    ).rows[0].n,
    0,
  );
  await s.asUser();
  for (const table of [
    "practice_configurations",
    "practice_configuration_events",
  ])
    await assert.rejects(
      () => s.db.query(`select * from clinical_private.${table}`),
      (e) => e.code === "42501",
    );
});
test("operational configuration is exported separately and never appears in clinical portable snapshots", async () => {
  await s.asUser();
  await save();
  const exported = await s.rpc("clinical_backup_export_test");
  assert.ok(!JSON.stringify(exported).includes("Calle ficticia"));
  assert.ok(!Object.hasOwn(exported, "practice_configurations"));
  assert.equal((await get("bundle")).value, payload);
});
test("shared configuration validation checks original model and document integrity", async () => {
  assert.deepEqual(await readPracticeConfiguration(payload), config);
  const bad = structuredClone(config),
    model = JSON.parse(bad.models[0]);
  model.pdf_sha256 = "a".repeat(64);
  bad.models[0] = JSON.stringify(model);
  await assert.rejects(() => readPracticeConfiguration(JSON.stringify(bad)));
  await s.asUser();
  await assert.rejects(
    () => save(JSON.stringify(bad)),
    (e) => e.code === "22023",
  );
});
test("clinical mode accepts only reviewed owner originals and preserves the previous configuration on refusal", async () => {
  const clinical = await testSource();
  try {
    await clinical.db.exec(
      "update clinical_private.authorized_clinicians set data_mode='clinical',approval_reference='synthetic only'",
    );
    await clinical.asUser();
    await assert.rejects(
      () => save(payload, null, clinical),
      (e) => e.code === "22023",
    );
    const reviewed = JSON.stringify(
      await configurationFixture({ reviewed: true }),
    );
    assert.equal((await save(reviewed, null, clinical)).revision, 1);
    await assert.rejects(
      () => save(payload, 1, clinical),
      (e) => e.code === "22023",
    );
    assert.equal((await get("bundle", clinical)).value, reviewed);
  } finally {
    await clinical.db.close();
  }
});
