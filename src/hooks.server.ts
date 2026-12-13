import { building } from "$app/environment";
import { env } from "$env/dynamic/private";
import { bearerToken, verifyToken } from "$lib/server/auth.ts";
import { connect, migrateDatabase, type Database } from "$lib/server/db.ts";
import { ensureUser } from "$lib/server/users.ts";
import { json, type Handle, type ServerInit } from "@sveltejs/kit";
import { createRemoteJWKSet, errors } from "jose";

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

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.db = db;
  const token = bearerToken(event.request.headers.get("authorization"));
  if (token) {
    const userId = await verifyToken(token, keys, issuer).catch((e) => {
      // A failed check is the client's problem; anything else, such as
      // Keycloak being unreachable, is ours.
      if (e instanceof errors.JOSEError) return undefined;
      throw e;
    });
    if (!userId) return json({ error: "invalid token" }, { status: 401 });
    await ensureUser(db, userId);
    event.locals.userId = userId;
  }
  return resolve(event);
};
