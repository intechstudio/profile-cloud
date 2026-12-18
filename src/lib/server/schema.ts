import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

function timestamptz(name: string) {
  return timestamp(name, { withTimezone: true });
}

export const users = pgTable("users", {
  id: uuid("id").primaryKey(), // the Keycloak user id
  username: text("username").unique(), // null until chosen
  featured: text("featured"), // null, 'recommended' or 'workflow'
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

// A config saved in the editor, whatever hardware it is for. The local file
// names three fields differently: `type` is target, `configType` is kind and
// `configs` is payload.
export const editorConfigs = pgTable("editor_configs", {
  id: uuid("id").primaryKey(), // made by the client, the same as in the local file
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  target: text("target").notNull(), // the module or element type it is for, or 'snippet'
  kind: text("kind").notNull(), // 'profile', 'preset' or 'snippet'
  version: jsonb("version"), // {major, minor, patch}
  payload: jsonb("payload").notNull(), // the API does not look inside
  files: jsonb("files"),
  virtualPath: text("virtual_path").notNull().default(""),
  displayName: text("display_name"),
  public: boolean("public").notNull().default(false),
  createdAt: timestamptz("created_at").notNull(),
  // Set by the client: the modified time of the file this copy came from.
  modifiedAt: timestamptz("modified_at").notNull(),
  // Set by the server on every write; rows the migration script copies carry
  // their modified_at instead, so the list keeps its order.
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  deletedAt: timestamptz("deleted_at"),
});

// What the list shows and search looks at: one row per config that is not
// deleted, written in the same transaction as the config.
export const editorConfigIndex = pgTable(
  "editor_config_index",
  {
    id: uuid("id")
      .primaryKey()
      .references(() => editorConfigs.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    target: text("target").notNull(),
    kind: text("kind").notNull(),
    version: jsonb("version"),
    virtualPath: text("virtual_path").notNull(),
    displayName: text("display_name"),
    public: boolean("public").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    modifiedAt: timestamptz("modified_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    summary: jsonb("summary").notNull(), // what the tree needs
    searchText: text("search_text").notNull(), // one field per line
    blockNames: text("block_names").notNull(), // one name per line
  },
  (t) => [
    index("editor_config_index_search_text_idx").using(
      "gin",
      t.searchText.op("gin_trgm_ops"),
    ),
    index("editor_config_index_block_names_idx").using(
      "gin",
      t.blockNames.op("gin_trgm_ops"),
    ),
    index("editor_config_index_owner_id_idx").on(t.ownerId),
  ],
);

export const images = pgTable(
  "images",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    contentType: text("content_type").notNull(), // always image/webp
    width: smallint("width").notNull(),
    height: smallint("height").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [check("images_data_size", sql`octet_length(${t.data}) <= 512000`)],
);
