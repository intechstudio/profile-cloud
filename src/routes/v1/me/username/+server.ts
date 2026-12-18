import { UsernameSchema } from "$lib/schemas.ts";
import { failure, readBody, signInNeeded } from "$lib/server/http.ts";
import { chooseUsername, getUser } from "$lib/server/users.ts";
import { json } from "@sveltejs/kit";
import { z } from "zod";
import type { RequestHandler } from "./$types";

// Chosen once; 409 if the name is taken or the caller already has one.
export const PUT: RequestHandler = async ({ locals, request }) => {
  if (!locals.userId) return signInNeeded();
  const body = await readBody(request, z.object({ username: UsernameSchema }));
  if ("response" in body) return body.response;
  const result = await chooseUsername(
    locals.db,
    locals.userId,
    body.data.username,
  );
  if (result === "taken") return failure(409, "the username is taken");
  if (result === "already chosen") {
    return failure(409, "a username is already chosen");
  }
  return json(await getUser(locals.db, locals.userId));
};
