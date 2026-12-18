import { json } from "@sveltejs/kit";
// Relative, not $lib: the tests load this file in plain Node.
import { getImage, removeImage } from "../../../../lib/server/images.ts";
import type { RequestHandler } from "./$types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => json({ error: "not found" }, { status: 404 });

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
  if (!locals.userId) return json({ error: "sign-in needed" }, { status: 401 });
  if (!UUID.test(params.id)) return notFound();
  const result = await removeImage(locals.db, params.id, locals.userId);
  if (result === "not found") return notFound();
  if (result === "not yours") {
    return json({ error: "not your image" }, { status: 403 });
  }
  return new Response(null, { status: 204 });
};
