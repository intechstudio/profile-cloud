import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { cp, mkdtemp, readdir, readFile, unlink } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { connect } from "../src/lib/server/db.ts";
import { featuredUids, planMigration } from "../scripts/migration-plan.ts";
import { readFromDir, reworkReferenced } from "../scripts/migration-read.ts";
import { verify } from "../scripts/migration-write.ts";

// The whole migration script on made-up Firebase data
// (tests/fixtures/firebase), into a Postgres of its own: as the operator
// would run it at the cutover, a dry run first, then again on a database
// that is not empty. The snapshot the owner saves from Firebase once is
// saved here from the same made-up data.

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

function migrate(...extra: string[]) {
  return run(
    "--from",
    "tests/fixtures/firebase",
    "--uid-map",
    "tests/fixtures/firebase/uid-map.json",
    "--database",
    `${server}/${database}`,
    ...extra,
  );
}

async function run(...args: string[]) {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "scripts/migrate-from-firebase.ts",
      ...args,
    ]);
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

test("a snapshot saved with --save reads back with --from into the same plan; --save refuses a folder that is not empty, and --from refuses a snapshot missing an image or its snapshot.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "migration-snapshot-"));
  const snapshot = join(dir, "snapshot");
  const save = await run(
    "--from",
    "tests/fixtures/firebase",
    "--save",
    snapshot,
  );
  assert.equal(save.code, 0, save.output);
  assert.match(save.output, /Saved to .*\n  accounts: 11\n/);
  const saved = JSON.parse(
    await readFile(join(snapshot, "snapshot.json"), "utf8"),
  );
  assert.equal(saved.from, "tests/fixtures/firebase");
  assert.equal(saved.counts.configs, 11);
  assert.deepEqual(
    (await readdir(snapshot)).sort(),
    [
      "accounts.json",
      "config_images",
      "configs.json",
      "snapshot.json",
      "usernames.json",
      "users.json",
    ],
    "the incomplete marker is gone once the save finished",
  );

  const again = await run(
    "--from",
    "tests/fixtures/firebase",
    "--save",
    snapshot,
  );
  assert.equal(again.code, 2, again.output);
  assert.match(again.output, /is not empty/);

  // Every list of the plan, from the --report of a dry run.
  const plan = async (from: string, name: string) => {
    const report = join(dir, `${name}.json`);
    const dry = await run(
      "--from",
      from,
      "--uid-map",
      "tests/fixtures/firebase/uid-map.json",
      "--report",
      report,
    );
    assert.equal(dry.code, 0, dry.output);
    const lists = JSON.parse(await readFile(report, "utf8"));
    delete lists.source;
    return lists;
  };
  assert.deepEqual(
    await plan(snapshot, "from-snapshot"),
    await plan("tests/fixtures/firebase", "from-fixtures"),
  );

  // A copy without snapshot.json, and the snapshot with one image gone.
  const unmarked = join(dir, "unmarked");
  await cp(snapshot, unmarked, { recursive: true });
  await unlink(join(unmarked, "snapshot.json"));
  const images = join(snapshot, "config_images");
  await unlink(join(images, (await readdir(images))[0]));
  const dryRun = (from: string) =>
    run("--from", from, "--uid-map", "tests/fixtures/firebase/uid-map.json");
  const noSnapshot = await dryRun(unmarked);
  assert.equal(noSnapshot.code, 2, noSnapshot.output);
  assert.match(noSnapshot.output, /no snapshot\.json, not a saved snapshot/);
  const imageGone = await dryRun(snapshot);
  assert.equal(imageGone.code, 2, imageGone.output);
  assert.match(
    imageGone.output,
    /does not match its snapshot\.json: objects 4, snapshot\.json says 5/,
  );
});
