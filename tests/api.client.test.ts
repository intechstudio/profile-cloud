import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, createApiClient } from "../src/lib/api.ts";

// The two rules of the API client that the editor cannot easily reach: a
// call that gets 401 is retried once, and only with a token for the same
// user; and a change of user cancels what the previous user started.

function token(sub: string, n = 1) {
  const payload = Buffer.from(JSON.stringify({ sub, n })).toString("base64url");
  return `header.${payload}.signature`;
}

const ann = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";
const bob = "c4b8e2a7-61f0-4d3e-8f5a-0b9e7d2c1a44";

// A server that accepts only the tokens in `valid` and records every call.
// beforeRefusing runs just before a 401 is answered.
function fakeServer(valid: Set<string>, beforeRefusing = () => {}) {
  const calls: (string | undefined)[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>).authorization;
    const sent = auth?.replace("Bearer ", "");
    calls.push(sent);
    if (sent && !valid.has(sent)) {
      beforeRefusing();
      return new Response(JSON.stringify({ error: "invalid token" }), {
        status: 401,
      });
    }
    return new Response(JSON.stringify({ id: ann, username: null }), {
      status: 200,
    });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

test("an expired token: the call is retried once with the editor's next token, also one that came while the call was on its way", async () => {
  const fresh = token(ann, 2);
  const server = fakeServer(new Set([fresh]));
  const api = createApiClient({ baseUrl: "http://pc", fetch: server.fetch });
  api.signIn(token(ann, 1));

  // The new token comes while the call waits for it.
  const call = api.execute("GET", "/me");
  await new Promise((r) => setTimeout(r, 10));
  api.signIn(fresh); // the editor refreshed the token
  await call;
  assert.deepEqual(server.calls, [token(ann, 1), fresh]);

  // The new token comes before the 401 does, as when the computer wakes:
  // it is used at once, not waited for.
  const later = token(ann, 4);
  let lateApi!: ReturnType<typeof createApiClient>;
  const wake = fakeServer(new Set([later]), () => lateApi.signIn(later));
  lateApi = createApiClient({
    baseUrl: "http://pc",
    fetch: wake.fetch,
    tokenWaitMs: 50,
  });
  lateApi.signIn(token(ann, 3));
  await lateApi.execute("GET", "/me");
  assert.deepEqual(wake.calls, [token(ann, 3), later]);
  assert.equal(lateApi.userId(), ann);
});

test("a change of user cancels what the previous user started, and a token for another user is never used for a retry", async () => {
  // A call refused with 401 waits for a token; Bob's token is a change of
  // user, not a retry.
  const server = fakeServer(new Set([token(bob)]));
  const api = createApiClient({ baseUrl: "http://pc", fetch: server.fetch });
  const users: (string | undefined)[] = [];
  api.onUserChange((user) => users.push(user));
  api.signIn(token(ann));

  const waiting = api.execute("GET", "/me");
  await new Promise((r) => setTimeout(r, 10));
  api.signIn(token(bob));

  await assert.rejects(waiting, (e: ApiError) => e.cancelled);
  assert.deepEqual(server.calls, [token(ann)]); // never sent with Bob's token
  assert.deepEqual(users, [ann, bob]);

  // A call still on its way when the user signs out is dropped.
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  const slow = (async (_url: unknown, init?: RequestInit) => {
    await answered;
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch;
  const other = createApiClient({ baseUrl: "http://pc", fetch: slow });
  other.signIn(token(ann));
  const ownList = other.execute("GET", "/configs");
  other.signOut();
  release();
  await assert.rejects(ownList, (e: ApiError) => e.cancelled);
});

test("no new token in time: the call fails and the client shows the signed-out state", async () => {
  const server = fakeServer(new Set());
  const api = createApiClient({
    baseUrl: "http://pc",
    fetch: server.fetch,
    tokenWaitMs: 20,
  });
  api.signIn(token(ann));

  await assert.rejects(api.execute("GET", "/me"), (e: ApiError) => {
    return e.status === 401;
  });
  assert.equal(api.userId(), undefined);
  assert.equal(server.calls.length, 1);
});
