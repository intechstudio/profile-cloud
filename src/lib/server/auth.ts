import { jwtVerify, type JWTVerifyGetKey } from "jose";

// The editor signs in with this Keycloak client and sends its ID token.
export const AUDIENCE = "grid-editor";

export function bearerToken(authorization: string | null) {
  const match = authorization?.match(/^Bearer +(\S+)$/i);
  return match?.[1];
}

// Checks signature, issuer, audience and expiry, and returns the user id.
// Throws for any token that fails a check.
export async function verifyToken(
  token: string,
  keys: JWTVerifyGetKey,
  issuer: string,
) {
  const { payload } = await jwtVerify(token, keys, {
    issuer,
    audience: AUDIENCE,
    requiredClaims: ["exp", "sub"],
  });
  return payload.sub!;
}
