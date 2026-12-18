import { and, eq, isNull } from "drizzle-orm";
import { UsernameSchema } from "../schemas.ts";
import type { Database } from "./db.ts";
import { users } from "./schema.ts";

// A user's row is created on their first signed-in call.
export async function ensureUser(db: Database, id: string) {
  await db.insert(users).values({ id }).onConflictDoNothing();
}

export async function getUser(db: Database, id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return user;
}

// A username is chosen once. Names that differ only by case are different
// names, as in Firestore.
export async function chooseUsername(
  db: Database,
  id: string,
  username: string,
): Promise<"done" | "taken" | "already chosen"> {
  try {
    const [user] = await db
      .update(users)
      .set({ username })
      .where(and(eq(users.id, id), isNull(users.username)))
      .returning({ id: users.id });
    return user ? "done" : "already chosen";
  } catch (e) {
    if (isUniqueViolation(e)) return "taken";
    throw e;
  }
}

export async function usernameAvailable(db: Database, username: string) {
  if (!UsernameSchema.safeParse(username).success) return false;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username));
  return !user;
}

// Drizzle wraps the driver's error and keeps it as the cause.
function isUniqueViolation(e: unknown) {
  const code = (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505" || (e as { code?: string })?.code === "23505";
}
