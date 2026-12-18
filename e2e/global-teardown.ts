// Runs before Playwright stops the webServer, so the database is dropped
// with force, closing the server's connections. The database is dropped and
// the lock released even when a user cannot be deleted; the user stays in
// users.txt, and the next run's global setup deletes it.

import fs from "node:fs";
import pg from "pg";
import { DATABASE, LOCK_FILE, POSTGRES_URL } from "./env.ts";
import { deleteRecordedUsers } from "./users.ts";

export default async function globalTeardown() {
  try {
    await deleteRecordedUsers();
  } finally {
    try {
      await dropDatabase();
    } finally {
      fs.rmSync(LOCK_FILE, { force: true });
    }
  }
}

async function dropDatabase() {
  const client = new pg.Client(`${POSTGRES_URL}/profile_cloud`);
  await client.connect();
  try {
    await client.query(`drop database if exists ${DATABASE} with (force)`);
  } finally {
    await client.end();
  }
}
