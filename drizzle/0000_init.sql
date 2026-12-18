-- Added by hand: drizzle-kit writes neither the extension nor the storage
-- setting at the end.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE "editor_config_index" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"target" text NOT NULL,
	"kind" text NOT NULL,
	"version" jsonb,
	"virtual_path" text NOT NULL,
	"display_name" text,
	"public" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"modified_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"summary" jsonb NOT NULL,
	"search_text" text NOT NULL,
	"block_names" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "editor_configs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"target" text NOT NULL,
	"kind" text NOT NULL,
	"version" jsonb,
	"payload" jsonb NOT NULL,
	"files" jsonb,
	"virtual_path" text DEFAULT '' NOT NULL,
	"display_name" text,
	"public" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"modified_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "images" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"width" smallint NOT NULL,
	"height" smallint NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "images_data_size" CHECK (octet_length("images"."data") <= 512000)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"username" text,
	"featured" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
ALTER TABLE "editor_config_index" ADD CONSTRAINT "editor_config_index_id_editor_configs_id_fk" FOREIGN KEY ("id") REFERENCES "public"."editor_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_config_index" ADD CONSTRAINT "editor_config_index_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_configs" ADD CONSTRAINT "editor_configs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "editor_config_index_search_text_idx" ON "editor_config_index" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "editor_config_index_block_names_idx" ON "editor_config_index" USING gin ("block_names" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "editor_config_index_owner_id_idx" ON "editor_config_index" USING btree ("owner_id");
--> statement-breakpoint
-- WebP is already compressed: store images without trying to compress again.
ALTER TABLE "images" ALTER COLUMN "data" SET STORAGE EXTERNAL;
