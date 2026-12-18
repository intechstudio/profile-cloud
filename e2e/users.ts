// Keycloak users for the tests, made and deleted by the auth checkout's
// e2e/test-user.ts, so this repo needs no Keycloak admin access of its own.
// Every user made is written down, and global teardown deletes them all, also
// those of a run that stopped before its teardown.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { AUTH_DIR, ISSUER, USERS_FILE } from "./env.ts";

export interface TestUser {
  id: string;
  email: string;
  password: string;
}

async function testUser(...args: string[]) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["e2e/test-user.ts", ...args],
    // The script reads the auth checkout's .env from its working directory.
    // AUTH_URL is pinned to the local Keycloak: an AUTH_URL in that .env, set
    // to run its scripts on the hosted Keycloak, must not put test users in
    // production. An address already in the environment wins over the .env.
    {
      cwd: AUTH_DIR,
      env: { ...process.env, AUTH_URL: new URL(ISSUER).origin },
    },
  );
  return stdout;
}

export async function createUser(): Promise<TestUser> {
  const user: TestUser = JSON.parse(await testUser("create"));
  fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  fs.appendFileSync(USERS_FILE, `${user.id}\n`);
  return user;
}

export async function deleteRecordedUsers() {
  if (!fs.existsSync(USERS_FILE)) return;
  const ids = fs.readFileSync(USERS_FILE, "utf8").split("\n").filter(Boolean);
  for (const id of ids) await testUser("delete", id);
  fs.rmSync(USERS_FILE);
}
