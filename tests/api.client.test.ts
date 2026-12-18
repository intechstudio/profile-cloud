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
function fakeServer(valid: Set<string>) {
  const calls: (string | undefined)[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>).authorization;
    const sent = auth?.replace("Bearer ", "");
    calls.push(sent);
    if (sent && !valid.has(sent)) {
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

test("an expired token: the call waits for the editor's next token and is retried once", async () => {
  const fresh = token(ann, 2);
  const server = fakeServer(new Set([fresh]));
  const api = createApiClient({ baseUrl: "http://pc", fetch: server.fetch });
  api.signIn(token(ann, 1));

  const call = api.execute("GET", "/me");
  await new Promise((r) => setTimeout(r, 10));
  api.signIn(fresh); // the editor refreshed the token
  await call;

  assert.deepEqual(server.calls, [token(ann, 1), fresh]);
  assert.equal(api.userId(), ann);
});

test("a token for another user is not used for the retry: it is a change of user", async () => {
  const server = fakeServer(new Set([token(bob)]));
  const api = createApiClient({ baseUrl: "http://pc", fetch: server.fetch });
  const users: (string | undefined)[] = [];
  api.onUserChange((user) => users.push(user));
  api.signIn(token(ann));

  const call = api.execute("GET", "/me");
  await new Promise((r) => setTimeout(r, 10));
  api.signIn(token(bob));

  await assert.rejects(call, (e: ApiError) => e.cancelled);
  assert.deepEqual(server.calls, [token(ann)]); // never sent with Bob's token
  assert.deepEqual(users, [ann, bob]);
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

test("a change of user cancels a call still running for the previous user", async () => {
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    await answered;
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch;
  const api = createApiClient({ baseUrl: "http://pc", fetch });
  api.signIn(token(ann));

  const ownList = api.execute("GET", "/configs");
  api.signOut();
  release();

  await assert.rejects(ownList, (e: ApiError) => e.cancelled);
});
