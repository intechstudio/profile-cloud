import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import pg from "pg";

// The whole migration script on made-up Firebase data
// (tests/fixtures/firebase), into a Postgres of its own: as the operator
// would run it at the cutover, then again on a database that is not empty.

const server = "postgres://profile_cloud:profile_cloud@localhost:5435";
const database = "profile_cloud_test_migration";

async function admin(sql: string) {
  const client = new pg.Client(`${server}/profile_cloud`);
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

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

test("a committed run copies everything into an empty database and passes its own verify step; a second run needs --reset", async () => {
  const first = await migrate("--commit");
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /Configs to write: 8/);
  assert.match(first.output, /Verify: passed/);

  const again = await migrate("--commit");
  assert.equal(again.code, 2, again.output);
  assert.match(again.output, /The database is not empty/);

  const reset = await migrate("--commit", "--reset");
  assert.equal(reset.code, 0, reset.output);
  assert.match(reset.output, /Verify: passed/);
});
