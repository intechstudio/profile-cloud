import { listConfigs } from "$lib/server/configs.ts";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

// Public configs and the caller's own, as light entries, with the state.
// ?owner=<username> narrows to one owner, ?q=<text> searches.
export const GET: RequestHandler = async ({ locals, url }) => {
  return json(
    await listConfigs(locals.db, {
      userId: locals.userId,
      owner: url.searchParams.get("owner") ?? undefined,
      q: url.searchParams.get("q") ?? "",
    }),
  );
};
