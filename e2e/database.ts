// What a test sees of the cloud: the test server's database, read directly.
// Rows written here are written the way the migration script writes them.

import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { indexRow } from "../src/lib/configIndex.ts";
import {
  editorConfigIndex,
  editorConfigs,
  users,
} from "../src/lib/server/schema.ts";
import { DATABASE_URL } from "./env.ts";

// A config as the migration script copies it from Firestore.
export interface MigratedConfig {
  id: string;
  ownerId: string;
  name: string;
  target: string;
  kind: "profile" | "preset" | "snippet";
  payload: unknown;
  modifiedAt: Date;
  public?: boolean;
  description?: string;
}

export interface ConfigRow {
  id: string;
  ownerId: string;
  name: string;
  public: boolean;
  payload: unknown;
  modifiedAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface UserRow {
  id: string;
  username: string | null;
  createdAt: Date;
}

export class Database {
  private pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });
  private db = drizzle(this.pool);

  // A user as the migration script makes them, before their first sign-in.
  async insertUser(id: string, username: string | null = null) {
    await this.db
      .insert(users)
      .values({ id, username, createdAt: new Date() })
      .onConflictDoNothing();
  }

  // A config copied from Firestore: its row and its index row, in one
  // transaction. Migrated rows carry their modified_at as updated_at.
  async insertMigratedConfig(config: MigratedConfig) {
    const row = {
      description: "",
      version: { major: "1", minor: "8", patch: "1" },
      files: null,
      virtualPath: "",
      displayName: null,
      public: false,
      createdAt: config.modifiedAt,
      updatedAt: config.modifiedAt,
      deletedAt: null,
      ...config,
    };
    await this.db.transaction(async (tx) => {
      await tx.insert(editorConfigs).values(row);
      await tx.insert(editorConfigIndex).values(indexRow(row));
    });
  }

  async user(id: string): Promise<UserRow | undefined> {
    const { rows } = await this.pool.query(
      `select id, username, created_at as "createdAt" from users where id = $1`,
      [id],
    );
    return rows[0];
  }

  // Deleted rows too: a soft delete is something a test checks.
  async configsOf(ownerId: string): Promise<ConfigRow[]> {
    const { rows } = await this.pool.query(
      `select id, owner_id as "ownerId", name, public, payload,
              modified_at as "modifiedAt", updated_at as "updatedAt",
              deleted_at as "deletedAt"
         from editor_configs where owner_id = $1 order by created_at, id`,
      [ownerId],
    );
    return rows;
  }

  async config(id: string): Promise<ConfigRow | undefined> {
    const { rows } = await this.pool.query(
      `select id, owner_id as "ownerId", name, public, payload,
              modified_at as "modifiedAt", updated_at as "updatedAt",
              deleted_at as "deletedAt"
         from editor_configs where id = $1`,
      [id],
    );
    return rows[0];
  }

  async close() {
    await this.pool.end();
  }
}
