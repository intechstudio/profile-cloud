import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { indexRow } from "../configIndex.ts";
import type { ConfigUpload } from "../schemas.ts";
import type { Database } from "./db.ts";
import { editorConfigIndex, editorConfigs, users } from "./schema.ts";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Config = typeof editorConfigs.$inferSelect;

// What a caller sees: public configs and their own. The index table holds
// only configs that are not deleted.
function visible(userId: string | undefined) {
  const isPublic = eq(editorConfigIndex.public, true);
  return userId
    ? or(isPublic, eq(editorConfigIndex.ownerId, userId))!
    : isPublic;
}

// Search as Filter.ts does it: the text is split on whitespace and every word
// has to match. A word matches as part of a word, in any case, anywhere in
// search_text; a word starting with $ matches block_names instead.
export function searchConditions(q: string) {
  const conditions: SQL[] = [];
  for (const word of q.match(/\S+/g) ?? []) {
    if (word.startsWith("$")) {
      const name = word.slice(1);
      conditions.push(ilike(editorConfigIndex.blockNames, contains(name)));
      // A bare $ matches any config that uses a block at all.
      if (!name) conditions.push(ne(editorConfigIndex.blockNames, ""));
    } else {
      conditions.push(ilike(editorConfigIndex.searchText, contains(word)));
    }
  }
  return conditions;
}

function contains(word: string) {
  return `%${word.replace(/[\\%_]/g, "\\$&")}%`;
}

const ownerFields = { ownerName: users.username, featured: users.featured };

// A list entry: never the description, payload or files.
const entryFields = {
  id: editorConfigIndex.id,
  owner: editorConfigIndex.ownerId,
  ...ownerFields,
  name: editorConfigIndex.name,
  target: editorConfigIndex.target,
  kind: editorConfigIndex.kind,
  version: editorConfigIndex.version,
  public: editorConfigIndex.public,
  virtualPath: editorConfigIndex.virtualPath,
  displayName: editorConfigIndex.displayName,
  createdAt: editorConfigIndex.createdAt,
  modifiedAt: editorConfigIndex.modifiedAt,
  updatedAt: editorConfigIndex.updatedAt,
  summary: editorConfigIndex.summary,
};

export type ListOptions = {
  userId?: string;
  owner?: string; // a username
  q?: string;
};

// Exported apart from listConfigs so a test can EXPLAIN it.
export function listQuery(db: Database | Transaction, options: ListOptions) {
  const conditions = [visible(options.userId)];
  if (options.owner !== undefined) {
    conditions.push(eq(users.username, options.owner));
  }
  conditions.push(...searchConditions(options.q ?? ""));
  return db
    .select(entryFields)
    .from(editorConfigIndex)
    .innerJoin(users, eq(users.id, editorConfigIndex.ownerId))
    .where(and(...conditions))
    .orderBy(desc(editorConfigIndex.updatedAt), editorConfigIndex.id);
}

// A short value that changes whenever a config the caller can see is
// created, edited, deleted, published or unpublished: the number of them and
// the newest updated_at among them, to the microsecond.
export async function configState(
  db: Database | Transaction,
  userId: string | undefined,
) {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      newest: sql<string>`coalesce((extract(epoch from max(${editorConfigIndex.updatedAt})) * 1000000)::bigint, 0)::text`,
    })
    .from(editorConfigIndex)
    .where(visible(userId));
  return `${row.count.toString(36)}-${BigInt(row.newest).toString(36)}`;
}

// The list and its state, read from one snapshot so they agree.
export async function listConfigs(db: Database, options: ListOptions) {
  return db.transaction(
    async (tx) => ({
      configs: await listQuery(tx, options),
      state: await configState(tx, options.userId),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// One config in full, if the caller may see it. A deleted config is not
// found.
export async function getConfig(
  db: Database | Transaction,
  id: string,
  userId: string | undefined,
) {
  const { deletedAt, ownerId, ...columns } = getTableColumns(editorConfigs);
  const isPublic = eq(editorConfigs.public, true);
  const [config] = await db
    .select({ ...columns, owner: ownerId, ...ownerFields })
    .from(editorConfigs)
    .innerJoin(users, eq(users.id, editorConfigs.ownerId))
    .where(
      and(
        eq(editorConfigs.id, id),
        isNull(deletedAt),
        userId ? or(isPublic, eq(ownerId, userId)) : isPublic,
      ),
    );
  return config;
}

async function writeIndex(tx: Transaction, config: Config) {
  const { id, ...row } = indexRow(config);
  await tx
    .insert(editorConfigIndex)
    .values({ id, ...row })
    .onConflictDoUpdate({ target: editorConfigIndex.id, set: row });
}

export type SaveResult =
  | {
      created: boolean;
      config: NonNullable<Awaited<ReturnType<typeof getConfig>>>;
    }
  | "taken";

// Creates the config with this id, or replaces the caller's own. A deleted
// one comes back, private. An id that belongs to another user's config is
// "taken".
export async function saveConfig(
  db: Database,
  id: string,
  userId: string,
  upload: ConfigUpload,
): Promise<SaveResult> {
  return db.transaction(async (tx) => {
    const fields = {
      name: upload.name,
      description: upload.description,
      target: upload.target,
      kind: upload.kind,
      version: upload.version ?? null,
      payload: upload.payload,
      files: upload.files ?? null,
      virtualPath: upload.virtualPath,
      displayName: upload.displayName ?? null,
      modifiedAt: upload.modifiedAt,
      updatedAt: sql`now()`,
      deletedAt: null,
    };
    const [saved] = await tx
      .insert(editorConfigs)
      .values({
        id,
        ownerId: userId,
        ...fields,
        createdAt: upload.createdAt ?? new Date(),
        public: false,
      })
      .onConflictDoUpdate({
        target: editorConfigs.id,
        set: {
          ...fields,
          ...(upload.createdAt && { createdAt: upload.createdAt }),
          public: sql`${editorConfigs.public} and ${editorConfigs.deletedAt} is null`,
        },
        setWhere: eq(editorConfigs.ownerId, userId),
      })
      .returning({
        ...getTableColumns(editorConfigs),
        created: sql<boolean>`xmax = 0`,
      });
    if (!saved) return "taken";
    const { created, ...config } = saved;
    await writeIndex(tx, config);
    return { created, config: (await getConfig(tx, id, userId))! };
  });
}

export type ChangeResult = "done" | "not found" | "not yours";

// Runs change on the caller's own config, if it exists and is not deleted.
async function changeOwn(
  db: Database,
  id: string,
  userId: string,
  change: (tx: Transaction) => Promise<unknown>,
): Promise<ChangeResult> {
  return db.transaction(async (tx) => {
    const [config] = await tx
      .select({ ownerId: editorConfigs.ownerId })
      .from(editorConfigs)
      .where(and(eq(editorConfigs.id, id), isNull(editorConfigs.deletedAt)))
      .for("update");
    if (!config) return "not found";
    if (config.ownerId !== userId) return "not yours";
    await change(tx);
    return "done";
  });
}

export function setPublic(
  db: Database,
  id: string,
  userId: string,
  value: boolean,
) {
  return changeOwn(db, id, userId, async (tx) => {
    const [config] = await tx
      .update(editorConfigs)
      .set({ public: value, updatedAt: sql`now()` })
      .where(eq(editorConfigs.id, id))
      .returning();
    await writeIndex(tx, config);
  });
}

// A soft delete: the row stays, private, and leaves the index.
export function deleteConfig(db: Database, id: string, userId: string) {
  return changeOwn(db, id, userId, async (tx) => {
    await tx
      .update(editorConfigs)
      .set({ public: false, deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(editorConfigs.id, id));
    await tx.delete(editorConfigIndex).where(eq(editorConfigIndex.id, id));
  });
}
