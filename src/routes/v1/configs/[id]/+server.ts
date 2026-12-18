import { configId } from "$lib/configId.ts";
import { ConfigPublishSchema, ConfigUploadSchema } from "$lib/schemas.ts";
import {
  deleteConfig,
  getConfig,
  saveConfig,
  setPublic,
  type ChangeResult,
} from "$lib/server/configs.ts";
import { failure, notFound, readBody, signInNeeded } from "$lib/server/http.ts";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

// Every handler takes the id through configId: an old Firestore id becomes
// the UUID its config was migrated to, so old links keep working.

export const GET: RequestHandler = async ({ locals, params }) => {
  const config = await getConfig(locals.db, configId(params.id), locals.userId);
  return config ? json(config) : notFound();
};

// Create the config with this id, or replace the caller's own.
export const PUT: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.userId) return signInNeeded();
  const body = await readBody(request, ConfigUploadSchema);
  if ("response" in body) return body.response;
  const result = await saveConfig(
    locals.db,
    configId(params.id),
    locals.userId,
    body.data,
  );
  if (result === "taken") {
    return failure(409, "the id belongs to another user's config");
  }
  return json(result.config, { status: result.created ? 201 : 200 });
};

// Publish or unpublish.
export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.userId) return signInNeeded();
  const body = await readBody(request, ConfigPublishSchema);
  if ("response" in body) return body.response;
  const id = configId(params.id);
  const result = await setPublic(
    locals.db,
    id,
    locals.userId,
    body.data.public,
  );
  if (result !== "done") return refusal(result);
  return json(await getConfig(locals.db, id, locals.userId));
};

// A soft delete.
export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.userId) return signInNeeded();
  const result = await deleteConfig(
    locals.db,
    configId(params.id),
    locals.userId,
  );
  if (result !== "done") return refusal(result);
  return new Response(null, { status: 204 });
};

function refusal(result: Exclude<ChangeResult, "done">) {
  return result === "not found"
    ? notFound()
    : failure(403, "only the owner changes a config");
}
