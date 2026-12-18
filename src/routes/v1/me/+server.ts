import { signInNeeded } from "$lib/server/http.ts";
import { getUser } from "$lib/server/users.ts";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.userId) return signInNeeded();
  return json(await getUser(locals.db, locals.userId));
};
