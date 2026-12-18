// The client of the Profile Cloud API, and the only place that calls fetch.
// Every call goes through execute(): it adds the base URL, the headers and
// the current token, parses the answer, turns every failure into an
// ApiError and, on a 401, waits for the editor's next token and retries once
// if that token is for the same user.
//
// The API names three fields after the database columns: `target` is the
// file's `type`, `kind` is `configType` and `payload` is `configs`. This file
// translates; the rest of the client speaks the file format.
import { z } from "zod";
import {
  ConfigDetailSchema,
  ConfigListSchema,
  UserSchema,
  type BaseConfig,
  type CloudConfig,
  type ConfigDetail,
  type ConfigEntry,
} from "./schemas.ts";

export const PRODUCTION_HOST = "https://profile-cloud.intech.studio";

// The host the element was loaded from. The element bundled into the editor
// is not loaded from the host: its build sets PUBLIC_BUNDLED, and it calls
// the production host.
export function apiHost(moduleUrl: string, bundled: boolean) {
  if (bundled) return PRODUCTION_HOST;
  try {
    const url = new URL(moduleUrl);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.origin;
    }
  } catch {
    // Not a URL: fall through.
  }
  return PRODUCTION_HOST;
}

export class ApiError extends Error {
  // 0 when there was no answer: no network, or the call was cancelled.
  readonly status: number;
  readonly cancelled: boolean;

  constructor(status: number, message: string, cancelled = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.cancelled = cancelled;
  }
}

// The user a token is for, read without checking it; the server checks it.
export function tokenUser(token: string): string | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return typeof claims?.sub === "string" && claims.sub
      ? claims.sub
      : undefined;
  } catch {
    return undefined;
  }
}

// Who the client is calling as. Every call started under one identity is
// cancelled when it ends, so no answer for one user lands in another's list.
type Identity = {
  userId: string | undefined;
  token: string | undefined;
  controller: AbortController;
};

type Options = {
  baseUrl: string;
  fetch?: typeof fetch;
  // How long a call that got 401 waits for the editor's next token.
  tokenWaitMs?: number;
};

type Body = unknown;

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient(options: Options) {
  const doFetch = options.fetch ?? ((...args) => fetch(...args));
  const tokenWaitMs = options.tokenWaitMs ?? 30_000;
  let identity: Identity = anonymous();
  const userListeners = new Set<(userId: string | undefined) => void>();
  const tokenWaiters = new Set<() => void>();

  function anonymous(): Identity {
    return {
      userId: undefined,
      token: undefined,
      controller: new AbortController(),
    };
  }

  function changeIdentity(next: Identity) {
    identity.controller.abort();
    identity = next;
    userListeners.forEach((listener) => listener(next.userId));
  }

  // The editor posted a token: a refreshed one for the same user, or a
  // change of user (a sign-in, or another account without a sign-out in
  // between).
  function signIn(token: string) {
    const userId = tokenUser(token);
    if (!userId) return;
    if (userId === identity.userId) {
      identity.token = token;
    } else {
      changeIdentity({ userId, token, controller: new AbortController() });
    }
    tokenWaiters.forEach((wake) => wake());
  }

  function signOut() {
    if (identity.userId !== undefined) changeIdentity(anonymous());
    tokenWaiters.forEach((wake) => wake());
  }

  // Resolves with a token for this identity's user other than the one that
  // was sent, or undefined when the user changed or no token came in time.
  // A token that came while the refused call was on its way counts: it is
  // used at once.
  function nextToken(waiting: Identity, sentToken: string | undefined) {
    return new Promise<string | undefined>((resolve) => {
      const finish = (token: string | undefined) => {
        clearTimeout(timer);
        tokenWaiters.delete(wake);
        resolve(token);
      };
      const wake = () => {
        if (identity !== waiting) finish(undefined);
        else if (identity.token !== sentToken) finish(identity.token);
      };
      const timer = setTimeout(() => finish(undefined), tokenWaitMs);
      tokenWaiters.add(wake);
      wake();
    });
  }

  async function send(
    method: string,
    path: string,
    body: Body,
    token: string | undefined,
    signal: AbortSignal,
  ) {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload: BodyInit | undefined;
    if (body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    try {
      return await doFetch(`${options.baseUrl}/v1${path}`, {
        method,
        headers,
        body: payload,
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw new ApiError(0, "cancelled", true);
      throw new ApiError(0, `Profile Cloud cannot be reached. ${e}`);
    }
  }

  async function execute<T>(
    method: string,
    path: string,
    schema?: z.ZodType<T>,
    body?: Body,
  ): Promise<T> {
    const caller = identity;
    const { signal } = caller.controller;
    const sentToken = caller.token;
    let response = await send(method, path, body, sentToken, signal);
    if (response.status === 401 && caller.userId) {
      const token = await nextToken(caller, sentToken);
      // Another user signed in meanwhile: this call is to be forgotten.
      if (signal.aborted) throw new ApiError(0, "cancelled", true);
      if (!token) {
        // No token came in time: show the signed-out state.
        signOut();
        throw new ApiError(401, "Signed out of Profile Cloud.");
      }
      response = await send(method, path, body, token, signal);
    }
    let parsed: unknown;
    try {
      const text = await response.text();
      parsed = text ? JSON.parse(text) : undefined;
    } catch (e) {
      if (signal.aborted) throw new ApiError(0, "cancelled", true);
      parsed = undefined;
    }
    if (signal.aborted) throw new ApiError(0, "cancelled", true);
    if (!response.ok) {
      const error = (parsed as { error?: unknown } | undefined)?.error;
      throw new ApiError(
        response.status,
        typeof error === "string" ? error : `HTTP ${response.status}`,
      );
    }
    return schema ? schema.parse(parsed) : (parsed as T);
  }

  // Asks whether a username can still be chosen.
  const AvailableSchema = z.object({ available: z.boolean() });
  const StateSchema = z.object({ state: z.string() });
  const ImageSchema = z.object({ url: z.string() });

  return {
    execute,
    signIn,
    signOut,
    userId: () => identity.userId,
    // Called with the new user id (undefined when signed out) on every
    // change of user.
    onUserChange(listener: (userId: string | undefined) => void) {
      userListeners.add(listener);
      return () => userListeners.delete(listener);
    },

    async listConfigs(query: { q?: string; owner?: string } = {}) {
      const params = new URLSearchParams();
      if (query.q) params.set("q", query.q);
      if (query.owner) params.set("owner", query.owner);
      const search = params.size ? `?${params}` : "";
      const list = await execute("GET", `/configs${search}`, ConfigListSchema);
      return { configs: list.configs.map(fromEntry), state: list.state };
    },
    async configState() {
      return (await execute("GET", "/configs/state", StateSchema)).state;
    },
    async getConfig(id: string) {
      const path = `/configs/${encodeURIComponent(id)}`;
      return fromDetail(await execute("GET", path, ConfigDetailSchema));
    },
    async putConfig(id: string, config: BaseConfig) {
      const path = `/configs/${encodeURIComponent(id)}`;
      const body = toUpload(config);
      return fromDetail(await execute("PUT", path, ConfigDetailSchema, body));
    },
    async publishConfig(id: string, isPublic: boolean) {
      const path = `/configs/${encodeURIComponent(id)}`;
      const body = { public: isPublic };
      return fromDetail(await execute("PATCH", path, ConfigDetailSchema, body));
    },
    async deleteConfig(id: string) {
      await execute("DELETE", `/configs/${encodeURIComponent(id)}`);
    },
    me() {
      return execute("GET", "/me", UserSchema);
    },
    chooseUsername(username: string) {
      return execute("PUT", "/me/username", UserSchema, { username });
    },
    async usernameAvailable(name: string) {
      const path = `/usernames/${encodeURIComponent(name)}`;
      return (await execute("GET", path, AvailableSchema)).available;
    },
    async uploadImage(image: Blob) {
      return (await execute("POST", "/images", ImageSchema, image)).url;
    },
    async deleteImage(url: string) {
      const id = url.split("/v1/images/")[1];
      if (id) await execute("DELETE", `/images/${encodeURIComponent(id)}`);
    },
  };
}

// A list entry: no description, payload or files until the detail is
// fetched.
export function fromEntry(entry: ConfigEntry): CloudConfig {
  return {
    id: entry.id,
    name: entry.name,
    description: "",
    type: entry.target,
    configType: entry.kind,
    version: entry.version ?? undefined,
    configs: undefined,
    virtualPath: entry.virtualPath,
    displayName: entry.displayName ?? undefined,
    owner: entry.owner,
    ownerName: entry.ownerName,
    featured: entry.featured,
    public: entry.public,
    createdAt: entry.createdAt,
    modifiedAt: entry.modifiedAt,
    updatedAt: entry.updatedAt,
    summary: entry.summary,
    light: true,
  };
}

export function fromDetail(detail: ConfigDetail): CloudConfig {
  return {
    id: detail.id,
    name: detail.name,
    description: detail.description,
    type: detail.target,
    configType: detail.kind,
    version: detail.version ?? undefined,
    configs: detail.payload,
    files: detail.files ?? undefined,
    virtualPath: detail.virtualPath,
    displayName: detail.displayName ?? undefined,
    owner: detail.owner,
    ownerName: detail.ownerName,
    featured: detail.featured,
    public: detail.public,
    createdAt: detail.createdAt,
    modifiedAt: detail.modifiedAt,
    updatedAt: detail.updatedAt,
    light: false,
  };
}

// The body of PUT /configs/:id.
export function toUpload(config: BaseConfig) {
  return {
    name: config.name,
    description: config.description ?? "",
    target: config.type,
    kind: config.configType,
    version: config.version ?? null,
    payload: config.configs,
    files: config.files ?? null,
    virtualPath: config.virtualPath ?? "",
    displayName: config.displayName ?? null,
    createdAt: config.createdAt,
    modifiedAt: config.modifiedAt,
  };
}

// The client of the element and of the page.
export const api = createApiClient({
  baseUrl: apiHost(import.meta.url, import.meta.env?.PUBLIC_BUNDLED === "true"),
});
