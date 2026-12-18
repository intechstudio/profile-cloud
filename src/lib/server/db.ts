import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as schema from "./schema.ts";

export type Database = ReturnType<typeof connect>;

export function connect(url: string) {
  const db = drizzle({ connection: url, schema });
  // A connection that drops while idle, as when Postgres restarts, is
  // replaced on the next query. Without a listener it would end the process.
  db.$client.on("error", (e) =>
    console.error("database connection lost:", e.message),
  );
  return db;
}

// Applies the SQL files in drizzle/ that have not run yet. Relative to the
// working directory: the repo when developing, /app in the image.
export async function migrateDatabase(db: Database) {
  await migrate(db, { migrationsFolder: "drizzle" });
}
