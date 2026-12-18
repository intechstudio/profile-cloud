import { usernameAvailable } from "$lib/server/users.ts";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

// Whether a name can be chosen: free, and 3 to 15 characters.
export const GET: RequestHandler = async ({ locals, params }) => {
  return json({ available: await usernameAvailable(locals.db, params.name) });
};
