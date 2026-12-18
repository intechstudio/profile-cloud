import { and, eq } from "drizzle-orm";
import sharp, { type WebpOptions } from "sharp";
import type { Database } from "./db.ts";
import { images } from "./schema.ts";

// Pasted description images: screenshots, diagrams and other explanations.
// Every upload is reworked into a WebP, and only that is stored.

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// Against decompression bombs. Counts every frame of an animation: 50
// million pixels is a Retina screen four times over, or 200 frames of
// 500 × 500.
const MAX_INPUT_PIXELS = 50_000_000;
const MAX_SIDE = 1500;
// A lossless result larger than this is photo-like, and is encoded lossy.
const LOSSLESS_LIMIT = 300 * 1024;
// The images table refuses anything larger.
const MAX_STORED_BYTES = 500 * 1024;

export type Reworked = {
  contentType: "image/webp";
  width: number;
  height: number; // of one frame
  data: Buffer;
};

export type Refusal = {
  refused: "not an image" | "wrong type" | "too large";
  message: string;
};

// The first bytes of a PNG, JPEG, GIF or WebP file. Anything else is
// refused before sharp opens it, so no other decoder ever runs on an upload.
export function isAcceptedFormat(input: Uint8Array) {
  const startsWith = (bytes: number[], offset = 0) =>
    bytes.every((byte, i) => input[offset + i] === byte);
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  return (
    startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    startsWith([0xff, 0xd8, 0xff]) ||
    startsWith(ascii("GIF87a")) ||
    startsWith(ascii("GIF89a")) ||
    (startsWith(ascii("RIFF")) && startsWith(ascii("WEBP"), 8))
  );
}

// Bytes in, a WebP out, or a refusal. Metadata is dropped: sharp keeps none
// unless asked. `animated: false` keeps only the first frame of an
// animation, for an animation that is too large otherwise.
// The migration script uses it for old animations that stay over 500 KB.
export async function reworkImage(
  input: Uint8Array,
  { animated = true } = {},
): Promise<Reworked | Refusal> {
  if (!isAcceptedFormat(input)) {
    return {
      refused: "wrong type",
      message: "Only PNG, JPEG, WebP and GIF images can be uploaded.",
    };
  }

  const encode = (webp: WebpOptions) =>
    sharp(input, { animated, limitInputPixels: MAX_INPUT_PIXELS })
      .autoOrient()
      .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp(webp)
      .toBuffer({ resolveWithObject: true });

  let result;
  try {
    result = await encode({ lossless: true });
    if (result.data.length > LOSSLESS_LIMIT) {
      result = await encode({ quality: 82, smartSubsample: true });
    }
  } catch (e) {
    if (e instanceof Error && /pixel limit/i.test(e.message)) {
      return {
        refused: "too large",
        message: "This image has too many pixels. Please use a smaller one.",
      };
    }
    return { refused: "not an image", message: "This image cannot be read." };
  }
  if (result.data.length > MAX_STORED_BYTES) {
    return {
      refused: "too large",
      message:
        "This image is too large, even when reduced. Please use a smaller one.",
    };
  }
  const { width, height, pageHeight } = result.info;
  return {
    contentType: "image/webp",
    width,
    height: pageHeight ?? height,
    data: result.data,
  };
}

// The migration script passes the id the image had before the move, and its
// transaction as db.
export async function putImage(
  db: Pick<Database, "insert">,
  ownerId: string,
  image: Reworked,
  id?: string,
) {
  const [row] = await db
    .insert(images)
    .values({
      id,
      ownerId,
      contentType: image.contentType,
      width: image.width,
      height: image.height,
      size: image.data.length,
      data: image.data,
    })
    .returning({ id: images.id });
  return row.id;
}

export async function getImage(db: Database, id: string) {
  const [row] = await db
    .select({ contentType: images.contentType, data: images.data })
    .from(images)
    .where(eq(images.id, id));
  return row;
}

export async function removeImage(db: Database, id: string, ownerId: string) {
  const deleted = await db
    .delete(images)
    .where(and(eq(images.id, id), eq(images.ownerId, ownerId)))
    .returning({ id: images.id });
  if (deleted.length) return "removed";
  const [other] = await db
    .select({ id: images.id })
    .from(images)
    .where(eq(images.id, id));
  return other ? "not yours" : "not found";
}
