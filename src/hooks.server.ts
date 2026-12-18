import { building } from "$app/environment";
import { env } from "$env/dynamic/private";
import { bearerToken, verifyToken } from "$lib/server/auth.ts";
import { connect, migrateDatabase, type Database } from "$lib/server/db.ts";
import { ensureUser } from "$lib/server/users.ts";
import { json, type Handle, type ServerInit } from "@sveltejs/kit";
import { createRemoteJWKSet } from "jose";

let db: Database;
let keys: ReturnType<typeof createRemoteJWKSet>;
let issuer: string;

function requiredEnv(name: string) {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// Not while building: the build loads the server to prerender, without a
// database.
export const init: ServerInit = async () => {
  if (building) return;
  issuer = requiredEnv("OIDC_ISSUER");
  // OIDC_JWKS_URL is set only where Keycloak is reached at another address
  // than its issuer, as from inside the local app container.
  const jwksUrl =
    env.OIDC_JWKS_URL || `${issuer}/protocol/openid-connect/certs`;
  keys = createRemoteJWKSet(new URL(jwksUrl));
  db = connect(requiredEnv("DATABASE_URL"));
  await migrateDatabase(db);
};

// The element runs inside the editor's page, so every call is cross-origin.
// Any origin may call: the API reads only the bearer header and sets no
// cookies.
const CORS = { "Access-Control-Allow-Origin": "*" };
const PREFLIGHT = {
  ...CORS,
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response) {
  try {
    for (const [name, value] of Object.entries(CORS)) {
      response.headers.set(name, value);
    }
    return response;
  } catch {
    // Headers of some responses cannot be changed: copy those.
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(CORS)) {
      copy.headers.set(name, value);
    }
    return copy;
  }
}

// Every answer carries the CORS headers, the 401 for a bad token included, so
// the client can see it and wait for a new token.
export const handle: Handle = async ({ event, resolve }) => {
  if (event.request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: PREFLIGHT });
  }
  event.locals.db = db;
  const token = bearerToken(event.request.headers.get("authorization"));
  if (token) {
    let userId: string | undefined;
    try {
      userId = await verifyToken(token, keys, issuer);
      if (userId) await ensureUser(db, userId);
    } catch (e) {
      // The realm's keys or the database could not be reached: not the
      // token's fault, so not a 401.
      console.error(e);
      return withCors(
        json({ error: "sign-in could not be checked" }, { status: 503 }),
      );
    }
    if (!userId) {
      return withCors(json({ error: "invalid token" }, { status: 401 }));
    }
    event.locals.userId = userId;
  }
  return withCors(await resolve(event));
};
