import { errors, jwtVerify, type JWTVerifyGetKey } from "jose";

// The editor signs in with this Keycloak client and sends its ID token.
export const AUDIENCE = "grid-editor";

export function bearerToken(authorization: string | null) {
  const match = authorization?.match(/^Bearer +(\S+)$/i);
  return match?.[1];
}

// Trouble reaching or reading the realm's keys: our problem, not the token's.
const KEY_SET_ERRORS = new Set([
  "ERR_JOSE_GENERIC", // the key set answered with something other than 200
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
]);

// Checks signature, issuer, audience and expiry, and returns the user id, or
// undefined for a token that fails a check. Throws when the keys cannot be
// fetched or read, so that is not mistaken for a bad token.
export async function verifyToken(
  token: string,
  keys: JWTVerifyGetKey,
  issuer: string,
) {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience: AUDIENCE,
      requiredClaims: ["exp", "sub"],
    });
    return payload.sub!;
  } catch (e) {
    if (e instanceof errors.JOSEError && !KEY_SET_ERRORS.has(e.code)) {
      return undefined;
    }
    throw e;
  }
}
