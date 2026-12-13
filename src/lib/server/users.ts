import type { Database } from "./db.ts";
import { users } from "./schema.ts";

// A user's row is created on their first signed-in call.
export async function ensureUser(db: Database, id: string) {
  await db.insert(users).values({ id }).onConflictDoNothing();
}
