// Runs before Playwright stops the webServer, so the database is dropped
// with force, closing the server's connections.

import pg from "pg";
import { DATABASE, POSTGRES_URL } from "./env.ts";
import { deleteRecordedUsers } from "./users.ts";

export default async function globalTeardown() {
  await deleteRecordedUsers();

  const client = new pg.Client(`${POSTGRES_URL}/profile_cloud`);
  await client.connect();
  try {
    await client.query(`drop database if exists ${DATABASE} with (force)`);
  } finally {
    await client.end();
  }
}
