// Relative, not $lib: the tests load this file in plain Node.
import {
  failure,
  notFound,
  signInNeeded,
} from "../../../../lib/server/http.ts";
import { getImage, removeImage } from "../../../../lib/server/images.ts";
import type { RequestHandler } from "./$types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An image never changes under its id, so it is cached for good.
export const GET: RequestHandler = async ({ params, locals }) => {
  if (!UUID.test(params.id)) return notFound();
  const image = await getImage(locals.db, params.id);
  if (!image) return notFound();
  return new Response(new Uint8Array(image.data), {
    headers: {
      "content-type": image.contentType,
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
};

export const DELETE: RequestHandler = async ({ params, locals }) => {
  if (!locals.userId) return signInNeeded();
  if (!UUID.test(params.id)) return notFound();
  const result = await removeImage(locals.db, params.id, locals.userId);
  if (result === "not found") return notFound();
  if (result === "not yours") return failure(403, "not your image");
  return new Response(null, { status: 204 });
};
