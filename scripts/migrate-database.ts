// Applies pending migrations to DATABASE_URL. The server does the same when
// it starts; this is for a database it is not running against.
import { connect, migrateDatabase } from "../src/lib/server/db.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}

const db = connect(url);
await migrateDatabase(db);
await db.$client.end();
console.log("Migrations applied");
