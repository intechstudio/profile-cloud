import { sql } from "drizzle-orm";
import type { RequestHandler } from "./$types";

// Healthy when the server answers and the database does too.
export const GET: RequestHandler = async ({ locals }) => {
  await locals.db.execute(sql`select 1`);
  return new Response("ok");
};
