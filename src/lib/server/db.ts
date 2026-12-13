import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as schema from "./schema.ts";

export type Database = ReturnType<typeof connect>;

export function connect(url: string) {
  return drizzle({ connection: url, schema });
}

// Applies the SQL files in drizzle/ that have not run yet. Relative to the
// working directory: the repo when developing, /app in the image.
export async function migrateDatabase(db: Database) {
  await migrate(db, { migrationsFolder: "drizzle" });
}
