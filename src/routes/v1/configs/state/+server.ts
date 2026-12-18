import { configState } from "$lib/server/configs.ts";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

// Asked once a minute while the panel is open: a different value puts a dot
// on Refresh.
export const GET: RequestHandler = async ({ locals }) => {
  return json({ state: await configState(locals.db, locals.userId) });
};
