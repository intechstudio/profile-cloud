import { z } from "zod";

export const ConfigFileSchema = z.object({
  name: z.string(),
  content: z.string(),
  mimeType: z.string().optional(),
});

export type ConfigFile = z.infer<typeof ConfigFileSchema>;

export const BaseConfigSchema = z.object({
  id: z.string(),
  modifiedAt: z.coerce.date().default(new Date()),
  createdAt: z.coerce.date().optional(),
  name: z.string(),
  description: z.string(),
  type: z.string(),
  /*type: z.union([
    z.nativeEnum(ElementType),
    z.nativeEnum(ModuleType),
    z.literal("snippet"),
  ]),*/
  version: z
    .object({
      major: z.string(),
      minor: z.string(),
      patch: z.string(),
    })
    .optional(),
  configType: z.enum(["profile", "preset", "snippet"]),
  configs: z.any(),
  owner: z.string().optional(),
  virtualPath: z.string().optional(),
  temporaryGraphPath: z.string().optional(),
  displayName: z.string().optional(),
  files: z.array(ConfigFileSchema).optional(),
});

export type BaseConfig = z.infer<typeof BaseConfigSchema>;

// What the client keeps of a cloud config. A list entry is light: it has
// no description, payload or files until its detail is fetched.
export type CloudConfig = Omit<BaseConfig, "owner"> & {
  owner: string;
  ownerName: string | null;
  featured: "recommended" | "workflow" | null;
  public: boolean;
  updatedAt: Date;
  summary?: ConfigSummary;
  light: boolean;
};

// An item of the list: a local file, a cloud config, or both under one id.
export type Config = BaseConfig & {
  isEditable: boolean;
  // Where the config is: a file on this computer, a cloud copy, or both.
  // A file's cloud copy counts only when it is the signed-in user's own.
  onComputer: boolean;
  inCloud: boolean;
  public?: boolean;
  ownerName?: string | null;
  featured?: "recommended" | "workflow" | null;
  updatedAt?: Date;
  summary?: ConfigSummary;
  // True while the description, payload and files are not loaded.
  light?: boolean;
};

export const LocalConfigSchema = BaseConfigSchema.extend({
  cloudId: z.string().optional(),
  fileName: z.string(),
  // The file's modified time in milliseconds, as the editor reads it. An
  // editor from before the move off Firebase does not send it.
  fileModifiedAt: z.number().optional(),
});

export type LocalConfig = z.infer<typeof LocalConfigSchema>;

// The API (/v1) names three fields after the database columns: `target` is
// the file's `type`, `kind` is `configType` and `payload` is `configs`. The
// client translates in its API client.

export const ConfigKindSchema = z.enum(["profile", "preset", "snippet"]);

const VersionSchema = z.object({
  major: z.string(),
  minor: z.string(),
  patch: z.string(),
});

// The body of PUT /v1/configs/:id. The id is in the path; the owner is the
// signed-in user; publishing is PATCH.
export const ConfigUploadSchema = z.object({
  name: z.string(),
  description: z.string().default(""),
  target: z.string().min(1),
  kind: ConfigKindSchema,
  version: VersionSchema.nullish(),
  payload: z.unknown().refine((v) => v != null, "Required"),
  files: z.array(ConfigFileSchema).nullish(),
  virtualPath: z.string().default(""),
  displayName: z.string().nullish(),
  createdAt: z.coerce.date().optional(),
  // The modified time of the file this copy is uploaded from.
  modifiedAt: z.coerce.date(),
});

export type ConfigUpload = z.infer<typeof ConfigUploadSchema>;

// The body of PATCH /v1/configs/:id.
export const ConfigPublishSchema = z.object({ public: z.boolean() });

// What the tree needs from a config without its payload: the presets inside
// a profile, and the number and total size of its files.
export const ConfigSummarySchema = z.object({
  presets: z.array(
    z.object({ element: z.number(), type: z.string(), name: z.string() }),
  ),
  files: z.object({ count: z.number(), size: z.number() }),
});

export type ConfigSummary = z.infer<typeof ConfigSummarySchema>;

const ConfigOwnerFields = {
  id: z.string(),
  owner: z.string(),
  ownerName: z.string().nullable(), // null until the owner picks a username
  featured: z.enum(["recommended", "workflow"]).nullable(),
  public: z.boolean(),
  createdAt: z.coerce.date(),
  modifiedAt: z.coerce.date(),
  updatedAt: z.coerce.date(), // set by the server on every write
};

// An entry of GET /v1/configs: no description, payload or files.
export const ConfigEntrySchema = z.object({
  ...ConfigOwnerFields,
  name: z.string(),
  target: z.string(),
  kind: ConfigKindSchema,
  version: VersionSchema.nullable(),
  virtualPath: z.string(),
  displayName: z.string().nullable(),
  summary: ConfigSummarySchema,
});

export type ConfigEntry = z.infer<typeof ConfigEntrySchema>;

export const ConfigListSchema = z.object({
  configs: z.array(ConfigEntrySchema),
  state: z.string(),
});

// GET /v1/configs/:id: the whole config.
export const ConfigDetailSchema = z.object({
  ...ConfigOwnerFields,
  name: z.string(),
  description: z.string(),
  target: z.string(),
  kind: ConfigKindSchema,
  version: VersionSchema.nullable(),
  payload: z.unknown(),
  files: z.array(ConfigFileSchema).nullable(),
  virtualPath: z.string(),
  displayName: z.string().nullable(),
});

export type ConfigDetail = z.infer<typeof ConfigDetailSchema>;

// 3 to 15 characters, as in Firestore. Names that differ only by case are
// different names.
export const UsernameSchema = z.string().min(3).max(15);

export const UserSchema = z.object({
  id: z.string(),
  username: z.string().nullable(),
  featured: z.enum(["recommended", "workflow"]).nullable(),
  createdAt: z.coerce.date(),
});
