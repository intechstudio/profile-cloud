// Reads what the migration needs into plain data: from Firebase with the
// operator's gcloud login, or from a folder of JSON files, made up for tests
// or saved from Firebase once with saveToDir. Never writes to Firebase.
import {
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { isAcceptedFormat, reworkImage } from "../src/lib/server/images.ts";
import {
  imageObjects,
  type Account,
  type FirebaseData,
  type FirestoreDoc,
  type ReworkedImage,
} from "./migration-plan.ts";

export type Source = {
  data: FirebaseData;
  readObject(name: string): Promise<Uint8Array>;
};

const IMAGE_PREFIX = "config_images/";
const PAGE_SIZE = 1000;
const CONCURRENCY = 4;

// accounts.json, users.json, usernames.json and configs.json as Firebase
// would give them, config_images/ with one file per Storage object, and
// snapshot.json with the counts of all of it. A folder whose save did not
// finish, or that does not match its snapshot.json, is refused.
export async function readFromDir(dir: string): Promise<Source> {
  if (await exists(join(dir, INCOMPLETE))) {
    throw new NotASnapshot(
      `${dir}: the save into it did not finish; delete it and save again`,
    );
  }
  if (!(await exists(join(dir, SNAPSHOT)))) {
    throw new NotASnapshot(`${dir}: no ${SNAPSHOT}, not a saved snapshot`);
  }
  const json = async (name: string) =>
    JSON.parse(await readFile(join(dir, name), "utf8"));
  const imageDir = join(dir, IMAGE_PREFIX);
  const names = await readdir(imageDir).catch(() => []);
  const objects = await Promise.all(
    names.map(async (name) => ({
      name,
      size: (await stat(join(imageDir, name))).size,
    })),
  );
  const data: FirebaseData = {
    accounts: await json("accounts.json"),
    users: await json("users.json"),
    usernames: await json("usernames.json"),
    configs: await json("configs.json"),
    objects,
  };
  const expected: Record<string, number> = (await json(SNAPSHOT)).counts ?? {};
  const differ = Object.entries(countsOf(data))
    .filter(([name, n]) => expected[name] !== n)
    .map(([name, n]) => `${name} ${n}, ${SNAPSHOT} says ${expected[name]}`);
  if (differ.length) {
    throw new NotASnapshot(
      `${dir} does not match its ${SNAPSHOT}: ${differ.join("; ")}`,
    );
  }
  return { data, readObject: (name) => readFile(join(imageDir, name)) };
}

export class NotASnapshot extends Error {}

// Present while a save is under way: a save that stops leaves it behind,
// and readFromDir refuses the folder.
export const INCOMPLETE = "incomplete";
const SNAPSHOT = "snapshot.json";

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

function countsOf(data: FirebaseData) {
  return {
    accounts: data.accounts.length,
    users: Object.keys(data.users).length,
    usernames: Object.keys(data.usernames).length,
    configs: Object.keys(data.configs).length,
    objects: data.objects.length,
    objectBytes: data.objects.reduce((n, o) => n + o.size, 0),
  };
}

// Writes a source into an empty or new folder in the format readFromDir
// reads, every object under config_images/ included, then snapshot.json
// with the origin (where and when it was read) and the counts. The marker
// file `incomplete` is written first and removed last. A zero-byte object
// named config_images/ itself is a folder placeholder and is skipped. The
// files hold personal data, so only the operator can read them.
export async function saveToDir(
  source: Source,
  dir: string,
  origin: Record<string, string>,
) {
  if ((await readdir(dir).catch(() => [])).length > 0) {
    throw new Error(`${dir} is not empty`);
  }
  const skipped = source.data.objects
    .filter((o) => o.name === "" && o.size === 0)
    .map(() => IMAGE_PREFIX);
  const data = {
    ...source.data,
    objects: source.data.objects.filter((o) => o.name !== "" || o.size !== 0),
  };
  for (const { name } of data.objects) {
    if (!name || name.includes("/") || name === "." || name === "..") {
      throw new Error(`cannot save the Storage object ${IMAGE_PREFIX}${name}`);
    }
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const write = (path: string, content: string | Uint8Array) =>
    writeFile(path, content, { mode: 0o600, flag: "wx" });
  const json = (name: string, value: unknown) =>
    write(join(dir, name), JSON.stringify(value, null, 2) + "\n");
  await write(
    join(dir, INCOMPLETE),
    "The save into this folder did not finish. Delete the folder and save again.\n",
  );
  const imageDir = join(dir, IMAGE_PREFIX);
  await mkdir(imageDir, { mode: 0o700 });
  await json("accounts.json", data.accounts);
  await json("users.json", data.users);
  await json("usernames.json", data.usernames);
  await json("configs.json", data.configs);

  // The size from the listing is what a run against Firebase counts, so the
  // saved file must have exactly that many bytes.
  const queue = [...data.objects];
  const worker = async () => {
    for (let o = queue.shift(); o; o = queue.shift()) {
      const bytes = await source.readObject(o.name);
      if (bytes.length !== o.size) {
        throw new Error(
          `${IMAGE_PREFIX}${o.name}: downloaded ${bytes.length} bytes, listed ${o.size}`,
        );
      }
      await write(join(imageDir, o.name), bytes);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const counts = countsOf(data);
  await json(SNAPSHOT, {
    ...origin,
    counts,
    ...(skipped.length ? { skipped } : {}),
  });
  await unlink(join(dir, INCOMPLETE));
  return { counts, skipped };
}

// Auth accounts, the users, usernames and configs collections, and the
// listing of config_images/ in the bucket. Admin reads with an access token
// of the operator, so security rules do not apply.
export async function readFirebase(options: {
  project: string;
  bucket: string;
  accessToken: string;
}): Promise<Source> {
  const { project, bucket, accessToken } = options;
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "x-goog-user-project": project,
  };
  const get = async (url: URL) => {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(
        `${url.host}: ${json?.error?.message ?? `HTTP ${res.status}`}`,
      );
    }
    return res;
  };

  const accounts: Account[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(project)}/accounts:batchGet`,
    );
    url.searchParams.set("maxResults", String(PAGE_SIZE));
    if (pageToken) url.searchParams.set("nextPageToken", pageToken);
    const page = await (await get(url)).json();
    for (const user of page.users ?? []) {
      accounts.push({
        localId: user.localId,
        createdAt: user.createdAt,
        providerUserInfo: (user.providerUserInfo ?? []).map(
          (p: { providerId?: string; rawId?: string }) => ({
            providerId: p.providerId,
            rawId: p.rawId,
          }),
        ),
      });
    }
    pageToken = page.nextPageToken || undefined;
  } while (pageToken);

  const collection = async (name: string) => {
    const docs: Record<string, FirestoreDoc> = {};
    let pageToken: string | undefined;
    do {
      const url = new URL(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/${name}`,
      );
      url.searchParams.set("pageSize", "300");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const page = await (await get(url)).json();
      for (const doc of page.documents ?? []) {
        const id = doc.name.slice(doc.name.lastIndexOf("/") + 1);
        docs[id] = fromFields(doc.fields ?? {});
      }
      pageToken = page.nextPageToken || undefined;
    } while (pageToken);
    return docs;
  };

  const objects: FirebaseData["objects"] = [];
  pageToken = undefined;
  do {
    const url = new URL(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o`,
    );
    url.searchParams.set("prefix", IMAGE_PREFIX);
    url.searchParams.set("fields", "items(name,size),nextPageToken");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const page = await (await get(url)).json();
    for (const item of page.items ?? []) {
      objects.push({
        name: item.name.slice(IMAGE_PREFIX.length),
        size: Number(item.size),
      });
    }
    pageToken = page.nextPageToken || undefined;
  } while (pageToken);

  return {
    data: {
      accounts,
      users: await collection("users"),
      usernames: await collection("usernames"),
      configs: await collection("configs"),
      objects,
    },
    async readObject(name) {
      const url = new URL(
        `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(IMAGE_PREFIX + name)}`,
      );
      url.searchParams.set("alt", "media");
      return new Uint8Array(await (await get(url)).arrayBuffer());
    },
  };
}

type Value = Record<string, unknown>;

function fromFields(fields: Record<string, Value>): FirestoreDoc {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, fromValue(v)]),
  );
}

// A Firestore REST value as plain JSON. Integers come as strings and
// timestamps as ISO strings.
function fromValue(v: Value): unknown {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("stringValue" in v) return v.stringValue;
  if ("bytesValue" in v) return v.bytesValue;
  if ("referenceValue" in v) return v.referenceValue;
  if ("geoPointValue" in v) return v.geoPointValue;
  if ("arrayValue" in v) {
    const values = (v.arrayValue as { values?: Value[] }).values ?? [];
    return values.map(fromValue);
  }
  if ("mapValue" in v) {
    return fromFields(
      (v.mapValue as { fields?: Record<string, Value> }).fields ?? {},
    );
  }
  return null;
}

// Reads each object and reworks it as the upload does. An animation still
// too large keeps its first frame only.
export async function reworkObjects(source: Source, names: string[]) {
  const results = new Map<string, ReworkedImage>();
  const queue = [...names];
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const bytes = await source.readObject(name);
      // Only the four accepted formats are opened, as on upload; anything
      // else is refused by reworkImage without being decoded.
      const pages = isAcceptedFormat(bytes)
        ? await sharp(bytes)
            .metadata()
            .then((m) => m.pages ?? 1)
            .catch(() => 1)
        : 1;
      const animated = pages > 1;
      let result = await reworkImage(bytes);
      let firstFrameOnly = false;
      if ("refused" in result && result.refused === "too large" && animated) {
        result = await reworkImage(bytes, { animated: false });
        firstFrameOnly = true;
      }
      results.set(
        name,
        "refused" in result
          ? { animated, firstFrameOnly: false, refused: result.message }
          : {
              animated,
              firstFrameOnly,
              image: {
                width: result.width,
                height: result.height,
                data: result.data,
              },
            },
      );
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

// Every image a description refers to and Storage holds, reworked: in the
// dry run too, so it can count what stays too large.
export function reworkReferenced(source: Source) {
  const stored = new Set(source.data.objects.map((o) => o.name));
  const referenced = new Set(
    Object.values(source.data.configs).flatMap((doc) =>
      typeof doc.description === "string" ? imageObjects(doc.description) : [],
    ),
  );
  return reworkObjects(
    source,
    [...referenced].filter((name) => stored.has(name)),
  );
}
