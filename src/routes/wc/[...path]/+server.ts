import { error } from "@sveltejs/kit";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RequestHandler } from "./$types";

// The web component build (npm run build:webcomponent). It is served from
// here and not from static/ because the editor imports it from another
// origin, and adapter-node serves static files without CORS headers.
const WC_DIR = path.resolve("public/wc");

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".cjs": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
};

export const GET: RequestHandler = async ({ params, request }) => {
  const file = path.join(WC_DIR, params.path);
  const contentType = CONTENT_TYPES[path.extname(file)];
  if (!file.startsWith(WC_DIR + path.sep) || !contentType) error(404);

  const info = await stat(file).catch(() => error(404));
  const etag = `"${info.size}-${info.mtimeMs}"`;
  // no-cache: editors check every time, so a deploy reaches them at once.
  const headers = {
    "content-type": contentType,
    "access-control-allow-origin": "*",
    "cache-control": "no-cache",
    etag,
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(new Uint8Array(await readFile(file)), { headers });
};
