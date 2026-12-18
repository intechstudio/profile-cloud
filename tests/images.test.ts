import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { count, eq } from "drizzle-orm";
import pg from "pg";
import sharp from "sharp";
import {
  connect,
  migrateDatabase,
  type Database,
} from "../src/lib/server/db.ts";
import { images } from "../src/lib/server/schema.ts";
import { ensureUser } from "../src/lib/server/users.ts";
import { POST } from "../src/routes/v1/images/+server.ts";
import { DELETE, GET } from "../src/routes/v1/images/[id]/+server.ts";

// Uploading, viewing and deleting pasted description images, through the
// route handlers, against a Postgres of its own. Sign-in itself is tested
// in auth.test.ts; here a signed-in caller is one with a user id.

const server = "postgres://profile_cloud:profile_cloud@localhost:5435";
const database = "profile_cloud_test_images";
const me = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";
const someoneElse = "c4b8e2a7-61f0-4d3e-8f5a-0b9e7d2c1a44";

let db: Database;

async function admin(sql: string) {
  const client = new pg.Client(`${server}/profile_cloud`);
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

before(async () => {
  await admin(`drop database if exists ${database}`);
  await admin(`create database ${database}`);
  db = connect(`${server}/${database}`);
  await migrateDatabase(db);
  await ensureUser(db, me);
  await ensureUser(db, someoneElse);
});

after(async () => {
  await db.$client.end();
  await admin(`drop database if exists ${database}`);
});

const fixture = (name: string) => readFile(`tests/fixtures/images/${name}`);

// A Retina screenshot of a code editor next to a pasted photo, 2880 × 1800
// and about 3 MB as PNG. The photo is noise: flat areas and text alone
// compress too well to reach the size of a real one.
async function screenshot() {
  const [width, height] = [2880, 1800];
  const lines = Array.from(
    { length: 40 },
    (_, i) =>
      `<text x="120" y="${300 + i * 34}">${i + 1}  const value${i} = await fetchSomething(request, { retries: ${i} });</text>`,
  ).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="90" fill="#e8e8e8"/>
    <text x="120" y="60" font-family="Helvetica, sans-serif" font-size="30" fill="#333">editor.ts</text>
    <rect x="80" y="200" width="1560" height="1480" rx="12" fill="#1e1e1e"/>
    <g font-family="Menlo, monospace" font-size="24" fill="#d4d4d4">${lines}</g>
  </svg>`;
  const photo = await sharp({
    create: {
      width: 800,
      height: 1000,
      channels: 3,
      background: "#808080",
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: "#f6f6f6" },
  })
    .composite([
      { input: Buffer.from(svg), top: 0, left: 0 },
      { input: photo, top: 300, left: 1700 },
    ])
    .png()
    .toBuffer();
}

// What hooks.server.ts hands a route: the database, and the user id when
// the request carried a valid token.
function event(request: Request, userId?: string, id?: string) {
  return {
    request,
    url: new URL(request.url),
    params: { id },
    locals: { db, userId },
  } as any;
}

function upload(body: Uint8Array, { signedIn = true } = {}) {
  const request = new Request("http://localhost:5200/v1/images", {
    method: "POST",
    body: new Uint8Array(body),
  });
  return POST(event(request, signedIn ? me : undefined));
}

async function uploaded(body: Uint8Array) {
  const response = await upload(body);
  assert.equal(response.status, 201, await response.clone().text());
  const { url } = await response.json();
  assert.match(url, /^http:\/\/localhost:5200\/v1\/images\/[0-9a-f-]{36}$/);
  return url.split("/").pop() as string;
}

function view(id: string) {
  const request = new Request(`http://localhost:5200/v1/images/${id}`);
  return GET(event(request, undefined, id));
}

function remove(id: string, userId?: string) {
  const request = new Request(`http://localhost:5200/v1/images/${id}`, {
    method: "DELETE",
  });
  return DELETE(event(request, userId, id));
}

async function storedImages() {
  const [row] = await db.select({ n: count() }).from(images);
  return row.n;
}

test("a pasted Retina screenshot is stored as a WebP within 1500 × 1500 and 500 KB, and anyone can view it, cached for good", async () => {
  const png = await screenshot();
  assert.ok(png.length > 2.5 * 1024 * 1024, "the sample is a large PNG");

  const id = await uploaded(png);

  const [row] = await db.select().from(images).where(eq(images.id, id));
  assert.equal(row.ownerId, me);
  assert.equal(row.contentType, "image/webp");
  assert.deepEqual([row.width, row.height], [1500, 938]);
  assert.equal(row.size, row.data.length);
  assert.ok(row.size <= 500 * 1024);

  const response = await view(id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  const served = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(served, row.data);
  const meta = await sharp(served).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 1500, 938]);

  // The code is as sharp as in a plain resize: on average its pixels differ
  // by under 3 of 255. A slight blur already makes that 6.
  const codeArea = { left: 60, top: 140, width: 760, height: 700 };
  const pixels = (image: Buffer) =>
    sharp(image).extract(codeArea).removeAlpha().raw().toBuffer();
  const expected = await pixels(
    await sharp(png).resize(1500, 1500, { fit: "inside" }).png().toBuffer(),
  );
  const actual = await pixels(served);
  const { channels } = await sharp(expected, {
    raw: { width: codeArea.width, height: codeArea.height, channels: 3 },
  }).stats();
  assert.ok(channels[0].stdev > 20, "the code area holds text");
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference += Math.abs(expected[i] - actual[i]);
  }
  assert.ok(difference / expected.length < 3, "the text is still sharp");
});

test("a phone photo is turned upright and stored without its GPS position", async () => {
  const jpeg = await fixture("photo-with-gps.jpg");
  const original = await sharp(jpeg).metadata();
  assert.equal(original.orientation, 6, "the sample is taken sideways");
  // 0x8825 is the EXIF tag that points to the GPS data.
  assert.ok(original.exif?.includes(Buffer.from([0x25, 0x88])));

  const id = await uploaded(jpeg);

  const stored = await sharp(
    Buffer.from(await (await view(id)).arrayBuffer()),
  ).metadata();
  assert.deepEqual([stored.width, stored.height], [1125, 1500]);
  assert.equal(stored.exif, undefined);
  assert.equal(stored.xmp, undefined);
  assert.equal(stored.orientation, undefined);
});

test("an animated GIF stays animated", async () => {
  const id = await uploaded(await fixture("animated.gif"));

  const served = Buffer.from(await (await view(id)).arrayBuffer());
  const meta = await sharp(served, { animated: true }).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.pages, 12);
  const [row] = await db.select().from(images).where(eq(images.id, id));
  assert.deepEqual([row.width, row.height], [240, 120]);
});

test("a wrong type, a file over 10 MB, an image with too many pixels and an upload without sign-in are refused, and nothing is stored", async () => {
  const before = await storedImages();

  const svg = await upload(await fixture("drawing.svg"));
  assert.equal(svg.status, 415);
  assert.match((await svg.json()).error, /PNG, JPEG, WebP and GIF/);

  const text = await upload(new TextEncoder().encode("not an image"));
  assert.equal(text.status, 415);

  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const broken = await upload(
    new Uint8Array([...pngSignature, ...new TextEncoder().encode("garbage")]),
  );
  assert.equal(broken.status, 415);
  assert.match((await broken.json()).error, /cannot be read/);

  // A PNG signature followed by zeros, one byte over 10 MB.
  const huge = new Uint8Array(10 * 1024 * 1024 + 1);
  huge.set(pngSignature);
  const tooLarge = await upload(huge);
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json()).error, /10 MB/);

  // A 310 KB PNG that would decode to 100 million pixels.
  const bomb = await sharp({
    create: { width: 10000, height: 10000, channels: 3, background: "#fff" },
  })
    .png()
    .toBuffer();
  const tooManyPixels = await upload(bomb);
  assert.equal(tooManyPixels.status, 413);
  assert.match((await tooManyPixels.json()).error, /too many pixels/);

  const signedOut = await upload(await fixture("animated.gif"), {
    signedIn: false,
  });
  assert.equal(signedOut.status, 401);

  assert.equal(await storedImages(), before);
});

test("only the owner deletes an image, and deleting removes the row", async () => {
  const id = await uploaded(await fixture("animated.gif"));

  assert.equal((await remove(id)).status, 401);
  assert.equal((await remove(id, someoneElse)).status, 403);
  assert.equal((await view(id)).status, 200);

  assert.equal((await remove(id, me)).status, 204);
  assert.equal(
    (await db.select().from(images).where(eq(images.id, id))).length,
    0,
  );
  assert.equal((await view(id)).status, 404);
  assert.equal((await remove(id, me)).status, 404);
  assert.equal((await view("not-a-uuid")).status, 404);
});
