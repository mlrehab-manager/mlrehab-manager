import { test } from "node:test";
import assert from "node:assert/strict";
import { testSource, A, B } from "../backups/test-source.mjs";
import { consentFixture } from "../backups/consent-fixture.mjs";
import { TEST_COLLECTIONS } from "../launch/snapshot.mjs";
const expected = {
  patients: 1,
  appointments: 0,
  sessions: 0,
  custom_exercises: 1,
  consents: 1,
};
async function fixture() {
  const s = await testSource();
  await s.asUser();
  const p = (
    await s.db.query(
      "select public.clinical_patient_create_test($1,$2) result",
      ["Ensayo de transición", crypto.randomUUID()],
    )
  ).rows[0].result;
  const f = await consentFixture("FICTICIO · Ensayo de transición", {
    inline: true,
  });
  await s.db.query("select public.clinical_consent_sign($1,$2,$3,$4)", [
    p.id,
    crypto.randomUUID(),
    f.model,
    f.payload,
  ]);
  await s.db.query(
    "select public.clinical_exercise_create_test($1,$2,$3::text[])",
    ["Sentadilla de transición", "isometric", ["knee"]],
  );
  await s.db.exec("reset role");
  return s;
}
async function activate(s, counts = expected) {
  return (
    await s.db.query(
      "select clinical_private.retire_tests_for_clinical_launch($1,$2::jsonb,$3) result",
      [A, JSON.stringify(counts), "Synthetic owner decision"],
    )
  ).rows[0].result;
}
test("only an administrator can retire test data and an altered scope leaves everything intact", async () => {
  const s = await fixture();
  try {
    await s.asUser();
    await assert.rejects(
      () => activate(s),
      (e) => e.code === "42501",
    );
    await s.db.exec("reset role");
    await assert.rejects(
      () => activate(s, { ...expected, patients: 0 }),
      (e) => e.code === "40001",
    );
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from clinical_private.patients",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from clinical_private.launch_test_archives",
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await s.db.close();
  }
});
test("the whole fictional dataset is preserved exactly, clinical storage starts empty and admitted clinical registration works", async () => {
  const s = await fixture();
  let target;
  try {
    const before = (
      await s.db.query(
        "select clinical_private.launch_test_snapshot($1) data",
        [A],
      )
    ).rows[0].data;
    const result = await activate(s);
    assert.equal(result.data_mode, "clinical");
    assert.equal(result.preserved_counts.consents, 1);
    const archive = (
      await s.db.query(
        "select snapshot,sha256 from clinical_private.launch_test_archives where id=$1",
        [result.archive_id],
      )
    ).rows[0];
    assert.deepEqual(archive.snapshot, before);
    assert.equal(
      (
        await s.db.query(
          "select data_mode from clinical_private.authorized_clinicians where user_id=$1",
          [A],
        )
      ).rows[0].data_mode,
      "clinical",
    );
    const after = (
      await s.db.query(
        "select clinical_private.launch_test_snapshot($1) data",
        [A],
      )
    ).rows[0].data;
    assert.ok(Object.values(after).every((v) => v.length === 0));
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from clinical_private.mode_events where clinician_id=$1",
          [A],
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from information_schema.role_table_grants where table_schema='clinical_private' and table_name='launch_test_archives' and grantee in ('anon','authenticated')",
        )
      ).rows[0].n,
      0,
    );
    await s.asUser();
    assert.equal((await s.rpc("clinical_access_check")).data_mode, "clinical");
    await assert.rejects(
      () => s.db.query("select * from clinical_private.launch_test_archives"),
      (e) => e.code === "42501",
    );
    await s.db.query("select public.clinical_patient_register($1::jsonb,$2)", [
      JSON.stringify({
        given_name: "Persona",
        family_name: "Sintética",
        birth_date: "",
        phone: "",
        email: "",
      }),
      crypto.randomUUID(),
    ]);
    target = await testSource();
    for (const key of [
      "consent_models",
      "patients",
      "patient_versions",
      "appointments",
      "appointment_versions",
      "sessions",
      "session_versions",
      "custom_exercises",
      "exercise_versions",
      "consents",
      "audit_events",
    ]) {
      const [, table] = TEST_COLLECTIONS.find((c) => c[0] === key);
      const columns = (
        await target.db.query(
          "select column_name from information_schema.columns where table_schema='clinical_private' and table_name=$1 and is_generated='NEVER' order by ordinal_position",
          [table],
        )
      ).rows
        .map((r) => '"' + r.column_name.replaceAll('"', '""') + '"')
        .join(",");
      await target.db.query(
        `insert into clinical_private.${table}(${columns}) overriding system value select ${columns} from jsonb_populate_recordset(null::clinical_private.${table},$1::jsonb)`,
        [JSON.stringify(before[key])],
      );
    }
    assert.deepEqual(
      (
        await target.db.query(
          "select clinical_private.launch_test_snapshot($1) data",
          [A],
        )
      ).rows[0].data,
      before,
    );
  } finally {
    await s.db.close();
    await target?.db.close();
  }
});
test("a missing mode-event audit rolls back archive creation, retirement and activation", async () => {
  const s = await fixture();
  try {
    await s.db.exec(
      "alter table clinical_private.mode_events add constraint reject_test_launch check(next_mode<>'clinical') not valid",
    );
    await assert.rejects(
      () => activate(s),
      (e) => e.code === "23514",
    );
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from clinical_private.launch_test_archives",
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (
        await s.db.query(
          "select count(*)::int n from clinical_private.patients",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await s.db.query(
          "select data_mode from clinical_private.authorized_clinicians where user_id=$1",
          [A],
        )
      ).rows[0].data_mode,
      "test",
    );
  } finally {
    await s.db.close();
  }
});
