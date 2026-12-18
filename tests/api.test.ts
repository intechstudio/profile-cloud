import assert from "node:assert/strict";
import { createServer as createHttpServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import pg from "pg";
import { createServer, type ViteDevServer } from "vite";
import { configId } from "../src/lib/configId.ts";
import { AUDIENCE } from "../src/lib/server/auth.ts";
import { listQuery } from "../src/lib/server/configs.ts";
import { connect, type Database } from "../src/lib/server/db.ts";
import { FilterValue, matches, stringToTerms } from "../src/routes/Filter.ts";

// The /v1 API over HTTP, as the element calls it: the app runs in a Vite dev
// server against a Postgres database of its own, and tokens are signed with
// a test key that the app fetches like the realm's.

const postgres = "postgres://profile_cloud:profile_cloud@localhost:5435";
const database = "profile_cloud_test_api";
const issuer = "http://keycloak.test/realms/intechstudio";

const alice = "7d0c3f0e-2a51-4f6b-9a39-3c1f1d6c2b10";
const bob = "c4b8e2a7-61f0-4d3e-8f5a-0b9e7d2c1a44";
const carol = "5e9a1c3b-8d2f-4a6e-b7c0-1f3d5e7a9b2c";

const realmKey = await generateKeyPair("RS256");
let keyServer: Server;
let app: ViteDevServer;
let base: string;
let db: Database; // the app's database, read directly to check the index

async function admin(sql: string) {
  const client = new pg.Client(`${postgres}/profile_cloud`);
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

before(async () => {
  await admin(`drop database if exists ${database} with (force)`);
  await admin(`create database ${database}`);

  const jwks = JSON.stringify({
    keys: [
      { ...(await exportJWK(realmKey.publicKey)), kid: "test", alg: "RS256" },
    ],
  });
  keyServer = createHttpServer((_, res) => res.end(jwks));
  await new Promise<void>((done) => keyServer.listen(0, "127.0.0.1", done));
  const { port } = keyServer.address() as { port: number };

  process.env.DATABASE_URL = `${postgres}/${database}`;
  process.env.OIDC_ISSUER = issuer;
  process.env.OIDC_JWKS_URL = `http://127.0.0.1:${port}/certs`;
  app = await createServer({
    logLevel: "error",
    server: { port: 0, hmr: false, watch: null },
  });
  await app.listen();
  base = app.resolvedUrls!.local[0];
  db = connect(`${postgres}/${database}`);
});

after(async () => {
  await app?.close();
  keyServer?.close();
  await db?.$client.end();
  await admin(`drop database if exists ${database} with (force)`);
});

function token(userId: string) {
  return new SignJWT({ iss: issuer, aud: AUDIENCE, sub: userId })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(realmKey.privateKey);
}

// A caller of the API: signed in as a user, or anonymous.
function as(userId?: string) {
  async function call(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (userId) headers.authorization = `Bearer ${await token(userId)}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : undefined,
    };
  }
  return {
    get: (path: string) => call("GET", path),
    put: (path: string, body: unknown) => call("PUT", path, body),
    patch: (path: string, body: unknown) => call("PATCH", path, body),
    delete: (path: string) => call("DELETE", path),
    list: async (query = "") => (await call("GET", `configs${query}`)).body,
    state: async () => (await call("GET", "configs/state")).body.state,
  };
}

const anonymous = as();
const newId = (): string => crypto.randomUUID();

// A profile for a PO16 module: two potentiometers, the first named in its
// init event, and an element number the module does not have.
function profile(fields: Record<string, unknown> = {}) {
  return {
    name: "Studio Knobs",
    description: "Mixer for the DAW",
    target: "PO16",
    kind: "profile",
    version: { major: "1", minor: "2", patch: "3" },
    virtualPath: "live/sets",
    modifiedAt: "2026-12-01T10:00:00.000Z",
    files: [{ name: "notes.txt", content: "héllo" }],
    payload: [
      {
        controlElementNumber: 0,
        events: [
          { event: "0", config: '--[[@sn]] self:gen("Volume")' },
          { event: "1", config: "--[[@gms]] self:gms() --[[@epr]]" },
        ],
      },
      {
        controlElementNumber: 1,
        events: [{ event: "0", config: "--[[@l]] local x = 1" }],
      },
      { controlElementNumber: 99, events: [] },
    ],
    ...fields,
  };
}

// Exactly one index row for every config that is not deleted, and none for
// a deleted one.
async function assertIndexInStep() {
  const { rows } = await db.$client.query(`
    select
      (select count(*) from editor_configs where deleted_at is null)::int as live,
      (select count(*) from editor_config_index)::int as indexed,
      (select count(*) from editor_configs c
        join editor_config_index i using (id)
        where c.deleted_at is null)::int as matched`);
  const { live, indexed, matched } = rows[0];
  assert.equal(indexed, live, "one index row per config that is not deleted");
  assert.equal(matched, live, "the index rows are those of the live configs");
}

function assertLight(entries: Record<string, unknown>[]) {
  for (const entry of entries) {
    for (const key of ["payload", "files", "description"]) {
      assert.ok(!(key in entry), `a list entry carries no ${key}`);
    }
  }
}

const ids = (entries: { id: string }[]) => entries.map((e) => e.id).sort();

test("a config's life: created, listed, replaced, published, unpublished, deleted and saved again", async () => {
  const me = as(alice);
  const id = newId();
  // Each write changes the state from the one before. It may come back to
  // an older value: deleting the only config gives the state of none.
  let state = await me.state();
  async function stateChanged(step: string) {
    const previous = state;
    state = await me.state();
    assert.notEqual(state, previous, `state changes on ${step}`);
  }

  // Created: private, with the client's modified time.
  const created = await me.put(`configs/${id}`, profile());
  assert.equal(created.status, 201);
  assert.equal(created.body.id, id);
  assert.equal(created.body.owner, alice);
  assert.equal(created.body.public, false);
  assert.equal(created.body.modifiedAt, "2026-12-01T10:00:00.000Z");
  assert.deepEqual(created.body.payload, profile().payload);
  await assertIndexInStep();
  await stateChanged("create");

  // Listed: light, with what the tree needs to show the profile's presets.
  let list = await me.list();
  assertLight(list.configs);
  const entry = list.configs.find((c: { id: string }) => c.id === id);
  assert.equal(entry.name, "Studio Knobs");
  assert.equal(entry.virtualPath, "live/sets");
  assert.deepEqual(entry.summary, {
    presets: [
      { element: 0, type: "potmeter", name: "Volume" },
      { element: 1, type: "potmeter", name: "Element 1 (Potmeter)" },
    ],
    files: { count: 1, size: 6 },
  });
  assert.equal(list.state, state, "the list carries the state");
  assert.ok(!ids((await anonymous.list()).configs).includes(id));

  // Replaced: a second save with the same id.
  const replaced = await me.put(
    `configs/${id}`,
    profile({ name: "Studio Knobs v2", modifiedAt: "2026-12-02T10:00:00Z" }),
  );
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.name, "Studio Knobs v2");
  assert.equal(replaced.body.createdAt, created.body.createdAt);
  assert.ok(replaced.body.updatedAt > created.body.updatedAt);
  list = await me.list();
  assert.equal(
    list.configs.filter((c: { id: string }) => c.id === id).length,
    1,
  );
  assert.equal(
    list.configs.find((c: { id: string }) => c.id === id).name,
    "Studio Knobs v2",
  );
  await assertIndexInStep();
  await stateChanged("edit");

  // Published: anyone sees it, in the list and by its link.
  assert.equal(
    (await me.patch(`configs/${id}`, { public: true })).body.public,
    true,
  );
  assert.ok(ids((await anonymous.list()).configs).includes(id));
  assert.equal((await anonymous.get(`configs/${id}`)).status, 200);
  await assertIndexInStep();
  await stateChanged("publish");

  // Unpublished: hidden again.
  assert.equal(
    (await me.patch(`configs/${id}`, { public: false })).body.public,
    false,
  );
  assert.ok(!ids((await anonymous.list()).configs).includes(id));
  assert.equal((await anonymous.get(`configs/${id}`)).status, 404);
  await assertIndexInStep();
  await stateChanged("unpublish");

  // Deleted while public: gone from every list, its link fails, the row stays.
  await me.patch(`configs/${id}`, { public: true });
  await stateChanged("publish");
  assert.equal((await me.delete(`configs/${id}`)).status, 204);
  assert.ok(!ids((await me.list()).configs).includes(id));
  assert.ok(!ids((await anonymous.list()).configs).includes(id));
  assert.equal((await me.get(`configs/${id}`)).status, 404);
  assert.equal((await anonymous.get(`configs/${id}`)).status, 404);
  assert.equal((await me.delete(`configs/${id}`)).status, 404);
  assert.equal((await me.patch(`configs/${id}`, { public: true })).status, 404);
  const { rows } = await db.$client.query(
    "select public, deleted_at from editor_configs where id = $1",
    [id],
  );
  assert.equal(rows[0].public, false);
  assert.ok(rows[0].deleted_at);
  await assertIndexInStep();
  await stateChanged("delete");

  // Saved again: back, under the same id, private.
  const back = await me.put(`configs/${id}`, profile());
  assert.equal(back.status, 200);
  assert.equal(back.body.public, false);
  assert.ok(ids((await me.list()).configs).includes(id));
  assert.ok(!ids((await anonymous.list()).configs).includes(id));
  await assertIndexInStep();
  await stateChanged("saving again");
});

test("only the owner changes a config, and an anonymous caller sees only public ones", async () => {
  const owner = as(alice);
  const other = as(bob);
  const hidden = newId();
  const shown = newId();
  const gone = newId();
  await owner.put(`configs/${hidden}`, profile({ name: "Hidden" }));
  await owner.put(`configs/${shown}`, profile({ name: "Shown" }));
  await owner.patch(`configs/${shown}`, { public: true });
  await owner.put(`configs/${gone}`, profile({ name: "Gone" }));
  await owner.delete(`configs/${gone}`);

  // Another user: sees the public one only and changes nothing.
  assert.deepEqual(
    ids((await other.list()).configs).filter((id) =>
      [hidden, shown, gone].includes(id),
    ),
    [shown],
  );
  assert.equal((await other.get(`configs/${hidden}`)).status, 404);
  assert.equal((await other.get(`configs/${shown}`)).status, 200);
  for (const id of [hidden, shown, gone]) {
    const taken = await other.put(
      `configs/${id}`,
      profile({ name: "Mine now" }),
    );
    assert.equal(
      taken.status,
      409,
      "an id of another user's config is refused",
    );
  }
  assert.equal(
    (await other.patch(`configs/${shown}`, { public: false })).status,
    403,
  );
  assert.equal((await other.delete(`configs/${shown}`)).status, 403);
  assert.equal(
    (await other.patch(`configs/${hidden}`, { public: true })).status,
    403,
  );
  assert.equal((await other.delete(`configs/${hidden}`)).status, 403);

  // Anonymous: reads public configs, writes nothing.
  const seen = ids((await anonymous.list()).configs);
  assert.ok(seen.includes(shown));
  assert.ok(!seen.includes(hidden));
  assert.equal((await anonymous.get(`configs/${hidden}`)).status, 404);
  assert.equal(
    (await anonymous.put(`configs/${newId()}`, profile())).status,
    401,
  );
  assert.equal(
    (await anonymous.patch(`configs/${shown}`, { public: false })).status,
    401,
  );
  assert.equal((await anonymous.delete(`configs/${shown}`)).status, 401);
  assert.equal((await anonymous.get("me")).status, 401);

  // Nothing changed.
  assert.equal((await owner.get(`configs/${hidden}`)).body.name, "Hidden");
  assert.equal((await owner.get(`configs/${hidden}`)).body.public, false);
  assert.equal((await owner.get(`configs/${shown}`)).body.name, "Shown");
  assert.equal((await owner.get(`configs/${shown}`)).body.public, true);
  assert.equal((await owner.get(`configs/${gone}`)).status, 404);
  await assertIndexInStep();
});

test("a username is chosen once, and names that differ by case are different names", async () => {
  const first = as(alice);
  const second = as(bob);
  assert.equal((await first.get("me")).body.username, null);
  assert.deepEqual((await anonymous.get("usernames/Grid")).body, {
    available: true,
  });

  assert.equal(
    (await first.put("me/username", { username: "Grid" })).body.username,
    "Grid",
  );
  assert.deepEqual((await anonymous.get("usernames/Grid")).body, {
    available: false,
  });
  assert.deepEqual((await anonymous.get("usernames/grid")).body, {
    available: true,
  });

  const again = await first.put("me/username", { username: "Other" });
  assert.equal(again.status, 409, "a username is chosen once");
  assert.equal((await first.get("me")).body.username, "Grid");

  assert.equal(
    (await second.put("me/username", { username: "Grid" })).status,
    409,
  );
  assert.equal(
    (await second.put("me/username", { username: "gr" })).status,
    400,
  );
  assert.equal(
    (await second.put("me/username", { username: "sixteen-chars-xx" })).status,
    400,
  );
  assert.deepEqual((await anonymous.get("usernames/gr")).body, {
    available: false,
  });
  assert.equal(
    (await second.put("me/username", { username: "grid" })).status,
    200,
  );

  // Configs carry their owner's name, and ?owner= narrows to one owner.
  const id = newId();
  await first.put(`configs/${id}`, profile());
  await first.patch(`configs/${id}`, { public: true });
  const { configs } = await anonymous.list("?owner=Grid");
  assert.ok(configs.length > 0);
  assert.ok(
    configs.every((c: { ownerName: string }) => c.ownerName === "Grid"),
  );
  assert.equal((await anonymous.get(`configs/${id}`)).body.ownerName, "Grid");
  assert.equal((await anonymous.list("?owner=grid")).configs.length, 0);
});

// The search cases, run against Filter.ts and the server alike.
const searched = {
  knobs: profile({ name: "Studio Knobs" }), // blocks: Element Name, MIDI, Push & Rotate, Locals
  fader: profile({
    name: "Long Fader",
    target: "fader",
    kind: "preset",
    description: "a smooth 100% curve",
    virtualPath: "",
    payload: {
      events: [
        { event: "0", config: "--[[@if]] if x then secretword --[[@en]] end" },
      ],
    },
  }),
  snippet: profile({
    name: "Helper_Snippet",
    target: "snippet",
    kind: "snippet",
    description: "",
    virtualPath: "tools",
    payload: { events: [{ config: "--[[@cb]] secretword" }] },
  }),
};
type Name = keyof typeof searched;

const searchCases: { q: string; finds: Name[]; why: string }[] = [
  { q: "", finds: ["knobs", "fader", "snippet"], why: "no words" },
  { q: "knob", finds: ["knobs"], why: "part of a word" },
  { q: "KNOBS", finds: ["knobs"], why: "any case" },
  { q: "studio daw", finds: ["knobs"], why: "several words, several fields" },
  { q: "  studio   fader ", finds: [], why: "every word must match" },
  { q: "fader", finds: ["fader"], why: "name and type" },
  { q: "preset", finds: ["fader"], why: "kind" },
  { q: "live/sets", finds: ["knobs"], why: "folder path" },
  { q: "100%", finds: ["fader"], why: "a % is a percent sign" },
  { q: "per_sn", finds: ["snippet"], why: "an _ is an underscore" },
  { q: "per%sn", finds: [], why: "a % is not a wildcard" },
  { q: "$midi", finds: ["knobs"], why: "a block name" },
  { q: "$pushandrot", finds: ["knobs"], why: "a block name with &" },
  { q: "$IF knob", finds: [], why: "a block name and a word, both must match" },
  { q: "$If", finds: ["fader"], why: "a block name in a preset" },
  { q: "$codeblock", finds: [], why: "a snippet's blocks are not searched" },
  { q: "$", finds: ["knobs", "fader"], why: "any block at all" },
  { q: "secretword", finds: [], why: "script text is not searched" },
  { q: "self:gen", finds: [], why: "script text is not searched" },
];

test("search finds what Filter.ts finds, through the trigram indexes", async () => {
  const me = as(carol);
  const byId = new Map<string, Name>();
  for (const [name, config] of Object.entries(searched)) {
    const id = newId();
    assert.equal((await me.put(`configs/${id}`, config)).status, 201);
    byId.set(id, name as Name);
  }
  const names = (found: string[]) =>
    found.flatMap((id) => byId.get(id) ?? []).sort();

  for (const { q, finds, why } of searchCases) {
    const expected = [...finds].sort();

    const filter = new FilterValue(...stringToTerms(q, false, false));
    const inClient = Object.entries(searched)
      .filter(([, c]) =>
        matches(
          {
            ...c,
            id: "",
            type: c.target,
            configType: c.kind as "profile",
            configs: c.payload,
            modifiedAt: new Date(),
            isEditable: true,
            onComputer: true,
            inCloud: false,
          },
          filter,
        ),
      )
      .map(([name]) => name)
      .sort();
    assert.deepEqual(inClient, expected, `Filter.ts, ${why}: "${q}"`);

    const list = await me.list(`?q=${encodeURIComponent(q)}`);
    assertLight(list.configs);
    assert.deepEqual(
      names(ids(list.configs)),
      expected,
      `server, ${why}: "${q}"`,
    );
  }

  // The query reads the trigram indexes rather than every row.
  for (const [q, index] of [
    ["knob", "editor_config_index_search_text_idx"],
    ["$midi", "editor_config_index_block_names_idx"],
  ]) {
    const query = listQuery(db, { userId: carol, q }).toSQL();
    const client = await db.$client.connect();
    try {
      await client.query("begin");
      await client.query("set local enable_seqscan = off");
      const { rows } = await client.query(`explain ${query.sql}`, query.params);
      const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
      assert.match(plan, new RegExp(index), plan);
    } finally {
      await client.query("rollback");
      client.release();
    }
  }
});

test("an old Firestore id finds its migrated config", async () => {
  const me = as(alice);
  const firestoreId = "0aPmJ8sXkL2qRtVwYz3B";
  const migrated = configId(firestoreId);

  // The migration stores the config under the computed UUID.
  await me.put(`configs/${migrated}`, profile({ name: "From Firestore" }));
  await me.patch(`configs/${migrated}`, { public: true });

  // An old link carries the Firestore id.
  const opened = await anonymous.get(`configs/${firestoreId}`);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.id, migrated);
  assert.equal(opened.body.name, "From Firestore");

  // A write by the old id reaches the same config.
  assert.equal(
    (await me.put(`configs/${firestoreId}`, profile({ name: "Renamed" })))
      .status,
    200,
  );
  assert.equal(
    (await anonymous.get(`configs/${migrated}`)).body.name,
    "Renamed",
  );
  await assertIndexInStep();
});

test("every answer carries CORS headers, the 401 for a bad token included", async () => {
  const preflight = await fetch(`${base}v1/configs/${newId()}`, {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "PUT",
      "access-control-request-headers": "authorization, content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods")!, /PUT/);
  assert.match(preflight.headers.get("access-control-allow-methods")!, /PATCH/);
  assert.match(
    preflight.headers.get("access-control-allow-headers")!,
    /authorization/i,
  );

  const badToken = await fetch(`${base}v1/configs`, {
    headers: { authorization: "Bearer not.a.token" },
  });
  assert.equal(badToken.status, 401);
  assert.equal(badToken.headers.get("access-control-allow-origin"), "*");

  for (const [answer, status] of [
    [await anonymous.get("configs"), 200],
    [await anonymous.get("configs/state"), 200],
    [await anonymous.get(`configs/${newId()}`), 404],
    [await anonymous.get("me"), 401],
    [
      await as(alice).put(`configs/${newId()}`, profile({ payload: null })),
      400,
    ],
  ] as const) {
    assert.equal(answer.status, status);
    assert.equal(answer.headers.get("access-control-allow-origin"), "*");
  }
});
