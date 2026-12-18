import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import pg from "pg";
import { connect } from "../src/lib/server/db.ts";
import { featuredUids, planMigration } from "../scripts/migration-plan.ts";
import { readFromDir, reworkReferenced } from "../scripts/migration-read.ts";
import { verify } from "../scripts/migration-write.ts";

// The whole migration script on made-up Firebase data
// (tests/fixtures/firebase), into a Postgres of its own: as the operator
// would run it at the cutover, a dry run first, then again on a database
// that is not empty.

const server = "postgres://profile_cloud:profile_cloud@localhost:5435";
const database = "profile_cloud_test_migration";
const imageBase = "https://profile-cloud.intech.studio/v1/images";

async function query(sql: string, db = "profile_cloud") {
  const client = new pg.Client(`${server}/${db}`);
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}
const admin = (sql: string) => query(sql);

before(async () => {
  await admin(`drop database if exists ${database}`);
  await admin(`create database ${database}`);
});

after(async () => {
  await admin(`drop database if exists ${database}`);
});

async function migrate(...extra: string[]) {
  const args = [
    "scripts/migrate-from-firebase.ts",
    "--from",
    "tests/fixtures/firebase",
    "--uid-map",
    "tests/fixtures/firebase/uid-map.json",
    "--database",
    `${server}/${database}`,
    ...extra,
  ];
  try {
    const { stdout } = await promisify(execFile)(process.execPath, args);
    return { code: 0, output: stdout };
  } catch (e) {
    const { code, stdout, stderr } = e as {
      code: number;
      stdout: string;
      stderr: string;
    };
    return { code, output: stdout + stderr };
  }
}

test("a dry run writes nothing; a committed run copies everything into an empty database and passes its own verify step, which catches a changed payload and a missing index row; a second run needs --reset", async () => {
  const dry = await migrate();
  assert.equal(dry.code, 0, dry.output);
  assert.match(dry.output, /Mode: dry run/);
  const tables = await query(
    `select count(*)::int as n from pg_tables where schemaname = 'public'`,
    database,
  );
  assert.equal(tables[0].n, 0, "the dry run touched the database");

  const first = await migrate("--commit");
  assert.equal(first.code, 0, first.output);
  assert.match(
    first.output,
    /Mode: commit into localhost:5435\/profile_cloud_test_migration/,
  );
  assert.match(first.output, /Configs to write: 8/);
  assert.match(first.output, /Verify: passed/);

  const again = await migrate("--commit");
  assert.equal(again.code, 2, again.output);
  assert.match(again.output, /The database is not empty/);

  // Damage what was written, and verify against the same plan.
  const source = await readFromDir("tests/fixtures/firebase");
  const plan = planMigration(
    source.data,
    JSON.parse(readFileSync("tests/fixtures/firebase/uid-map.json", "utf8")),
    featuredUids(
      JSON.parse(readFileSync("scripts/featured-uids.json", "utf8")),
    ),
    await reworkReferenced(source),
    { provider: "oidc.keycloak", legacyProvider: "oidc.is-auth", imageBase },
  );
  const [one, other] = plan.configs;
  await query(
    `update editor_configs set payload = '[]' where id = '${one.id}'`,
    database,
  );
  await query(
    `delete from editor_config_index where id = '${other.id}'`,
    database,
  );
  const db = connect(`${server}/${database}`);
  try {
    const failed = (await verify(db, plan, { imageBase }))
      .filter((c) => !c.ok)
      .map((c) => c.name);
    assert.deepEqual(failed, [
      "one index row per config, as indexRow() makes it",
      "config checksum, every column",
    ]);
  } finally {
    await db.$client.end();
  }

  const reset = await migrate("--commit", "--reset");
  assert.equal(reset.code, 0, reset.output);
  assert.match(reset.output, /Verify: passed/);
});
