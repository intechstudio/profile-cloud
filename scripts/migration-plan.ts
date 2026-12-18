// What the migration writes and what it reports, worked out from plain data
// read from Firebase. Pure, so the rules can be checked on made-up accounts
// without Firebase or Postgres.
import { createHash } from "node:crypto";
import { configId } from "../src/lib/configId.ts";
import type { editorConfigs } from "../src/lib/server/schema.ts";

export type ProviderUserInfo = { providerId?: string; rawId?: string };
export type Account = {
  localId: string;
  createdAt?: string; // milliseconds since the epoch, as Firebase Auth gives it
  providerUserInfo?: ProviderUserInfo[];
};
// Old is-auth uid to Keycloak id, the file the auth checkout keeps.
export type UidMap = Record<string, string>;
// A Firestore document as plain JSON; timestamps are ISO strings.
export type FirestoreDoc = Record<string, unknown>;
// An object under config_images/, named without that prefix.
export type StorageObject = { name: string; size: number };

export type FirebaseData = {
  accounts: Account[];
  users: Record<string, FirestoreDoc>; // by uid
  usernames: Record<string, FirestoreDoc>; // by username
  configs: Record<string, FirestoreDoc>; // by Firestore id
  objects: StorageObject[];
};

export type Featured = "recommended" | "workflow";
export type FeaturedUid = { uid: string; featured: Featured };

// An image after the same rework the upload does. `image` is missing when
// the rework refused it.
export type ReworkedImage = {
  animated: boolean;
  firstFrameOnly: boolean; // an animation still too large, cut to its first frame
  image?: { width: number; height: number; data: Buffer };
  refused?: string;
};

export type Options = {
  provider: string; // the Keycloak identity, oidc.keycloak
  legacyProvider: string; // the old identity, oidc.is-auth
  imageBase: string; // the new image URL without the id
};

export type UserRow = {
  id: string;
  username: string | null;
  featured: Featured | null;
  createdAt: Date;
  accounts: string[]; // Firebase uids, oldest first
};
export type ConfigRow = typeof editorConfigs.$inferSelect;
export type ImageRow = {
  id: string;
  ownerId: string;
  object: string;
  width: number;
  height: number;
  data: Buffer;
};

export type LeftOutAccount = {
  uid: string;
  username: boolean; // whether it had one
  configs: number;
  publicConfigs: number;
  images: number; // distinct images its descriptions refer to
};

export type Plan = {
  users: UserRow[];
  configs: (ConfigRow & { firestoreId: string })[];
  images: ImageRow[];
  // Things that stop a committed run.
  blocking: string[];
  accounts: {
    total: number;
    byKeycloak: string[];
    byUidMap: string[];
    disagreements: { uid: string; keycloak: string; uidMap: string }[];
    leftOut: LeftOutAccount[];
    merged: { user: string; accounts: string[] }[];
  };
  usernames: {
    conflicts: { user: string; kept: string; dropped: string[] }[];
    inconsistent: { uid: string; username: string; reason: string }[];
  };
  configsReport: {
    total: number;
    public: number;
    bytes: number;
    largest: { id: string; bytes: number } | null;
    accessNotOwner: string[];
    ownerWithoutAccount: string[];
    unreadable: { id: string; reason: string }[];
    leftOut: number; // of left-out accounts
    potentiometer: number;
    vsn1: number;
  };
  featured: { uid: string; featured: Featured; user?: string }[];
  imagesReport: {
    urls: number; // in all descriptions
    referenced: number; // distinct objects
    objects: number; // under config_images/
    objectBytes: number;
    largestObject: { name: string; bytes: number } | null;
    animated: string[];
    firstFrameOnly: string[];
    missing: { config: string; object: string }[];
    cannotRework: { object: string; reason: string }[];
  };
  // What the verify step checks the database against.
  expected: {
    configsByOwner: Record<string, number>;
    configChecksum: string;
    firestoreConfigs: number;
    leftOutConfigs: number;
  };
};

// A download URL the old client put into a description, with the object
// name it points to.
const FIREBASE_IMAGE_URL =
  /https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/\s)]+\/o\/config_images%2F([^?\s)#]+)(?:\?[^\s)]*)?/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The config_images objects a description refers to, one per URL.
export function imageObjects(description: string) {
  return Array.from(description.matchAll(FIREBASE_IMAGE_URL), (m) =>
    safeDecode(m[1]),
  );
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// The old client names an object <uuid>.<extension>; the image keeps that
// uuid in Postgres.
export function imageId(object: string) {
  const id = object.replace(/\.[^.]*$/, "");
  return UUID.test(id) ? id.toLowerCase() : undefined;
}

export function featuredUids(configuration: {
  RECOMMENDED_CONFIG_PROFILE_IDS: string[];
  WORKFLOW_CONFIG_PROFILE_IDS: string[];
}): FeaturedUid[] {
  return [
    ...configuration.RECOMMENDED_CONFIG_PROFILE_IDS.map((uid) => ({
      uid,
      featured: "recommended" as const,
    })),
    ...configuration.WORKFLOW_CONFIG_PROFILE_IDS.map((uid) => ({
      uid,
      featured: "workflow" as const,
    })),
  ];
}

// One value for a set of written configs, the same whether computed from
// the plan or read back from Postgres: every column of the row, payload and
// description included. jsonb keeps no key order, so keys are sorted.
export function configChecksum(rows: ConfigRow[]) {
  const hash = createHash("sha256");
  for (const row of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const columns: ConfigRow = {
      id: row.id,
      ownerId: row.ownerId,
      name: row.name,
      description: row.description,
      target: row.target,
      kind: row.kind,
      version: row.version,
      payload: row.payload,
      files: row.files,
      virtualPath: row.virtualPath,
      displayName: row.displayName,
      public: row.public,
      createdAt: row.createdAt,
      modifiedAt: row.modifiedAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
    hash.update(canonical(columns));
    hash.update("\n");
  }
  return hash.digest("hex");
}

// JSON with sorted keys and dates as ISO strings, for comparing a row as
// planned with the same row read back.
export function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function rawIdFor(account: Account, providerId: string) {
  return account.providerUserInfo?.find((p) => p.providerId === providerId)
    ?.rawId;
}

function accountTime(account: Account) {
  const ms = Number(account.createdAt);
  return Number.isFinite(ms) ? ms : Infinity;
}

function toDate(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const KINDS = new Set(["profile", "preset", "snippet"]);

export function planMigration(
  data: FirebaseData,
  uidMap: UidMap,
  featured: FeaturedUid[],
  reworked: Map<string, ReworkedImage>,
  options: Options,
): Plan {
  const blocking: string[] = [];

  // Accounts to Keycloak ids: the Keycloak identity, else the old identity
  // through the uid map, else left out.
  const byKeycloak: string[] = [];
  const byUidMap: string[] = [];
  const disagreements: Plan["accounts"]["disagreements"] = [];
  const leftOut = new Map<string, LeftOutAccount>();
  const userOf = new Map<string, string>(); // Firebase uid to Keycloak id
  const accountByUid = new Map(data.accounts.map((a) => [a.localId, a]));

  for (const account of data.accounts) {
    const uid = account.localId;
    const keycloak = rawIdFor(account, options.provider);
    const legacy = rawIdFor(account, options.legacyProvider);
    const mapped =
      legacy && Object.hasOwn(uidMap, legacy) ? uidMap[legacy] : undefined;
    if (keycloak && mapped && keycloak.toLowerCase() !== mapped.toLowerCase()) {
      disagreements.push({ uid, keycloak, uidMap: mapped });
    }
    const target = keycloak || mapped;
    if (!target) {
      leftOut.set(uid, {
        uid,
        username: !!str(data.users[uid]?.username),
        configs: 0,
        publicConfigs: 0,
        images: 0,
      });
      continue;
    }
    if (!UUID.test(target)) {
      blocking.push(`account ${uid} maps to ${target}, which is not a UUID`);
      continue;
    }
    (keycloak ? byKeycloak : byUidMap).push(uid);
    userOf.set(uid, target.toLowerCase());
  }

  // Accounts that share a Keycloak id become one user.
  const groups = new Map<string, Account[]>();
  for (const [uid, user] of userOf) {
    groups.set(user, [...(groups.get(user) ?? []), accountByUid.get(uid)!]);
  }
  const users = new Map<string, UserRow>();
  const merged: Plan["accounts"]["merged"] = [];
  for (const [id, accounts] of groups) {
    accounts.sort(
      (a, b) =>
        accountTime(a) - accountTime(b) || (a.localId < b.localId ? -1 : 1),
    );
    const uids = accounts.map((a) => a.localId);
    if (uids.length > 1) merged.push({ user: id, accounts: uids });
    const oldest = accountTime(accounts[0]);
    users.set(id, {
      id,
      username: null,
      featured: null,
      createdAt: Number.isFinite(oldest) ? new Date(oldest) : new Date(),
      accounts: uids,
    });
  }

  // Usernames: the users document names it, the usernames document claims
  // it. Where they disagree it is reported; the users document is what the
  // old client showed.
  const inconsistent: Plan["usernames"]["inconsistent"] = [];
  for (const [uid, doc] of Object.entries(data.users)) {
    const username = str(doc.username);
    if (!username) continue;
    const claim = data.usernames[username];
    if (!claim) {
      inconsistent.push({ uid, username, reason: "no usernames document" });
    } else if (claim.uid !== uid) {
      inconsistent.push({
        uid,
        username,
        reason: "its usernames document names another account",
      });
    }
  }
  for (const [username, doc] of Object.entries(data.usernames)) {
    const uid = str(doc.uid);
    if (uid && str(data.users[uid]?.username) !== username) {
      inconsistent.push({
        uid,
        username,
        reason: "the account's users document does not name it",
      });
    }
  }

  // A merged user keeps the oldest account's username.
  const conflicts: Plan["usernames"]["conflicts"] = [];
  for (const user of users.values()) {
    const named = user.accounts.filter((uid) => str(data.users[uid]?.username));
    if (named.length === 0) continue;
    user.username = str(data.users[named[0]].username)!;
    if (named.length > 1) {
      conflicts.push({
        user: user.id,
        kept: named[0],
        dropped: named.slice(1),
      });
    }
  }
  // A name two users would get goes to the one its usernames document
  // names, else to the oldest.
  const holders = new Map<string, UserRow[]>();
  for (const user of users.values()) {
    if (user.username) {
      holders.set(user.username, [...(holders.get(user.username) ?? []), user]);
    }
  }
  for (const [username, claimants] of holders) {
    if (claimants.length < 2) continue;
    const claimedBy = userOf.get(str(data.usernames[username]?.uid) ?? "");
    const keeper =
      claimants.find((u) => u.id === claimedBy) ??
      [...claimants].sort((a, b) => +a.createdAt - +b.createdAt)[0];
    for (const user of claimants) {
      if (user === keeper) continue;
      conflicts.push({
        user: user.id,
        kept: keeper.accounts[0],
        dropped: user.accounts,
      });
      user.username = null;
    }
  }

  // Featured owners.
  const featuredReport: Plan["featured"] = [];
  for (const { uid, featured: kind } of featured) {
    const id = userOf.get(uid);
    featuredReport.push({ uid, featured: kind, user: id });
    if (!id) {
      blocking.push(`featured uid ${uid} has no Keycloak id`);
      continue;
    }
    const user = users.get(id)!;
    user.featured ??= kind;
  }

  // Configs, oldest first, so an image used by several configs belongs to
  // the owner of the first.
  const configsReport: Plan["configsReport"] = {
    total: 0,
    public: 0,
    bytes: 0,
    largest: null,
    accessNotOwner: [],
    ownerWithoutAccount: [],
    unreadable: [],
    leftOut: 0,
    potentiometer: 0,
    vsn1: 0,
  };
  const imagesReport: Plan["imagesReport"] = {
    urls: 0,
    referenced: 0,
    objects: data.objects.length,
    objectBytes: 0,
    largestObject: null,
    animated: [],
    firstFrameOnly: [],
    missing: [],
    cannotRework: [],
  };
  for (const object of data.objects) {
    imagesReport.objectBytes += object.size;
    if (object.size > (imagesReport.largestObject?.bytes ?? -1)) {
      imagesReport.largestObject = { name: object.name, bytes: object.size };
    }
  }
  const objectNames = new Set(data.objects.map((o) => o.name));
  const referenced = new Set<string>();
  const leftOutImages = new Map<string, Set<string>>();

  const configs: Plan["configs"] = [];
  const entries = Object.entries(data.configs).sort(
    ([a, x], [b, y]) =>
      (time(x) ?? Infinity) - (time(y) ?? Infinity) || (a < b ? -1 : 1),
  );
  for (const [firestoreId, doc] of entries) {
    configsReport.total++;
    if (doc.public === true) configsReport.public++;
    const bytes = Buffer.byteLength(JSON.stringify(doc));
    configsReport.bytes += bytes;
    if (bytes > (configsReport.largest?.bytes ?? -1)) {
      configsReport.largest = { id: firestoreId, bytes };
    }
    const description = str(doc.description) ?? "";
    const objects = imageObjects(description);
    imagesReport.urls += objects.length;
    objects.forEach((o) => referenced.add(o));

    const owner = str(doc.owner);
    const access = doc.access;
    if (!Array.isArray(access) || access.length !== 1 || access[0] !== owner) {
      configsReport.accessNotOwner.push(firestoreId);
    }
    if (!owner || !accountByUid.has(owner)) {
      configsReport.ownerWithoutAccount.push(firestoreId);
      continue;
    }
    const gone = leftOut.get(owner);
    if (gone) {
      configsReport.leftOut++;
      gone.configs++;
      if (doc.public === true) gone.publicConfigs++;
      const set = leftOutImages.get(owner) ?? new Set();
      objects.forEach((o) => set.add(o));
      leftOutImages.set(owner, set);
      continue;
    }
    const ownerId = userOf.get(owner);
    if (!ownerId) continue; // a blocking id problem, already reported

    const row = configRow(firestoreId, doc, ownerId);
    if ("reason" in row) {
      configsReport.unreadable.push({ id: firestoreId, reason: row.reason });
      blocking.push(`config ${firestoreId} cannot be read: ${row.reason}`);
      continue;
    }
    if (row.target === "potentiometer") {
      row.target = "potmeter";
      configsReport.potentiometer++;
    }
    if (row.target === "VSN1") {
      row.target = "VSN1L";
      configsReport.vsn1++;
    }
    configs.push(row);
  }
  for (const [uid, set] of leftOutImages) leftOut.get(uid)!.images = set.size;
  imagesReport.referenced = referenced.size;

  // Images in the descriptions of migrated configs: copied under their own
  // uuid and the URL rewritten. One that cannot be copied keeps its old URL
  // and is reported.
  const images = new Map<string, ImageRow>();
  const reported = new Set<string>();
  for (const config of configs) {
    config.description = config.description.replace(
      FIREBASE_IMAGE_URL,
      (url, encoded: string) => {
        const object = safeDecode(encoded);
        const id = imageId(object);
        const result = reworked.get(object);
        if (!objectNames.has(object)) {
          imagesReport.missing.push({ config: config.firestoreId, object });
          return url;
        }
        if (!id || !result?.image) {
          if (!reported.has(object)) {
            reported.add(object);
            imagesReport.cannotRework.push({
              object,
              reason: !id
                ? "its name is not a uuid"
                : (result?.refused ?? "not read"),
            });
          }
          return url;
        }
        if (!images.has(id)) {
          images.set(id, {
            id,
            ownerId: config.ownerId,
            object,
            ...result.image,
          });
          if (result.animated) imagesReport.animated.push(object);
          if (result.firstFrameOnly) imagesReport.firstFrameOnly.push(object);
        }
        return `${options.imageBase}/${id}`;
      },
    );
  }
  const configsByOwner: Record<string, number> = {};
  for (const config of configs) {
    configsByOwner[config.ownerId] = (configsByOwner[config.ownerId] ?? 0) + 1;
  }

  return {
    users: [...users.values()],
    configs,
    images: [...images.values()],
    blocking,
    accounts: {
      total: data.accounts.length,
      byKeycloak,
      byUidMap,
      disagreements,
      leftOut: [...leftOut.values()],
      merged,
    },
    usernames: { conflicts, inconsistent },
    configsReport,
    featured: featuredReport,
    imagesReport,
    expected: {
      configsByOwner,
      configChecksum: configChecksum(configs),
      firestoreConfigs: configsReport.total,
      leftOutConfigs:
        configsReport.leftOut +
        configsReport.ownerWithoutAccount.length +
        configsReport.unreadable.length,
    },
  };
}

function time(doc: FirestoreDoc) {
  return (toDate(doc.createdAt) ?? toDate(doc.modifiedAt))?.getTime();
}

// A Firestore config document as a row of editor_configs, or why it cannot
// be one. The id is computed from the Firestore id; access is dropped.
function configRow(
  firestoreId: string,
  doc: FirestoreDoc,
  ownerId: string,
): (ConfigRow & { firestoreId: string }) | { reason: string } {
  const name = str(doc.name);
  const target = str(doc.type);
  const kind = str(doc.configType);
  const modifiedAt = toDate(doc.modifiedAt) ?? toDate(doc.createdAt);
  if (name === undefined) return { reason: "no name" };
  if (!target) return { reason: "no type" };
  if (!kind || !KINDS.has(kind)) return { reason: "no valid configType" };
  if (doc.configs === undefined) return { reason: "no configs" };
  if (!modifiedAt) return { reason: "no modifiedAt" };
  const version =
    doc.version && typeof doc.version === "object" ? doc.version : null;
  return {
    firestoreId,
    id: configId(firestoreId),
    ownerId,
    name,
    description: str(doc.description) ?? "",
    target,
    kind,
    version,
    payload: doc.configs,
    files: Array.isArray(doc.files) ? doc.files : null,
    virtualPath: str(doc.virtualPath) ?? "",
    displayName: str(doc.displayName) ?? null,
    public: doc.public === true,
    createdAt: toDate(doc.createdAt) ?? modifiedAt,
    modifiedAt,
    // The list is ordered by this; the copy keeps the config's own time.
    updatedAt: modifiedAt,
    deletedAt: null,
  };
}
