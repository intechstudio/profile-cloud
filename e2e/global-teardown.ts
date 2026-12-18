// Runs before Playwright stops the webServer, so the database is dropped
// with force, closing the server's connections. The database is dropped
// even when a user cannot be deleted; the user stays in users.txt, and the
// next run's global setup deletes it.

import pg from "pg";
import { DATABASE, POSTGRES_URL } from "./env.ts";
import { deleteRecordedUsers } from "./users.ts";

export default async function globalTeardown() {
  try {
    await deleteRecordedUsers();
  } finally {
    await dropDatabase();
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
