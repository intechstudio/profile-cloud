import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
} from "jose";
import { AUDIENCE, bearerToken, verifyToken } from "../src/lib/server/auth.ts";

const issuer = "http://localhost:3001/realms/intechstudio";
const userId = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";

const realmKey = await generateKeyPair("RS256");
const otherKey = await generateKeyPair("RS256");
const keys = createLocalJWKSet({
  keys: [
    { ...(await exportJWK(realmKey.publicKey)), kid: "realm", alg: "RS256" },
  ],
});

function sign(
  claims: JWTPayload,
  options: { key?: CryptoKey; expiresIn?: string | number } = {},
) {
  const jwt = new SignJWT({
    iss: issuer,
    aud: AUDIENCE,
    sub: userId,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "realm" })
    .setIssuedAt();
  if (options.expiresIn !== undefined) jwt.setExpirationTime(options.expiresIn);
  return jwt.sign(options.key ?? realmKey.privateKey);
}

test("a valid token gives the user id", async () => {
  const token = await sign({}, { expiresIn: "1h" });
  assert.equal(await verifyToken(token, keys, issuer), userId);
});

test("a token for another audience is refused", async () => {
  const token = await sign({ aud: "website" }, { expiresIn: "1h" });
  assert.equal(await verifyToken(token, keys, issuer), undefined);
});

test("a token from another issuer is refused", async () => {
  const token = await sign(
    { iss: "https://auth.intech.studio/realms/intechstudio" },
    { expiresIn: "1h" },
  );
  assert.equal(await verifyToken(token, keys, issuer), undefined);
});

test("an expired token is refused", async () => {
  const token = await sign(
    {},
    { expiresIn: Math.floor(Date.now() / 1000) - 60 },
  );
  assert.equal(await verifyToken(token, keys, issuer), undefined);
});

test("a token without expiry is refused", async () => {
  assert.equal(await verifyToken(await sign({}), keys, issuer), undefined);
});

test("a token without a user id is refused", async () => {
  const token = await sign({ sub: undefined }, { expiresIn: "1h" });
  assert.equal(await verifyToken(token, keys, issuer), undefined);
});

test("a token signed with another key is refused", async () => {
  const token = await sign({}, { key: otherKey.privateKey, expiresIn: "1h" });
  assert.equal(await verifyToken(token, keys, issuer), undefined);
});

test("trouble with the realm's keys is an error, not a bad token", async () => {
  const token = await sign({}, { expiresIn: "1h" });
  for (const failure of [
    new errors.JOSEError(
      "Expected 200 OK from the JSON Web Key Set HTTP response",
    ),
    new errors.JWKSTimeout(),
    new errors.JWKSInvalid(),
    new TypeError("fetch failed"),
  ]) {
    const failingKeys = async () => {
      throw failure;
    };
    await assert.rejects(verifyToken(token, failingKeys, issuer), failure);
  }
});

test("reads the token from a Bearer header", () => {
  assert.equal(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearerToken("bearer abc"), "abc");
  for (const header of [
    null,
    "",
    "Bearer",
    "Bearer ",
    "Basic abc",
    "Bearer a b",
  ]) {
    assert.equal(bearerToken(header), undefined, String(header));
  }
});
