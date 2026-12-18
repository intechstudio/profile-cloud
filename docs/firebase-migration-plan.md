# Profile Cloud off Firebase: migration plan

Status: **plan, revised 2026-11-25 after the owner's review; ids and the
handling of the local folder against the cloud decided on 2026-11-26
(sections 4.2 and 4.9); images moved from R2 into Postgres on 2026-12-04
(section 4.7); the remaining owner's choices answered on 2026-12-07
(section 8); what an editor update and another account on the same
computer do to local files decided on 2026-12-18 (sections 1, 4.2, 4.4,
4.6, 4.8, 4.9, 4.11, 6 and 7). Built on `feat/firebase-migration`: the id
and backup rules, the server foundation and the API, whose tasks are done;
the images and the migration script, written but with their tasks still
open. Nothing else is built yet.**

Profile Cloud exists for two things: **sharing configs** and **backing them
up**. The configs a user works with are files in the editor's
`grid-userdata/configs` folder; Profile Cloud holds the copies that are
shared or kept safe.

Today all of it runs on Firebase: configs, users and usernames in Firestore,
pasted images in Storage, a public read API and a daily backup in Functions,
and the app itself on Firebase Hosting. This plan moves it to a service we
run ourselves, in a single cutover.

In short:

- The SvelteKit app in this repo becomes a Node server with a Postgres
  database. One container serves the web page, the web component and a small
  HTTP API.
- Images are stored in the same Postgres, reworked to WebP on upload.
- The client calls the API instead of the Firebase SDK.
- The local folder stays the working copy. While a user is signed in, the
  files that have a cloud copy are kept backed up; nothing else about a file
  depends on the network.
- One script copies the production data from Firebase.
- At the cutover Firebase is closed to customers, the script runs, and the
  new Profile Cloud and a new editor release go out. Downtime in between is
  accepted.

## 1. Ground rules

- **Clean cutover, simple for the team.** Firebase is switched off for
  customers first, then the data is moved, then the new service is released.
  The steps are not squeezed to keep the downtime short: Profile Cloud may
  be unavailable for hours.
- **No legacy support.** Concretely:
  - The API accepts Keycloak tokens only.
  - Every editor older than the release that ships with the cutover loses
    Profile Cloud and shows a notice to update. The panel is where local
    configs are listed, saved and loaded, so an older editor loses its local
    configs too until it is updated. The files stay on disk untouched and
    come back with the update (section 6, step 1).
  - The client has no switch between backends. The Firebase code is deleted
    in the same change that adds the API client.
  - Nothing forwards from the old `*.web.app` addresses, and the old
    Functions URLs and their API key are not kept.
  - There is no way back to Firebase after the release.
- **Where things run.** The service and its Postgres run on Coolify, and
  the images live in that Postgres too. We leave Firebase to own our data
  in one database; sending the images out to an object store would be a
  step back, and more than small explanatory images need.
- **Same features** for a user on the new editor, with the changes this
  document names.
- **Configs stay linkable.** Their ids change, and old links keep working
  (section 4.2).
- **Offline first.** Saving and editing configs in the local folder is the
  main thing and never depends on the network. The cloud is an extra on top
  (section 4.9).

## 2. Where things stand

Sign-in moved to Keycloak on 2026-11-24. What this plan builds on:

- Keycloak runs at `https://auth.intech.studio/realms/intechstudio`, from
  the `intechstudio/auth` repo. Locally it runs on
  `http://localhost:3001/realms/intechstudio`. There is no hosted dev
  Keycloak.
- grid-editor 1.8.0 signs in there as the public client `grid-editor` and
  has no Firebase code left. It posts its ID token to Profile Cloud on
  sign-in and after every refresh, as `{ messageType: "userAuthentication",
  authEvent: { event: "login", providerId: "oidc", idToken } }`, and
  `{ event: "logout" }` on sign-out.
- Profile Cloud v1.5.10 still runs on Firebase. It signs the editor's token
  into its own Firebase project through one of two providers, picked from
  the token's issuer (`src/lib/authProvider.ts`): `oidc.keycloak` for the
  new editor, `oidc.is-auth` for older editors, which still sign in through
  the old central Firebase project.
- All Profile Cloud data is keyed by the Firebase uid of Profile Cloud's own
  project. That uid is neither the Keycloak id nor the old central uid.
- A one-time script (`scripts/link-keycloak-users.ts`) attached the Keycloak
  id to every existing account: 4,186 accounts, 4,166 linked. The other 20
  have no Keycloak user, because their central account had no email or
  shared one. They are left out of the migration (section 5).
- The old central Firebase Auth projects are still alive, only so that older
  editors can sign in.

## 3. What Firebase does today

Profile Cloud is one codebase built two ways: a static single-page app
(`src/routes/`, served at `profile-cloud.web.app`, anonymous and read-only
in a browser) and a custom element (`src/WebComponent.svelte`, built to
`wc/components.js`). The editor loads the element at run time with
`import(<profileCloudUrl>/wc/components.js)` into its own window and talks
to it with `postMessage`. The same element is published to npm as
`@intechstudio/profile-cloud-webcomponent` and bundled into the editor as
the offline fallback.

| Firebase product | Used for | Code |
|---|---|---|
| Firestore `configs` | One live query (public configs, plus the user's own), create and update with a client-made id, publish and unpublish, delete | `src/lib/configmanager/ConfigManager.ts` |
| Firestore `users`, `usernames` | Username, chosen once, 3 to 15 characters, unique; shown on every card | `src/routes/UserLogin.svelte`, `user_account.ts`, `ConfigCardBrowser.svelte`, `ConfigCardDisplay.svelte` |
| Storage | Images pasted into a description, stored under `config_images/<uuid>.<ext>`; the download URL is written into the markdown | `src/routes/ConfigDescription.svelte` |
| Auth | Turns the editor's token into a Firebase session | `src/lib/stores.ts`, `src/lib/authProvider.ts`, `src/lib/firebase.ts` |
| Functions | Three public read endpoints behind an API key (only known caller: the website's `api/grid-configs`), and a daily Firestore export | `functions/src/` |
| Hosting | `profile-cloud.web.app` (tags), `profile-cloud-dev.web.app` (the nightly element, from `main`), pull-request previews | `firebase.json`, `.github/workflows/firebase-hosting-*.yml` |
| Analytics | Initialised, never used | `src/lib/firebase.ts` |

Also in the repo and tied to Firebase: the `/authorize` page with
`GoogleAuth.svelte` (unused since the Keycloak switch), `Configuration.json`
with five hardcoded owner uids that mark the "recommended" and "workflow"
configs, `transfer-configs-to-dev.js`, and a `firestore.rules` file that is
stale. The live Firestore and Storage rules exist only in the console.

## 4. Target

### 4.1 One service

This SvelteKit app switches from `adapter-static` to `adapter-node` and
gains server code:

- `src/routes/v1/**/+server.ts`: the API.
- `src/lib/server/`: database access, token verification, image storage.
- `src/hooks.server.ts`: reads the bearer token, answers CORS, opens the
  database and runs pending migrations at start.

Database access uses Drizzle: the schema is TypeScript next to the zod
schemas, and migrations are plain SQL files applied when the server starts.
`functions/` is deleted.

**About `ssr = false`.** The web component is not affected by server
rendering either way: it is a separate Vite library build, a plain script
the editor imports, and SvelteKit never renders it. The switch only concerns
the page at `/`. That page shares its components with the element, and they
reach for `window` as soon as they load, so it stays client-rendered at the
cutover. With `adapter-node`, server rendering is chosen per route, so pages
added later can be server-rendered without touching the element. The first
candidate is a public page per config (section 4.2).

### 4.2 Ids and links

Decided on 2026-11-26.

**One id.** A config has one UUID. It is the `id` in the local file and the
id of its cloud copy. The separate `cloudId` goes away.

**Who makes it.** The id is made where the config is first written: by the
editor when it writes a new file, as today, and by the client when a config
is created without a folder (the web editor). The server never makes a
config id. Saving to the cloud means "create or replace the config with this
id" (`PUT /configs/:id`), so repeating a save does no harm.

**Migrated configs.** A config copied from Firestore gets a UUID computed
from its Firestore id (UUID version 5 under one fixed namespace). One small
function in `src/lib/` does this, and it is used in three places:

- the migration script, for the new ids;
- the server, which converts any config id in a request that is not a UUID.
  This is what keeps old links working, with no lookup table;
- the client, for local files that still carry a `cloudId`. Such a file
  counts as having the computed id. The file itself gets that id and loses
  `cloudId` the next time the user saves it. The same save drops the old
  `owner` and `localId` fields, which the client ignores.

**Links** keep their form, `grid-editor://?config-link=<id>`. New links
carry the UUID. Old links carry a Firestore id and still open, in the new
editor.

The cases:

| Case | What happens |
|---|---|
| A file is uploaded for the first time | A cloud copy is created with the file's id |
| It is uploaded again | The cloud copy with that id is replaced |
| A file is uploaded after its cloud copy was deleted | The cloud copy comes back under the same id, private |
| A file is uploaded whose id belongs to someone else's cloud config (a file received from another user, or another account's file on the same computer) | The server refuses. The client writes a copy with a new id, as Import does, and uploads the copy. The original file stays as it was |
| One's own cloud config is taken onto a second computer | The file gets the same id, so it lines up with the cloud copy |
| Someone else's config is imported | A copy with a new id, not tied to the original. Imported twice, it gives two files |
| A file with an old `cloudId`, after the cutover | Lines up with its migrated cloud copy through the computed id |
| A file with an old `cloudId` whose cloud copy no longer exists | A local file like any other, under the computed id |
| An old link | Opens the migrated config |

These rules are written as test cases that the client and the migration
script share (task 1).

**Never a new id on its own.** Decided on 2026-12-18. The client never
changes the id of a file that already exists, with one exception the user
causes: saving one of two files that share an id gives the saved one a new
id (section 4.9). Import, and Upload of a file that is someone else's, write
a copy with a new id instead. Nothing gives a file a new id automatically,
so what happens to a file stays predictable.

Later, not part of this migration: a public web page per config, such as
`https://profile-cloud.intech.studio/c/<id>`, server-rendered, with the
name, description and an "Open in Grid Editor" button. That makes a config
shareable as an ordinary web link.

### 4.3 Data model

```sql
users (
  id          uuid primary key,     -- Keycloak user id
  username    text unique,          -- null until chosen; 3..15 characters; case-sensitive, as today
  featured    text,                 -- null, 'recommended' or 'workflow'
  created_at  timestamptz not null default now()
);

editor_configs (
  id           uuid primary key,    -- made by the client, the same as in the local file
  owner_id     uuid not null references users(id),
  name         text not null,
  description  text not null default '',
  target       text not null,       -- the module or element type it is for, or 'snippet'
  kind         text not null,       -- 'profile' | 'preset' | 'snippet'
  version      jsonb,               -- {major, minor, patch}
  payload      jsonb not null,      -- the API does not look inside
  files        jsonb,
  virtual_path text not null default '',
  display_name text,
  public       boolean not null default false,
  created_at   timestamptz not null,
  modified_at  timestamptz not null,               -- set by the client: the modified time of the file this copy came from
  updated_at   timestamptz not null default now(), -- set by the server on every write
  deleted_at   timestamptz                         -- set when the config is deleted in the panel; null otherwise
);

-- The list and search read only this table (section 4.5). One row per config
-- that is not deleted, written in the same transaction as the config.
editor_config_index (
  id            uuid primary key references editor_configs(id) on delete cascade,
  owner_id      uuid not null references users(id),
  name          text not null,
  target        text not null,
  kind          text not null,
  version       jsonb,
  virtual_path  text not null,
  display_name  text,
  public        boolean not null,
  created_at    timestamptz not null,
  modified_at   timestamptz not null,
  updated_at    timestamptz not null,
  summary       jsonb not null,     -- what the tree needs: the presets in a profile, the number and size of files
  search_text   text not null,      -- name, type, kind, folder path and description, one per line
  block_names   text not null       -- the action blocks the scripts use, by display name, one per line
);
create extension if not exists pg_trgm;
create index on editor_config_index using gin (search_text gin_trgm_ops);
create index on editor_config_index using gin (block_names gin_trgm_ops);
create index on editor_config_index (owner_id);

images (
  id            uuid primary key default uuidv7(),
  owner_id      uuid not null references users(id),
  content_type  text not null,      -- always 'image/webp' after the rework (section 4.7)
  width         smallint not null,
  height        smallint not null,
  size          integer not null,
  data          bytea not null,
  created_at    timestamptz not null default now(),
  check (octet_length(data) <= 512000)
);
alter table images alter column data set storage external;
```

The tables say `editor_configs`, not `configs`, so they are not mistaken for
app settings, and not `grid_` because they hold whatever the editor
configures. Three columns are named differently from the local file:
`target` is the file's `type`, `kind` is `configType` and `payload` is
`configs`. The file format stays as it is; the client translates between
the two in one place, its API client.

Simpler than in Firestore, as agreed:

- **No access list.** Every config stores `access: [owner]` today and the
  code never writes anything else. Only the owner can change a config.
- **One username table** instead of the `users` and `usernames` documents
  that had to be written together.
- **No hardcoded owner ids.** The five uids that `Configuration.json` held
  become the `featured` column, set by the migration and changed later with
  SQL. The client no longer has them; the migration reads them from
  `scripts/featured-uids.json`.

`editor_configs` holds the document; `editor_config_index` holds what the list shows and
what search looks at, in the shape those queries need. It is the same idea
as Vendure's search index table, with one difference: it is written in the
same transaction as the config, by one function, so it never lags behind and
needs no rebuild job. Deleting a config removes its index row; saving it
again writes the row back. Section 4.5 says why it is a table and not a
separate search service.

Two columns carry the folder handling of section 4.9:

- **`modified_at`** is the modified time of the file a cloud copy was
  uploaded from. A file with a later time than its cloud copy is uploaded.
- **`deleted_at`** makes a delete soft. A deleted config is left out of
  every list and its link stops working, but the row stays. Deleting also
  makes it private, so a config that is uploaded again under the same id
  comes back private.

### 4.4 Sign-in at the API

The client sends the ID token it got from the editor as
`Authorization: Bearer <token>`. The server verifies it with `jose` against
the realm's published keys: signature, issuer, audience (`grid-editor`) and
expiry. The token's `sub` is the user id. A `users` row is created on the
first signed-in call. Without a token the API serves public data only.

**How long sign-in lasts.** Decided on 2026-12-07. Profile Cloud is a hobby
tool that people open when they set up a controller, sometimes months apart.
Signing in again after a break is the annoyance to avoid; a token that
expires quietly in the background is not one, because the editor renews it
without asking.

Two values matter, and both go into the auth repo's realm file, which sets
neither today. The token length is set on the `grid-editor` client. The
sign-in length is set for the realm, because a client can only shorten it:

| | Keycloak default | New value |
|---|---|---|
| The ID token the API checks | 5 minutes | 1 hour |
| The sign-in itself (the offline session behind the editor's refresh token) | ends after 30 days without use | ends after 6 months without use; no upper limit while in use |

This is how other hobby apps behave:

- Firebase Auth, which Profile Cloud users have today, issues one-hour ID
  tokens, and its sign-in lasts until sign-out.
- Google and Spotify give apps one-hour access tokens and keep the sign-in
  for months; Google ends it after six months without use.
- Discord, Figma and Slack desktop keep a user signed in until they sign out.

One hour is the common token length, so a leaked token is useful for an hour
at most. Six months without use follows Google, and covers people who come
back to their controller once a season. Both editors already ask for `offline_access`, so
they get an offline session and the realm's normal 30-minute and 10-hour
session limits do not apply to them.

The client still handles expiry. The editor refreshes a minute before the
token runs out, and again when the computer wakes, and posts the new token.
A request that still gets `401` waits for the next token from the editor and
is retried once, and only if that token is for the same user; if none
comes, the client shows the signed-out state. A token for another user is a
change of user (section 4.8). This is tested while building, with the
local Keycloak set to a one-minute token.

### 4.5 API

All under `/v1`, JSON. A config has the fields of today's `CloudConfigSchema`
without `access`, plus `ownerName` and `featured`, so cards no longer look up
each owner separately. The list returns configs in a light form and a single
config in full; "The list and the detail" below says what each carries.

| Method and path | Sign-in | Does |
|---|---|---|
| `GET /configs` | optional | Public configs plus the caller's own, in light form, with the current `state` (section 4.6). `?owner=<username>` narrows to one owner, `?q=<text>` searches |
| `GET /configs/state` | optional | Only the `state` |
| `GET /configs/:id` | optional | One config in full; used when a config is clicked, loaded, or opened from a link. An old Firestore id is converted (section 4.2) |
| `PUT /configs/:id` | required | Create the config with this id, or replace one's own. Refused with `409` if the id belongs to another user's config. Brings back a deleted config of one's own |
| `PATCH /configs/:id` | required | Publish or unpublish |
| `DELETE /configs/:id` | required | Soft delete one's own (section 4.3) |
| `GET /me` | required | Own user row |
| `PUT /me/username` | required | Choose the username; `409` if taken or already chosen |
| `GET /usernames/:name` | none | Is the name free |
| `POST /images` | required | Upload; the image is reworked and stored, the answer is its URL (section 4.7) |
| `GET /images/:id` | none | The image, cached for good by the browser |
| `DELETE /images/:id` | required | Delete one's own |
| `GET /healthz` | none | For monitoring |

**The list and the detail.** Decided on 2026-12-07. Configs load in two
steps. The list comes first and carries only what a list item shows. The
rest of a config is fetched when the user asks for that config, not ahead of
time and not in the background.

| | When | Carries | Read from |
|---|---|---|---|
| List | the panel opens, Refresh, a search | id, name, type, kind, version, owner, public, folder path, dates (`modifiedAt` and `updatedAt` among them), `summary` | `editor_config_index` joined to `users` |
| Detail | a config is clicked, loaded onto a module, or taken into the local folder | everything: description, payload, files | `editor_configs`, one row |

The client keeps every detail it has loaded in memory, by id and
`updatedAt`, until the user changes (section 4.8). The list carries
`updatedAt`, so the client knows when a kept detail is stale without asking.

**The index table.** The list and search never touch `editor_configs`; they read
`editor_config_index` (section 4.3), a narrow table holding the list fields and the
search text, with indexes made for the queries below. Two features read
every payload in the list today, and the index carries what each needs:

- **The tree shows the presets inside a profile** (`ConfigTree.ts`).
  `summary` holds the presets in a profile with their type and name, and the
  number and size of files. The payload of a preset is fetched when it is
  clicked.
- **Search** (`Filter.ts`). Search today is a case-insensitive match of
  part of a word: every word typed has to appear somewhere in the name,
  type, kind, folder path or description. A word starting with `$` instead
  matches the name of an action block used in the config's scripts. The
  text of the scripts is not searched. `search_text` and `block_names` hold exactly those values, and
  `?q=` runs the same rules as `ILIKE '%word%'` against them. The trigram
  indexes make that a lookup instead of a read through every row. Local
  files are still searched in the client with the same rules.

One function in `src/lib/` turns a config into its index row. The server
calls it on every save, in the same transaction, and the migration script
calls it for every config. The client's matching in `Filter.ts` and the
server's query are tested against the same cases.

**Why Postgres and not a search service.** Meilisearch or a similar engine
would add a second store to run, keep in step and back up, for a small
dataset: 4,186 accounts, and the dry run gives the number of configs
(section 9). Today's search is substring matching on a few fields, which a
trigram index answers in milliseconds at that size. If search later needs
typo tolerance or ranking, `editor_config_index` already has the shape a search
engine is fed, so the engine can be added behind `?q=` without touching
the rest.

Files and descriptions do not get tables of their own. That would only pay
off if a file needed its own identity, for example to be shared alone, and
it can be done later behind the same API.

CORS: the element runs inside the editor's page, so every call is
cross-origin. The API answers `Access-Control-Allow-Origin: *`. That is safe
here because it authenticates by the bearer header only and sets no cookies,
and it removes the need to list editor origins (the desktop editor's page is
a `file://` URL, whose origin is `null`).

Request size: `adapter-node` rejects bodies over 512 KB by default, and a
config with files can be larger than that. The limit is set from the largest
config the dry run finds (section 9), with room to spare.

### 4.6 Noticing changes

Firestore pushed every change into the list. Configs do not change often
enough to justify rebuilding that now, so the first version is deliberately
small:

- The panel has a **Refresh** button that is always there. It reloads the
  cloud list and asks the editor to re-read the local folder (section 4.9).
  A colleague who was told "it is uploaded" presses it and searches.
- The list also loads when the element starts, when the user signs in or
  out, and after the user's own saves and deletes.
- With the list the server returns a `state`: a short value made from the
  number of configs the caller can see and the newest `updated_at` among
  them. Any create, edit, delete, publish or unpublish changes it.
  `updated_at` is the start time of a save's transaction, not its commit
  time, so the dot can miss an edit in a race of a few milliseconds.
  Accepted on 2026-12-18.
- The client asks `GET /configs/state` when the panel comes into view and
  once a minute while it is open. If the value differs, a dot appears on the
  Refresh button. Nothing reloads by itself.

The path from here, each step replacing one piece and none of them needed
for the cutover:

1. Refresh fetches only the rows changed since the last load. That needs a
   value in commit order, a sequence bumped on every write, not `updated_at`.
2. The once-a-minute question becomes a pushed event.
3. Changes are applied without pressing the button.

### 4.7 Images in Postgres

Images pasted into descriptions are screenshots, diagrams and other
explanations. They do not need high quality. They are stored in the
`images` table of section 4.3, in the same Postgres as everything else, and
served by the API. Decided on 2026-12-04, replacing an R2 bucket: owning
the data in one database is the point of leaving Firebase.

**Why a table of its own with `bytea`:**

- Postgres keeps a large value out of line (in its TOAST table) and reads
  it only when the column is asked for. With the bytes in a table of their
  own, list, search and config queries never touch them.
- `set storage external` keeps the value out of line without compressing
  it. WebP is compressed already; compressing it again only costs CPU.
- Not Postgres large objects: they have their own API, are not removed with
  the row, and Drizzle does not support them. They are meant for files far
  bigger than these.
- Not a separate database: the volume is small (the dry run reports it,
  section 9), and one backup holds configs and images consistent with each
  other.
- Drizzle: the `bytea` column of `drizzle-orm/pg-core` if the installed
  version exports one, otherwise a `customType` that maps to a Node
  `Buffer`.

**Upload: every image is reworked.** `POST /v1/images` checks sign-in,
accepts PNG, JPEG, WebP and GIF up to 10 MB, and runs the file through
`sharp`. Only the result is stored:

1. Read with a limit on input pixels, against decompression bombs, and
   with `animated: true`, so a GIF keeps its frames.
2. Turn by the EXIF orientation, then fit inside 1500 × 1500 pixels.
   Smaller images are not enlarged. A larger one is shrunk, not refused: a
   Retina screenshot is often 2880 pixels wide.
3. Encode as lossless WebP. Flat colours and text stay sharp, and the
   result is usually smaller than the PNG was.
4. If that is over 300 KB, the content is photo-like: encode again as lossy
   WebP, quality 82, with `smartSubsample`.
5. If it is still over 500 KB, refuse with `413` and a message asking for a
   smaller image. In practice only long animations get here.

`sharp` drops EXIF and other metadata unless asked to keep it, so no GPS
position from a phone photo becomes public. The answer carries the URL,
`https://profile-cloud.intech.studio/v1/images/<id>`, which goes into the
markdown. `adapter-node` rejects bodies over 512 KB by default, so
`BODY_SIZE_LIMIT` is raised to 10 MB.

**Animated GIFs** become animated WebP under the same rules. If animation
causes trouble, static images only is an accepted fallback: the first frame
is kept.

**Read.** `GET /v1/images/:id` selects only `content_type` and `data` for
that id and answers with `Cache-Control: public, max-age=31536000,
immutable`. An image never changes under its id; a new upload gets a new
id. So the editor's browser cache, and Cloudflare if the host is proxied
through it, fetch each image once, and Postgres sees about one read per
image per viewer.

**Delete.** `DELETE /v1/images/:id`, owner only, removes the row.

**The module.** `src/lib/server/images.ts` holds the rework and the three
database calls (put, get, remove). The rework is a function of its own, so
the migration script uses the same one. Its tests run on real sample files:
a large PNG screenshot, a photo, an animated GIF, and a file of the wrong
type.

Backups: images are in the Postgres backup with everything else. There is
nothing else to set up.

### 4.8 Client changes

One module, `src/lib/api.ts`, is the only place that calls `fetch`. Its core
is a single `execute()` function that adds the base URL, the headers and the
current token, parses the answer, turns failures into one error type and
does the `401` wait-and-retry. Each endpoint is a small typed function on
top of it. The base URL is the host the element was loaded from. The element
bundled into the editor is not loaded from the host, so it uses a build
constant, the production host.

These files lose their Firebase imports and call the module instead:
`ConfigManager.ts`, `stores.ts` (signing in becomes "keep the token"),
`UserLogin.svelte`, `user_account.ts`, `ConfigCardBrowser.svelte`,
`ConfigCardDisplay.svelte`, `ConfigDescription.svelte`, `schemas.ts`.

Deleted in the same change: `src/lib/firebase.ts`, `collections.ts`,
`authProvider.ts` and its test, `src/routes/authorize/`,
`GoogleAuth.svelte`, `functions/`, `firebase.json`, `firestore.*`,
`transfer-configs-to-dev.js`, the link scripts, the owner ids in
`Configuration.json`, and the `firebase` dependency.

Behaviour that changes:

- What the user does to the cloud on purpose (Upload, publish, unpublish,
  delete, get the cloud version) waits for the server's answer and reports a
  failure. Today these are fired and forgotten.
- What the user does to a file never waits for the network. The cloud copy
  follows in the background (section 4.9).
- Ids work as in section 4.2, and local files meet their cloud copies as in
  section 4.9. The merge by `cloudId` and newer `modifiedAt` in
  `ConfigManager.ts` is removed.
- The list refreshes as in section 4.6.
- **A change of user** clears what the client keeps of the previous one: the
  list, the details and any check still running. It happens at sign-out, and
  when the editor posts a token for another user with no sign-out in between.
  Decided on 2026-12-18, so that one account never sees another's private
  configs and no request mixes the two.
- Configs load progressively (section 4.5): the list holds light entries, a
  click fetches the detail, the tree builds a profile's presets from
  `summary`, and searching cloud configs asks the server.
- The two type fix-ups done on every read (`potentiometer`, `VSN1`) are
  applied once by the migration and removed.
- The element already refuses editors below a minimum version
  (`WebComponent.svelte`). That constant becomes the cutover editor release.

### 4.9 The local folder and the cloud

Decided on 2026-11-26. The folder comes first: saving and editing configs
offline has to be solid, and the cloud is an extra on top of it.

**Principles**

- The files in `grid-userdata/configs` are the working copy. The cloud holds
  a backup of them and the versions that are shared.
- Saving, renaming, deleting and loading onto a module work from the file
  alone and never wait for the network.
- Being signed in is the switch for backup. Signed out, nothing is sent to
  the cloud.
- A file on one computer is never changed because of what happened on
  another, nor because of who is signed in. Decided on 2026-12-18: a file
  changes only through the user's own edit, rename, overwrite or delete, or
  through "get the cloud version" after confirming.

**Where a config is.** A config is a file on this computer, a cloud copy, or
both. The two indicators on a list item show exactly that, one for the
computer and one for the cloud. They no longer say which side is newer: the
states "local", "cloud" and "synced" go away. Both indicators lit is the
normal look of a backed-up config, since uploading never removes the file.
The cloud indicator lights only for the signed-in user's own cloud copy;
someone else's public config with the same id does not count (decided on
2026-12-18).

**What gives a config a cloud copy**

- It is created in the editor while signed in, as today.
- The user presses Upload on it.

Files that get into the folder any other way (copied from a pendrive,
written by an agent, created while signed out) stay local until Upload is
pressed.

**Keeping the cloud copy up to date.** While signed in, a file that has a
cloud copy of the user's own is uploaded when the file's modified time is
later than the cloud copy's. That one rule covers every way a file changes:
an edit in the editor, an edit by hand or by an agent, and edits made while
signed out, which go up after the next sign-in.

- It is checked when the element starts, at sign-in, when the folder changes
  and on Refresh.
- Uploads go one at a time, and each stores the file's time with the cloud
  copy.
- A failed upload interrupts nothing. Backup has no timer or retry of its
  own: the next check (start, sign-in, a folder change, Refresh) applies the
  rule again. Decided on 2026-12-18: the failure shows as one of the
  editor's log messages, once for a file, and not again for that file until
  an upload of it succeeds or the user changes. Being offline gives one line
  per file, not one per check. A `409` (the id is someone else's) is a
  failed upload and nothing more.
- Backup only uploads. It never changes or deletes a local file, and it
  never deletes in the cloud.
- A soft-deleted cloud copy does not count as a cloud copy. A file left on
  another computer is not uploaded again unless the user presses Upload.

**The actions**

| Action | The file | The cloud copy |
|---|---|---|
| Create, signed in | Written | Uploaded once, right after the editor lists the file. If that fails, one log message ("Upload of 'x' failed, possibly offline.") and the file stays local until Upload |
| Create, signed out | Written | None until Upload |
| Edit, rename, overwrite from a module | Written | Follows by the rule above |
| Edit one's own config that is only in the cloud | None | Changed directly, as today |
| Upload | Unchanged | Created or replaced; waits for the server and reports the result once, a failure while offline too, with no retry |
| Upload of a file whose id is someone else's | Unchanged; a copy with a new id is written next to it | The copy is created as the user's own |
| Import someone else's config | A new file with a new id | None, even while signed in, until Upload |
| Create a copy of one's own config | A new file with a new id, as Import | None, even while signed in, until Upload |
| Get the cloud version of one's own config | Written with the same id and the cloud copy's time; asks first if a file is already there | Unchanged |
| Delete in the panel | Deleted for good, not moved to the system trash, as today | Soft deleted: hidden from every list, its link stops working, the row stays in the database |
| Delete the file in the file system | Gone | Kept; the config shows as in the cloud only |
| Load onto a module | Unchanged | Unchanged; works for any config, imported or not |

**Two computers.** There is no merging and no conflict handling. If the same
config is edited on two computers, the later file time wins in the cloud,
and neither computer's file is touched.

**What the editor provides**

- It watches the folder (`startConfigWatcher` in `src/electron/main.ts`) and
  sends the whole list to the element as a `localConfigs` message whenever a
  file is added, changed or removed, as today. Each entry now also carries
  the file's modified time.
- It sets a file's time to the cloud copy's time when the file is written
  from the cloud version. Otherwise a freshly fetched file would look newer
  than its cloud copy and be uploaded straight back.
- It re-reads the folder when the element asks, which is what the Refresh
  button does on the local side.
- It says whether it has file-system access, as one more field in its answer
  to the `profileCloudMounted` message. Without access (the web editor) the
  element is cloud-only: it says so, and it hides what needs a file.

**The messages between the editor and the element.** Built on the
grid-editor branch `feat/profile-cloud-api`, which ships with the cutover.
Times are milliseconds since the epoch, as in
`src/lib/upload.ts`. A missing field means the editor does not provide it:
an editor from before this change.

- `profileCloudMounted`: the answer is
  `{ ok: true, data: "<editor version>", fileAccess: boolean }`.
  `fileAccess` sits next to `data`, so an element that reads only the version
  is unaffected. It is `false` in the web editor. Missing, the editor is an
  older one: it sends no file times and does not know `refreshLocalConfigs`.
- `localConfigs`: each entry of `configs` is the file's JSON with `fileName`
  and now `fileModifiedAt`, the file's modified time. It can carry a fraction
  of a millisecond; `shouldUpload` rounds it down.
- `configImportCommunication`: the config to write, as today. To write the
  cloud version of a config, the element adds `setFileModifiedAt`, the cloud
  copy's `modifiedAt`, and the file gets that time, to the millisecond. If
  the name changed, the file is written under the new name before the old
  name is removed. Without `setFileModifiedAt` the file gets the time of
  the write, also when the config still carries the `fileModifiedAt` of the
  list, which is the case for an ordinary edit.
  Neither field is written into the file, and neither is ever read from a
  file's content. A `setFileModifiedAt` that is not a number is refused and
  nothing is written. The element sends `setFileModifiedAt`, like
  `refreshLocalConfigs`, only when `fileAccess` is `true`. It refuses
  editors older than the cutover release anyway, by the minimum version
  (section 4.8).
- `refreshLocalConfigs` (new, no data): the editor reads the folder again,
  sends a fresh `localConfigs` message and then answers `{ ok: true }`.
  Without file access it answers `ok: false`. An older editor never answers
  it, so the element sends it only when `fileAccess` is `true`.

**Files that cause trouble**

- A file the element cannot use, for example one without an id, is skipped
  and named in a message, and the others load. Today one such file makes the
  whole local list fail.
- Two files with the same id (a file duplicated in Finder) give an error in
  the log that names both. One of them is shown, as today. Decided on
  2026-12-18: backup skips that id while more than one file holds it. When
  the user saves one of them from the editor, that one gets a new id and
  becomes its own config; the other keeps the id and its cloud copy. The
  new config follows "Create, signed in": while signed in it gets a cloud
  copy right away, and signed out it stays local until Upload. Nothing
  renames or re-ids a file on its own.

**First start after the cutover.** A file's modified time is always a moment
later than the timestamp stored inside it, which is what the migrated cloud
copy carries. So every file that has a cloud copy is uploaded once on first
start, with the same content. Nothing changes for the user.

**Not in this migration**

- Loading the bundled element by itself when there is no internet. The
  screen with the "Load Offline" button stays as it is; grid-editor issue
  #1693 keeps the idea.
- A content hash that would skip uploading a file whose time changed but
  whose content did not. It only saves traffic and can be added later as one
  column and one check.
- A folder for the web editor through the browser's directory picker.
- Sending only the changed file from the editor to the element, instead of
  the whole list.

### 4.10 Editor and website

grid-editor, in the release that ships with the cutover:

- `PROFILE_CLOUD_URL_PROD` points at the new host. The nightly address and
  the pull-request preview naming are removed, since those hosts no longer
  exist; the local option stays.
- The URL is also a saved setting (`profileCloudUrl`). On start, a saved
  value equal to an old `*.web.app` address is replaced by the new default.
- What section 4.9 lists under "What the editor provides": the file's
  modified time in the local list, setting that time on a file written from
  the cloud version, re-reading the folder on request, and the file-system
  field.
- The bundled `@intechstudio/profile-cloud-webcomponent` is bumped to the
  API-backed build.
- The move is mentioned in the release notes, which the editor's update
  prompt shows. Older editors are told by the notice of section 6, step 1.
- What the end-to-end suite needs (task 7): a user data folder of its own
  per run (`--user-data-dir`, or a variable that sets the path if that flag
  does not move the settings, the session and the single-instance lock),
  the test hook `window.__gridTest` in the desktop build behind a test flag,
  and, only if a `--require` module cannot be loaded, a switch that blocks
  sign-in at start.

Website: `api/grid-configs` calls `GET /v1/configs?owner=<username>` on the
new host instead of the Function. The hardcoded uid and the two env values
for the Function go away.

### 4.11 Hosting and Docker files

Two environments, as with Vendure: local first in Docker, then `main`.

| | Where | Database, images included |
|---|---|---|
| Production | `https://profile-cloud.intech.studio` on Coolify, deployed on every push to `main` | its own Postgres resource on Coolify, with its own scheduled backup |
| Local | `http://localhost:5200` | Postgres from the compose file |

There is no hosted dev or nightly environment and there are no pull-request
previews. Migrations run when the server starts, so a push to `main` that
changes the schema migrates production on restart. A push to `main` is also
live in every editor at once, because editors load the element at run time;
the end-to-end suite against a real editor locally is the guard (task 7).

The hosted Postgres needs the `en_US.utf8` locale, as the local image has,
so that search folds case as `Filter.ts` does.

Files, named as in the auth repo:

| File | For |
|---|---|
| `Dockerfile` | The production image: builds the app and the web component, runs the Node server |
| `docker-compose.yml` | Local development: Postgres, and the app built from the `Dockerfile` when the production image itself is to be tried |
| `docker-compose.hosted.yml` | What Coolify deploys: the app only, every value from Coolify's environment, a health check on `/healthz`. The database is the separate Coolify resource |
| `.dockerignore`, `.env.example` | As usual; `.env.example` lists every variable both compose files read |

The local loop: Keycloak from a checkout of `intechstudio/auth`
(`docker compose up`), Postgres from this repo's compose file, `npm run dev`.
A test user and its token come from the auth repo's helper
(`node e2e/test-user.ts create`, then `token <email> <password>`). API tests
do not need Keycloak: they sign tokens with a test key. Images go to the
test database like everything else.

Also: `/healthz` is added to the monitor stack in `argus`; the three
`firebase-hosting-*.yml` workflows are removed and the npm publish stays;
a runbook `docs/runbooks/hosted-profile-cloud.md` describes the Coolify
set-up in the style of the Keycloak one.

Until the cutover, `main` keeps deploying the Firebase build. The work lives
on `feat/firebase-migration`, which the Coolify application follows until
then; at the cutover the branch merges and the application follows `main`.

## 5. The migration script

One script, `scripts/migrate-from-firebase.ts`, copies everything. It
follows the conventions of the link script that already ran on production:
plain Node, the operator's own `gcloud` login and no service-account key, a
dry run unless `--commit` is passed, output that shows counts and ids only,
and a `--report` file with the full lists. It reads Firebase with admin
credentials, so it works while the projects are closed to customers.

What it does, in order:

1. **Accounts → users.** Reads every account of the Firebase project (the
   same paged read the link script uses). Each Firebase uid is mapped to a
   Keycloak id:
   - from the account's `oidc.keycloak` identity, which the link run and
     every later Keycloak sign-in wrote;
   - otherwise from its `oidc.is-auth` identity through the uid map file
     kept in the auth checkout (`--uid-map`). This covers people who first
     opened Profile Cloud from an older editor after the link run;
   - otherwise the account has no Keycloak user (the known 20). It is left
     out, with its username, its configs and the images in their
     descriptions. The report lists each one with what it owned and how
     many of its configs were public, so the owner sees what disappears
     before the real run. Their old links stop working. The data stays
     readable in Firebase for as long as the projects are kept.

   Where an account has both identities, the two routes must agree; a
   disagreement is reported and the Keycloak identity wins. Two accounts
   that map to the same Keycloak id are merged into one user; if both have a
   username, the older account's is kept and the case is reported.
2. **Usernames.** `users` and `usernames` documents become the `username`
   column. Inconsistent pairs are reported.
3. **Configs.** Every `configs` document of a migrated owner becomes a row:
   the id computed from the Firestore id (section 4.2), timestamps
   converted, the two type fix-ups applied, `access` dropped, owner
   replaced by the mapped id, and its `editor_config_index` row written with the
   function the server uses.
4. **Featured owners.** The five uids in `scripts/featured-uids.json` (moved
   there from `Configuration.json`) set `featured`. The script stops if one of them has no Keycloak id.
5. **Images.** Every `config_images` URL found in a description is read
   from Firebase Storage, reworked by the same function the upload uses
   (section 4.7), stored under the same uuid, and replaced in the markdown
   by the new URL. An animated image that is still over 500 KB after the
   rework keeps its first frame only and is reported. Images no description
   refers to are not copied.
6. **Verify.** Counts per collection and per owner against Firestore, with
   the left-out accounts accounted for; one index row per config; a
   checksum over the config payloads; every rewritten image URL answering;
   and the list of everything reported above.

On the Postgres side it insists on an empty database, or empties it with
`--reset`, and writes in one go. There is no incremental mode: every
rehearsal and the real run start from nothing.

Rehearsals load into the production database itself. Before the cutover it
is empty and nothing points at it, so real data can be loaded, looked at
through the production host with a locally built editor, and wiped again.

## 6. Cutover

Before:

- The script has run cleanly against production data at least twice, and
  real accounts have been checked on the production host.
- The editor release and the website change are ready.
- The live Firestore and Storage rules are saved to a file.

Then, with no time pressure between the steps:

1. **Close Firebase to customers.** Publish Firestore and Storage rules
   that deny everything. Admin scripts still read. Deploy one last build to
   the two `*.web.app` hosts that only shows a notice in the panel: Profile
   Cloud has moved, update Grid Editor to use it again. Confirmed on
   2026-12-18: the build is the notice only. An older editor then has no
   panel, so it cannot list, save or load local configs until it is
   updated. The files stay on disk untouched and come back with the update.

   Why the notice: an installed editor loads the panel from `*.web.app`
   every time it starts. Once the rules deny everything, that panel keeps
   running in every older editor but can no longer reach its data. Saves
   to the cloud are sent without waiting for an answer today, so they fail
   without a message, and a user who saves keeps believing their config is
   backed up. The editor's own update prompt says a new version exists,
   not that the cloud has stopped working for this one, and it can be
   dismissed or turned off. The panel is the one place in an installed
   editor we can still change, and it is where the user sees the problem.
2. **Migrate.** Run the script with `--reset --commit`. Check its verify
   output, then sign in on the production host and look at known accounts:
   own private configs, a public config, a link, an image.
3. **Release.** Merge `feat/firebase-migration` to `main` and point the
   Coolify application at `main`. Release the editor. Deploy the website
   change.
4. **Confirm.** In the released desktop editor and the web editor: sign in,
   save, publish, paste an image, see the dot on Refresh after a change
   from a second window, and open a link made before the cutover. In the
   desktop editor, a file that had a cloud copy before the cutover shows
   both indicators. Announce.

Until step 3, backing out means publishing the saved rules and redeploying
the previous build to `*.web.app`. After step 3 there is no return.

Afterwards the Firebase projects stay closed to customers and readable for
admin scripts for as long as the owner wants them. Deleting them is the
owner's step, together with the old central Auth projects, the importer and
its exports (uid map included) as the auth runbook `after-switch.md`
describes, and the Firebase secrets in GitHub and the website's env. Once
the projects are gone, older editors cannot load the element at all.

## 7. Epic and tasks

Epic: **Move Profile Cloud off Firebase.** Done when Profile Cloud runs on
the new service for every user and no repo depends on Firebase.

The project is followed in dex: one epic, the tasks below, and subtasks
added to a task when work on it starts.

How the work is run: agents carry out the tasks, steered by Claude, and
nothing starts without the owner's command. Each task has a brief an agent
can work from and a "done when" that can be checked. The owner reviews a
finished task before anything that needs it begins. There are no time
estimates; the table gives the order and what can run side by side.

| # | Task | Needs | Can run alongside |
|---|---|---|---|
| 1 | Id and backup rules as test cases | | |
| 2 | Server foundation | 1 | |
| 3 | API | 2 | 4, 8 |
| 4 | Images in Postgres | 2 | 3, 8 |
| 5 | Client on the API | 3, 4 | 8, 9 |
| 6 | Local folder and backup | 5 | 7, 8 |
| 7 | End-to-end suite | 5 | 6, 8, 9 |
| 8 | Migration script | 2, 4 | 5, 6, 7, 9 |
| 9 | Hosting | 2 | 3, 4, 5, 7, 8 |
| 10 | Editor release and website | 5, 6 | 7, 11 |
| 11 | Rehearsal on production data | 5, 8, 9 | 10 |
| 12 | Cutover | 10, 11 | |
| 13 | Clean-up | 12 | |

Tasks 11 and 12 are done together with the owner: runs against production,
and the release.

**1. Id and backup rules as test cases.** The decisions are made (sections
4.2 and 4.9). This task writes them down as code the others build on: the
function that computes a UUID from a Firestore id, the function that decides
whether a file is uploaded, and their test cases.
*Done when:* every case in the table of section 4.2 and every row of the
actions table in section 4.9 has a test, and the client and the migration
script use the same id function.

**2. Server foundation.** `adapter-node`; Drizzle schema and first
migration; database opened and migrated at start; token verification;
`/healthz`; `Dockerfile`, both compose files, `.env.example`; README section
for the local loop.
*Done when:* `docker compose up` gives a working local stack, and a request
with a token from the local Keycloak is recognised while a wrong audience, a
wrong issuer and an expired token are refused.

**3. API.** The config, user and username endpoints, the light list read
from `editor_config_index` and the full detail from `editor_configs`, create-or-replace by
id, the conversion of old Firestore ids, soft delete, the function that
builds the index row and its write in the same transaction, `?q=` with the
search rules of `Filter.ts`, the `state` value, CORS, zod validation shared
with the client.
*Done when:* tests cover ownership (nobody changes another user's config,
and an id that belongs to someone else is refused), what an anonymous caller
sees, username rules (names that differ only by case are different names),
the list never carrying payload, files or description, search giving the
same result as `Filter.ts` for the same cases (part of a word, any case,
several words, a `$` block name, nothing found for text that is only inside
a script), the search query using the trigram index (`EXPLAIN`), every
write leaving exactly one index row per config that is not deleted, `state`
changing on every kind of write, a second save with the same id replacing
the first, an old Firestore id finding its migrated config, and a deleted
config being left out of the list, failing by its link and coming back
private when it is saved again.

**4. Images in Postgres.** Section 4.7: the rework function, the module,
the three image endpoints, the body size limit.
*Done when:* locally, a 3 MB PNG screenshot is stored as WebP no larger than
1500 × 1500 and 500 KB, with its text still sharp; an animated GIF stays
animated; a photo with GPS data is stored without it; a wrong type and a
file over 10 MB are refused; the image is served with the immutable cache
header; and delete removes the row.

**5. Client on the API.** `src/lib/api.ts` with `execute()`; every Firebase
call site moved; Firebase code, `/authorize` and `functions/` deleted; ids
as in section 4.2; awaited writes for what the user does to the cloud on
purpose; the token expiry handling, tried with a one-minute lifetime, and the new
token and sign-in lengths of section 4.4 in the auth repo's realm file; the
Refresh button and its dot; progressive loading
(detail on click, kept by id and `updatedAt`, presets in the tree from
`summary`, server search next to local search); the minimum editor version.
*Done when:* in a local editor the element lists, saves, overwrites,
deletes, publishes, copies a link, loads by drag, sets a username and pastes
an image; cloud entries stay light until clicked, a profile's presets show
in the tree before its payload is fetched, and search finds part of a name
and a `$` block name both in a cloud config and in a local file;
`grep -ri firebase src` finds nothing.

**6. Local folder and backup.** Section 4.9, in the element and in
grid-editor. In the element: the two indicators with their new meaning, the
upload rule and when it is checked, Upload (a copy with a new id for a file
that is someone else's), import and "get the cloud version", the soft
delete, skipping a file it cannot use, the log error and the backup skip
for two files with one id, and cloud-only mode. In grid-editor: the file's
modified time in the local list, setting that time on a file written from
the cloud version, re-reading the folder on request, and the file-system
field.
*Done when* these scenarios of the end-to-end suite pass
(`docs/e2e-test-plan.md`): the folder alone with no internet, backup while
signed in, another account cannot change local files, and files from before
the cutover. Until scenarios of their own cover them, checked by hand in
the desktop editor: an older copy of a config on a second computer is
neither uploaded nor changed; and the web editor shows cloud-only mode.

**7. End-to-end suite.** Decided on 2026-12-18. `docs/e2e-test-plan.md`: a
Playwright suite in this repo under `e2e/`, run with `npm run e2e`. It
drives the desktop editor (`_electron.launch()` on a grid-editor checkout
named by `GRID_EDITOR_DIR`) and the web editor against the built server, a
test database on the compose Postgres and the local Keycloak, signs in
through Keycloak's real form, and manages configs on virtual modules. A
test reads the folder, the test database and the requests, and finds the
panel's parts by `data-testid` attributes, which this task adds to the
element. The grid-editor changes it needs are part of task 10.
*Done when,* run locally, the first four scenarios pass: the folder alone
with no internet, backup while signed in, another account cannot change
local files, and files from before the cutover. The other four follow in
the order of the e2e plan.

**8. Migration script.** Section 5, with the mapping, merge, left-out
account and id rules as unit tests on made-up accounts, like the link plan's
tests.
*Done when:* a dry run prints every count in section 9, and a committed run
into a local database passes its own verify step.

**9. Hosting.** Coolify: the Postgres resource with its backup and one tried
restore, the application from `docker-compose.hosted.yml`, env, domain,
health check, deploy on push; monitoring; the runbook.
*Done when:* the production host serves page, element and API from the
branch against an empty database, and a restored backup serves the same
data.

**10. Editor release and website.** The changes of section 4.10, as pull
requests that stay unmerged until the cutover.
*Done when:* an editor built from the branch works against the production
host, including an install that had the old URL saved, and the website's
list renders from the new API.

**11. Rehearsal on production data.** Run the script against production into
the production database (reads only on the Firebase side; approved for each
run), look at the reports, decide the open cases, repeat after fixes.
*Done when:* two runs in a row need no change to the script, and real
accounts have been checked.

**12. Cutover.** Write `docs/runbooks/cutover.md` from section 6 with the
exact commands, then run it.
*Done when:* the confirm step passes on production.

**13. Clean-up.** README rewritten for the new setup; the auth documents
updated to say Profile Cloud no longer uses Firebase; the list of what the
owner deletes, handed over.
*Done when:* the docs describe only what runs.

## 8. Choices for the owner

Settled in the review: the relational model and its simplifications; a
Postgres resource of its own; local and production only; downtime
at the cutover; the request wrapper in the client; no version history.

Settled on 2026-11-26:

- One UUID per config, made by the client, with old Firestore ids converted
  on the server so old links keep working (section 4.2).
- The folder first and the cloud as an extra; sign-in as the switch for
  backup; one upload rule by file time; two indicators and no sync states;
  soft delete in the cloud; a Refresh button (section 4.9).
- Half-finished edits reaching a public config through backup are accepted
  as a minor annoyance.
- Left out on purpose: a content hash, a "differs" mark, a separate backup
  switch, safer file writes in the editor, new ids given to duplicate files
  automatically, and loading the offline element automatically (grid-editor
  issue #1693).

Settled on 2026-12-04:

- Images in Postgres instead of R2, reworked to WebP within 1500 × 1500
  pixels and 500 KB (section 4.7).
- Animated GIFs become animated WebP; static only is an accepted fallback
  if animation causes trouble.

Settled on 2026-12-07:

- A config deleted in the panel removes the local file for good, as today.
  It does not go to the system trash.
- The list loads first and a config's content when it is asked for, with
  nothing fetched in the background. The list and search read a dedicated
  index table, `editor_config_index`, kept in the same transaction as the config,
  with trigram indexes for today's substring search. No separate search
  service; Meilisearch stays the option if search needs more later
  (sections 4.3 and 4.5).
- Accounts without a Keycloak user are left out, with their configs
  (section 5, step 1).
- Sign-in lasts like in other hobby apps: one-hour tokens, and a sign-in
  that ends only after 6 months without use (section 4.4).
- Usernames stay case-sensitive, as today.

- Older editors get the notice from a last deploy to `*.web.app`, next to
  the update prompt and the release notes (section 6, step 1, which also
  says why it matters).

Settled on 2026-12-18, after tracing editor updates against the code
(`docs/editor-upgrade-scenarios.md`):

- A file becomes its own config with its own id only when the user makes a
  change on purpose, never automatically. Another account on the same
  computer cannot change a local file (sections 4.2, 4.8 and 4.9).
- Older editors get the notice only. They lose their local configs in the
  panel until they update; the files are untouched (sections 1 and 6).
- Backup skips an id that two files hold; saving one of them in the editor
  gives it a new id (section 4.9).
- The cloud indicator counts only the user's own cloud copy; import no
  longer makes a cloud copy (section 4.9).
- A failed upload is logged once and not retried by a timer. A config
  created while signed in whose first upload fails stays local until
  Upload (section 4.9).
- An end-to-end suite in this repo replaces most hand checks (task 7).

Nothing is open.

## 9. Checks that need production access

All are reads. Each run needs the owner's approval.

- The live Firestore and Storage rules, copied from the console.
- The script's dry run, which reports:
  - accounts in total, mapped by each route, and without a Keycloak user;
    what the latter own and will be left out (configs, how many public,
    images);
  - accounts merged into one user; username conflicts;
  - configs in total and public, the size of the full list in bytes, and
    the largest single config;
    configs whose `access` is not `[owner]`; configs whose owner has no
    account;
  - whether all five featured uids map;
  - image URLs in descriptions, and objects, total bytes and the largest
    object under `config_images/`; how many are animated, and how many
    would still be over 500 KB after the rework.
- Request logs of the three Functions for 30 days: is the website really
  the only caller.

## 10. Risks

- **A wrong owner mapping** would show people the wrong private configs. It
  is derived from identities Firebase holds, checked two ways where
  possible, verified by per-owner counts, and tried with real sign-ins
  before the cutover.
- **Local files and their cloud copies must line up after the id change.**
  They do so through the id computed from the old `cloudId` (section 4.2).
  Task 1 tests the rule and task 6 checks it in a real editor.
- **The file's time decides what is uploaded, not its content.** A file
  that is older in content but newer in time, for example one copied back
  from somewhere or checked out from git, replaces a newer cloud copy. So
  does a file that was emptied or broken. Both are accepted: the file is the
  truth and the cloud follows it.
- **Without sync states, nothing tells a user that a file has no cloud
  copy** beyond the cloud indicator being off. Files that arrive in the
  folder from outside are not backed up until Upload is pressed.
- **Every file with a cloud copy is uploaded once on the first start after
  the cutover** (section 4.9). The content is the same and the files are
  small, but it is a burst of requests on release day.
- **Every desktop user has to update.** The notice says so and the web
  editor needs nothing. Until then an older editor cannot list, save or load
  its local configs, though the files are untouched.
- **About 20 accounts and their configs are not migrated.** Their public
  configs and links disappear. The dry run shows exactly what, before the
  real run, and Firebase keeps a readable copy until the projects are
  deleted.
- **A sign-in that lasts 6 months without use** means a refresh token
  that stays valid that long. In the web editor it is kept in the browser's
  storage, where a script injected into the page could read it. Accepted
  for a hobby tool with nothing more sensitive behind it than configs;
  signing out ends it.
- **A push to `main` is live everywhere at once**, with no nightly host in
  between. Schema changes and element changes are tried locally against a
  real editor first.
- **Progressive loading changes how the client holds configs.** Today
  every config is complete in memory; afterwards cloud entries are light
  until clicked, while local files stay complete. The merge of the two, the
  tree and search each have to work with both, and search runs in two
  places (the server for cloud configs, the client for local files) that
  must give the same answer. It is the largest change to existing client
  code; task 3 tests the two searches against the same cases and task 5 is
  checked against the rest.
- **Rules nobody has read.** The live rules may allow things the API will
  not, such as editing someone else's config. That tightening is intended.
- **No return after the release.** What makes that acceptable: rehearsals
  on real data, the way out before step 3, and the untouched Firebase copy.

## 11. Where Profile Cloud is heading

Context from the owner, 2026-11-25. **None of this is built in the
migration.** It needs larger editor changes and is its own project. It is
written down because it decides a few things here.

The direction:

- **A whole control surface as one thing.** Today a profile holds one
  module's page config and that page's files. The aim is one saved unit for
  the interconnected surface: all connected modules, their configs and
  their files for the active page, written to a local file and loaded onto
  the modules in one action (one by one underneath, with the existing Grid
  logic). The name is open; "collection" and "surface" are the candidates.
- **A shadow copy.** When a module is unplugged its code is gone from the
  editor. A copy of the last known setup, kept by the editor, would cover
  that.
- **Smaller pieces stay.** Snippets and control element configs remain, and
  a larger config can be opened to take one piece out of it. An
  organisational layer comes on top.
- **No version history.** Undo and redo through stored versions was
  considered and is not wanted.
- **The panel.** A plain list, with the selected config's description in
  its own box beside it, or moved into the configuration panel. An idea, to
  be compared with how other software does it.

What follows for this migration:

- **One row is one self-contained document, shaped like the local file.**
  The server does not interpret the payload, apart from the one function
  that derives the summary and the search text, and the kind of config is a
  plain text field. A surface later is a new kind with a bigger
  payload, not a new table and not a set of references between rows.
- **Identity belongs to the document.** Pieces inside a config are found by
  their place in it, not by ids of their own. The id rules (section 4.2)
  only cover whole documents, and a surface file will get its id the
  same way a profile does.
- **The list should not carry payloads.** Surfaces will be several times
  the size of a profile, and a list with a detail box only needs the
  payload of the selected config. Section 4.5 does this now: a light list,
  and description, payload and files when a config is clicked.
- **The local file is the working copy, the cloud is the share and the
  backup.** Nothing in the API assumes a config exists only in the cloud,
  and the folder handling of section 4.9 is treated as a core feature.
- **No history tables.** One row per config, overwritten on save.
- **The shadow copy is the editor's business.** It should live outside
  `grid-userdata/configs`, or every shadow file would appear in the list.

## Sources

- Sign-in as it runs: `intechstudio/auth` (`README.md`,
  `realm/intechstudio.json`, `importer/uid-map.ts`, `e2e/test-user.ts`);
  grid-editor PR #1687 (`src/electron/auth.ts`,
  `src/renderer/lib/auth.web.ts`); profile-cloud PR #191 and this repo's
  README, "Authentication".
- The config folder: grid-editor `src/electron/main.ts`
  (`startConfigWatcher`), `src/electron/src/profiles.ts`,
  `src/renderer/main/panels/profileCloud/ProfileCloud.svelte`; in this repo
  `src/lib/configmanager/ConfigManager.ts` and
  `src/lib/components/tree/ProfileCloudTreeItem.svelte` (the two
  indicators).
- The offline screen that stays as it is:
  https://github.com/intechstudio/grid-editor/issues/1693
- What was run on production and what still waits for this migration:
  `webapps/docs/auth/runbooks/stage-2.md`, `after-switch.md`,
  `hosted-keycloak.md`.
- SvelteKit `adapter-node` (`BODY_SIZE_LIMIT`, `ORIGIN`): https://svelte.dev/docs/kit/adapter-node
- SvelteKit page options (`ssr` per route): https://svelte.dev/docs/kit/page-options
- Drizzle migrations: https://orm.drizzle.team/docs/migrations
- Drizzle column types and custom types: https://orm.drizzle.team/docs/column-types/pg, https://orm.drizzle.team/docs/custom-types
- Postgres TOAST and column storage: https://www.postgresql.org/docs/current/storage-toast.html
- Postgres trigram indexes for `LIKE` and `ILIKE`: https://www.postgresql.org/docs/current/pgtrgm.html
- Keycloak token and session lengths, offline sessions: https://www.keycloak.org/docs/latest/server_admin/#_timeouts
- Today's search rules: `src/routes/Filter.ts`; the editor's update prompt:
  grid-editor `src/electron/src/updater.ts`; the scope both editors ask
  for: grid-editor `src/electron/auth.ts`, `src/renderer/lib/auth.web.ts`
- `sharp` (resize, WebP output, animated input): https://sharp.pixelplumbing.com/api-output#webp, https://sharp.pixelplumbing.com/api-constructor
- Identity Toolkit `accounts:batchGet`: https://cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/batchGet
