# End-to-end tests for configs, the folder and the cloud

Status: **decided on 2026-12-18.** The suite lives in this repo under
`e2e/`, as proposed below, and is a task of its own in section 7 of
`docs/firebase-migration-plan.md`. Few unit tests, and one suite
that drives a real editor against a real Profile Cloud, Postgres and
Keycloak. It manages configs on connected and virtual modules. It checks
local saves with no internet and backup while signed in, and it proves that
signing in with another account cannot change local configs. The upgrade
cases it draws on are in `docs/editor-upgrade-scenarios.md`.

## What exists

- **grid-editor** has Playwright 1.61.1 with page objects for modules,
  virtual modules, action blocks and preferences (`playwright-tests/`). It
  runs only against the **web build**: `playwright.config.js` starts
  `npm run web-dev` on port 5273, and CI runs it on every push
  (`.github/workflows/playwright.yml`). There is a test hook
  `window.__gridTest`, in the web build only (`src/renderer/App.svelte:368-372`).
  No test launches Electron or opens Profile Cloud. Unit tests use vitest.
- **Virtual modules** need no hardware. `ConnectionSimulator` answers config
  writes, page store, clear and discard
  (`src/renderer/runtime/connection-simulator.ts:119-239`), so a profile
  or preset can be saved from a virtual module and loaded onto one. The
  module file system is not simulated, so a profile saved from a virtual
  module has no `files` (`ProfileCloud.svelte:259-263` catches the
  failure).
- **grid-fw-wasm and grid-virtual-screen** are not git repositories. They
  are Emscripten pages from 2024: firmware images, and a Lua screen
  preview on a canvas. Neither is connected to the editor, and the suite
  does not need them.
- **The auth repo's `e2e/test-user.ts`** creates a verified user, deletes
  it, and gets an ID token by running the code flow as `grid-editor`. The
  token is an ID token only, valid 5 minutes locally, with no refresh
  token.
- **This repo** has five `node --test` files: `configId`, `upload` (the
  backup rule), `auth` (token checks with a test key), `authProvider`
  (which goes with Firebase), and `keycloakLinkPlan` (the link script).
- The web editor's folder calls are stand-ins that reject
  (`src/renderer/preload-window-config.ts:69-79`).

## The proposal

**Tool:** Playwright Test, the tool grid-editor already uses. It runs two
projects. One launches the desktop editor with `_electron.launch()`; the
other runs the web editor in Chromium.

**Where:** this repo, in `e2e/`, run with `npm run e2e`. Most of what the
suite tests lives here (the element and the API) and changes here, and a
push to `main` reaches every editor at once (plan, section 4.11). So the
guard belongs in this repo's loop. The editor comes from a grid-editor
checkout named by `GRID_EDITOR_DIR`, built once with `npm run s:build`.
Its page objects for virtual modules are imported from that checkout.

**How it starts everything:**

| Part | How |
|---|---|
| Postgres | The compose Postgres on 5435. Global setup creates the database `profile_cloud_e2e` and teardown drops it |
| Profile Cloud | The built server (`node build`) as Playwright's `webServer`, on its own port, against that database, with `PUBLIC_APP_ENV=development`. The element then reports "development", and the editor signs in at the local Keycloak (`src/shared/auth-provider.ts`, `configuration.json:64`) |
| Keycloak | The auth checkout's Keycloak on 3001, already running. The suite does not start or stop it. Users come from `test-user.ts create` and are deleted at teardown |
| Desktop editor | `_electron.launch()` on `<GRID_EDITOR_DIR>/dist/main/index.js` with a fresh `--user-data-dir` per test. Before launch, the test writes the settings file in that directory: `profileFolder` is a temporary folder and `profileCloudUrl` is the test server |
| Web editor | grid-editor's `web-dev`, with `VITE_PROFILE_CLOUD_URL` set to the test server (`app-helper.store.ts:108-110`) |

**Signing in, for real.** The desktop editor opens the system browser
(`auth.ts:374`). The test replaces `shell.openExternal` in the main process
with `electronApp.evaluate` and keeps the authorize URL. It then fills
Keycloak's form in a Playwright page, and the redirect lands on the editor's
loopback listener (`auth.ts:336-375`). This exercises real tokens, refresh
and sign-out with no change to the editor. The web editor redirects in its
own page, and Playwright fills the form there.

**Going offline.** `context.setOffline(true)` on the editor's window cuts
the element's loading and every API call, as no internet does. The
token refresh in the main process uses Node's `fetch`, which `setOffline`
does not touch. For "start offline while signed in", the suite launches the
editor with a small `--require` module that makes requests to the issuer
fail until the test lifts the block. If Electron refuses this for the
build, that is one switch the editor needs (see the last section).

**What a test looks at.** For files, it reads the folder directly: bytes,
ids and modified times. For the cloud, it queries the test database:
owner, `modified_at`, `deleted_at` and payload. For the network, it counts
requests per path (`page.on("request")`). For the panel, it uses
`data-testid` attributes on list items, both indicators and the action
buttons. The client task adds these.

Tests run one at a time, since there is one Electron window per test. Each
test has its own users, folder and user data, so no test cleans up after
another.

## The first scenarios, in the order to build them

Each scenario replaces the plan's "done when" lines named under it. Those
lines become "this scenario passes".

**1. The folder alone, with no internet.** *Setup:* an empty folder,
signed out, element loaded, then offline. *Steps:* add a virtual EN16,
change an event's action and save it as a profile; rename it; overwrite it
from the module; load it onto a second virtual module; delete it. The test
writes a file into the folder, changes it and removes it, then writes a file
with no id. *Checks:* the file appears with an id; a rename renames the
file; the overwrite changes the payload; the second module's events equal
the saved ones; delete removes the file. Each action finishes without
waiting on the network, and no request goes to the API. Outside changes
show without a restart. The file without an id is named in a message while
the others load.
*Replaces, in "Local folder and backup":* added, changed and removed without a restart, and
Refresh; saved, renamed, deleted and loaded with no network; a file without
an id skipped.

**2. Backup while signed in.** *Setup:* user A signs in through the editor.
*Steps:* save a config. Edit the file by hand. Sign out, edit it again, then
sign in. Drop a new file into the folder, then press Upload on it. Delete one
config in the panel, and another in the file system. Get the cloud version
of a config that is only in the cloud. *Checks:* the new config has a row
with the file's id, owner A, and `modified_at` equal to the file's time.
The hand edit goes up. Nothing goes up while signed out, and the edit goes
up at sign-in. The dropped file stays local until Upload. The panel delete
removes the file and sets `deleted_at`, and the list hides the config. The
file-system delete keeps the row, and the config shows as cloud only. The
fetched file has the same id and the copy's time, and the next Refresh
sends no `PUT`.
*Replaces, in "Local folder and backup":* the backup bullets, the Upload bullet and both delete
bullets; the cloud half of "Client on the API": "lists, saves, overwrites, deletes";
and every case in `tests/upload.test.ts`.

**3. Another account cannot change local files.** *Setup:* A signs in and
makes three configs, one public and one private. The test adds a file in
the old format whose computed id has a row of A's. It records the folder:
the hash and time of every file. *Steps:* sign out and sign in as B. Press
Refresh and wait for two backup checks. Press Upload on A's private file.
Get the cloud version of one of B's configs. Sign in as A over B's session,
with no sign-out, then sign in as B again the same way. *Checks:* A's files
are byte for byte the same with the same times; Upload added a new file and
left A's alone. No row of B's carries an id of A's files, and A's rows
changed only through A's own uploads. B's panel never shows a private
config of A's. Back as A, an edit to A's file goes up to A's row.
*Replaces:* the owner's requirement itself. It needs the rule decided in
`docs/editor-upgrade-scenarios.md`.

**4. Files from before the cutover.** *Setup:* migrated rows for A, with
ids computed from Firestore-style ids, and files written the way today's
element writes them: a random `id`, `cloudId`, `owner`, `localId`, and
`modifiedAt` in the JSON. Fixtures are taken from real v1.8.1 files. Add
one file whose `cloudId` has no row, and two files with the same `cloudId`.
*Steps:* start the editor and sign in as A, then press Refresh twice.
*Checks:* matched files show both indicators. Each is uploaded once and
only once. The file without a row shows as computer only. The duplicate is
logged and not uploaded twice. No file changes on disk until it is edited,
and after an edit it carries the computed id and no `cloudId`.
*Replaces, in "Local folder and backup":* "a file that had a cloud copy before the migration
shows both indicators"; the desktop part of the cutover's confirm step.

**5. Two computers.** *Setup:* two editors, each with its own user data and
folder, both signed in as A. *Steps:* get the cloud version on the second;
edit on the first; press Refresh on the second; then edit on the second.
*Checks:* the first editor's edit goes up. The second editor's older file
is neither uploaded nor changed. Its later edit then wins.
*Replaces, in "Local folder and backup":* "an older copy on a second computer is neither uploaded
nor changed".

**6. Starting offline while signed in.** *Setup:* A signed in; quit the
editor; block the issuer; start it again. *Steps:* edit a file, then lift
the block. *Checks:* no upload while blocked, and the panel shows the
signed-out state. Within a minute of lifting the block, the editor posts
`login` and the edit goes up.
*Replaces:* the "first start offline" case of the upgrade document, which
no "done when" covers today.

**7. The web editor, cloud only.** *Setup:* the web project, A signs in in
the page. *Steps:* save a config from a virtual module, publish it, and
paste an image into its description. *Checks:* the panel says it is cloud
only and hides what needs a file. The config is created in the cloud with
an id made by the client, and the image URL answers.
*Replaces:* "the web editor shows cloud-only mode" in "Local folder and
backup"; the web half of the list in "Client on the API"; and the cutover's confirm step.

**8. Links and imports.** *Setup:* A with a public config, and a migrated
public config with an old Firestore id. *Steps:* A copies a link. B opens
it through the editor's deep-link handler (`main.ts:480-481, 575`), opens
the old link, and imports both. *Checks:* both links open the config.
Each import is a new file with a new id and is not uploaded, and two
imports give two files.
*Replaces:* "publishes, copies a link" in "Client on the API"; the link and import rows of
the table in section 4.2; "open a link made before the cutover" in the
confirm step.

## What it makes unnecessary

- `tests/upload.test.ts`, once the backup, other-account, old-files and two-computer scenarios pass, and the client unit
  tests planned for the merge, the indicators, the `409` handling and the
  folder rules. "Every row of the actions table has a test", from the task
  "Id and backup rules as test cases", is met by the scenarios.
- The manual "done when" checks of "Client on the API" and "Local folder
  and backup", and the local part of the
  cutover's confirm step, which becomes "the suite passes against the
  production host".
- `tests/authProvider.test.ts` goes with the Firebase code anyway.

**Kept,** because the editor cannot reach these cases or because they cost
nothing:

- `tests/configId.test.ts`: the contract shared with the migration script.
- The token checks in `tests/auth.test.ts`.
- The API's HTTP tests for search parity with `Filter.ts`, the trigram
  `EXPLAIN`, one index row per config, the `state` value and username
  rules.
- The image rework tests.
- The migration script's tests.

## What it needs from grid-editor that does not exist yet

1. **The plan's own editor changes,** which the backup, other-account, old-files and two-computer scenarios
   depend on: the
   file's modified time in the local list, setting that time on a file
   written from the cloud version, re-reading the folder on request, and
   the file-system field (section 4.10).
2. **A separate user data folder per run.** Check that `--user-data-dir`
   moves the settings store, the session file and the single-instance lock
   (`main.ts:435`). Without it, a test editor collides with the owner's
   installed one. If it does not, an environment variable that sets the
   user data path is needed.
3. **A way to block sign-in at start,** for the offline-start scenario, only if the
   `--require` module cannot be loaded into this Electron build.
4. **The test hook in the desktop build too.** `window.__gridTest` exists
   only in the web build (`App.svelte:368`). The suite needs it under a
   test flag in Electron to reset toasts between steps, as the web suite
   does.
5. **For CI later:** on Linux the editor stores the session only if
   `safeStorage` can encrypt (`auth.ts:113-158`), so the runner needs a
   keyring, or the restart scenarios run on macOS. The job also needs
   Keycloak with the realm, Postgres, a grid-editor checkout and build, and
   `xvfb`. Running locally comes first.
