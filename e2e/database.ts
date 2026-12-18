// What a test sees of the cloud: the test server's database, read directly.

import pg from "pg";
import { DATABASE_URL } from "./env.ts";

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
