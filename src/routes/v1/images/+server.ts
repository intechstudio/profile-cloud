import { json } from "@sveltejs/kit";
// Relative, not $lib: the tests load this file in plain Node.
import { failure, signInNeeded } from "../../../lib/server/http.ts";
import {
  MAX_UPLOAD_BYTES,
  putImage,
  reworkImage,
} from "../../../lib/server/images.ts";
import type { RequestHandler } from "./$types";

// The body is the image file itself. Its type is read from the bytes, not
// from the Content-Type header.
export const POST: RequestHandler = async ({ request, locals, url }) => {
  if (!locals.userId) return signInNeeded();
  const tooLarge = () => failure(413, "Images up to 10 MB can be uploaded.");
  if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES) {
    return tooLarge();
  }
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.length > MAX_UPLOAD_BYTES) return tooLarge();

  const image = await reworkImage(body);
  if ("refused" in image) {
    return failure(image.refused === "too large" ? 413 : 415, image.message);
  }
  const id = await putImage(locals.db, locals.userId, image);
  const location = `${url.origin}/v1/images/${id}`;
  return json({ url: location }, { status: 201, headers: { location } });
};
