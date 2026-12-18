// Writes a migration plan into Postgres in one transaction, and checks the
// database against the plan afterwards.
import { sql } from "drizzle-orm";
import { indexRow } from "../src/lib/configIndex.ts";
import type { Database } from "../src/lib/server/db.ts";
import { getImage, putImage } from "../src/lib/server/images.ts";
import {
  editorConfigIndex,
  editorConfigs,
  users,
} from "../src/lib/server/schema.ts";
import { canonical, configChecksum, type Plan } from "./migration-plan.ts";

const CHUNK = 500;

type Queryable = Pick<Database, "execute">;

export async function isEmpty(db: Queryable) {
  const { rows } = await db.execute<{ n: string }>(sql`
    select (select count(*) from users) + (select count(*) from editor_configs)
      + (select count(*) from editor_config_index) + (select count(*) from images) as n`);
  return Number(rows[0].n) === 0;
}

export class NotEmpty extends Error {
  constructor() {
    super("The database is not empty. Pass --reset to empty it first.");
  }
}

// Everything or nothing. With reset the tables are emptied in the same
// transaction.
export async function writePlan(
  db: Database,
  plan: Plan,
  { reset = false } = {},
) {
  await db.transaction(async (tx) => {
    if (reset) {
      await tx.execute(
        sql`truncate users, editor_configs, editor_config_index, images`,
      );
    } else if (!(await isEmpty(tx))) {
      throw new NotEmpty();
    }
    for (const chunk of chunks(plan.users)) {
      await tx.insert(users).values(
        chunk.map((u) => ({
          id: u.id,
          username: u.username,
          featured: u.featured,
          createdAt: u.createdAt,
        })),
      );
    }
    const rows = plan.configs.map(({ firestoreId, ...row }) => row);
    for (const chunk of chunks(rows)) {
      await tx.insert(editorConfigs).values(chunk);
      // The same row the server writes on save.
      await tx.insert(editorConfigIndex).values(chunk.map(indexRow));
    }
    for (const image of plan.images) {
      await putImage(
        tx,
        image.ownerId,
        {
          contentType: "image/webp",
          width: image.width,
          height: image.height,
          data: image.data,
        },
        image.id,
      );
    }
  });
}

function* chunks<T>(items: T[]) {
  for (let i = 0; i < items.length; i += CHUNK) {
    yield items.slice(i, i + CHUNK);
  }
}

export type Check = { name: string; ok: boolean; detail: string };

// The database against the plan: counts per table and per owner, with the
// left-out configs accounted for; one index row per config, equal to what
// indexRow() makes of the config; a checksum over every column of the
// configs; every rewritten image URL answering.
export async function verify(
  db: Database,
  plan: Plan,
  options: { imageBase: string; fetchUrls?: boolean },
) {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string) =>
    checks.push({ name, ok, detail });
  const one = async (query: ReturnType<typeof sql>) =>
    Number((await db.execute<{ n: string }>(query)).rows[0].n);

  const userRows = await db
    .select({
      id: users.id,
      username: users.username,
      featured: users.featured,
    })
    .from(users);
  const expectedUsers = new Map(plan.users.map((u) => [u.id, u]));
  const wrongUsers = userRows.filter((row) => {
    const expected = expectedUsers.get(row.id);
    return (
      !expected ||
      expected.username !== row.username ||
      expected.featured !== row.featured
    );
  });
  check(
    "users",
    userRows.length === plan.users.length && wrongUsers.length === 0,
    `${userRows.length} of ${plan.users.length}, ${wrongUsers.length} with another username or featured`,
  );
  const featured = userRows.filter((u) => u.featured).length;
  const expectedFeatured = plan.users.filter((u) => u.featured).length;
  check(
    "featured users",
    featured === expectedFeatured,
    `${featured} of ${expectedFeatured}`,
  );

  const configs = await one(sql`select count(*) as n from editor_configs`);
  const { firestoreConfigs, leftOutConfigs } = plan.expected;
  check(
    "configs",
    configs === plan.configs.length &&
      configs === firestoreConfigs - leftOutConfigs,
    `${configs} = ${firestoreConfigs} in Firestore - ${leftOutConfigs} left out`,
  );

  const perOwner = await db.execute<{ owner_id: string; n: string }>(
    sql`select owner_id, count(*) as n from editor_configs group by owner_id`,
  );
  const owners = new Map(perOwner.rows.map((r) => [r.owner_id, Number(r.n)]));
  const expectedOwners = Object.entries(plan.expected.configsByOwner);
  const wrongOwners = expectedOwners.filter(
    ([owner, n]) => owners.get(owner) !== n,
  ).length;
  check(
    "configs per owner",
    wrongOwners === 0 && owners.size === expectedOwners.length,
    `${owners.size} owners, ${wrongOwners} with another count`,
  );

  // Every config read back, and its index row as the server would write it
  // from that config.
  const rows = await db.select().from(editorConfigs);
  const indexRows = new Map(
    (await db.select().from(editorConfigIndex)).map((r) => [r.id, r]),
  );
  const withoutIndex = rows.filter((r) => !indexRows.has(r.id)).length;
  const stale = rows.filter((r) => {
    const row = indexRows.get(r.id);
    return row && canonical(row) !== canonical(indexRow(r));
  }).length;
  check(
    "one index row per config, as indexRow() makes it",
    indexRows.size === configs && withoutIndex === 0 && stale === 0,
    `${indexRows.size} index rows, ${withoutIndex} configs without one, ${stale} that differ`,
  );

  const checksum = configChecksum(rows);
  check(
    "config checksum, every column",
    checksum === plan.expected.configChecksum,
    checksum.slice(0, 16),
  );

  const descriptions = await db
    .select({ id: editorConfigs.id, description: editorConfigs.description })
    .from(editorConfigs);
  const expectedDescriptions = new Map(
    plan.configs.map((c) => [c.id, c.description]),
  );
  const wrongDescriptions = descriptions.filter(
    (d) => expectedDescriptions.get(d.id) !== d.description,
  ).length;
  check(
    "descriptions",
    wrongDescriptions === 0,
    `${wrongDescriptions} differ from the plan`,
  );

  const images = await one(sql`select count(*) as n from images`);
  check(
    "images",
    images === plan.images.length,
    `${images} of ${plan.images.length}`,
  );

  const base = options.imageBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const url = new RegExp(`${base}/([0-9a-f-]{36})`, "g");
  const ids = new Set(
    descriptions.flatMap((d) =>
      Array.from(d.description.matchAll(url), (m) => m[1]),
    ),
  );
  const notAnswering: string[] = [];
  for (const id of ids) {
    const image = await getImage(db, id);
    let ok = image?.contentType === "image/webp" && image.data.length > 0;
    if (ok && options.fetchUrls) {
      const res = await fetch(`${options.imageBase}/${id}`).catch(() => null);
      ok =
        res?.status === 200 && res.headers.get("content-type") === "image/webp";
      await res?.body?.cancel();
    }
    if (!ok) notAnswering.push(id);
  }
  check(
    "image URLs answering",
    notAnswering.length === 0 && ids.size === plan.images.length,
    `${ids.size} URLs${options.fetchUrls ? " fetched" : " read"}, ${notAnswering.length} not answering${notAnswering.length ? `: ${notAnswering.slice(0, 5).join(", ")}` : ""}`,
  );

  return checks;
}
