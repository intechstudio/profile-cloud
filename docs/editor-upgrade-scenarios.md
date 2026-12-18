# What happens to a customer's configs when they update the editor

Status: **for review, 2026-12-18; the gaps were decided the same day and
are in the plan.** This document traces the plan
(`docs/firebase-migration-plan.md`, sections 4.2, 4.9, 4.10 and 6) against
the code. It does not change the plan. The code it cites is grid-editor
v1.8.1 (`544547cac`, the tip of `stable`) and this repo at `d8ea21a`.
"The new element" is the API-backed Profile Cloud that ships with the
cutover; "the cutover release" is the editor that ships with it.

## What the cases rest on

1. **The element writes every config file. The editor stores what it is
   sent.** `saveConfig` (grid-editor `src/electron/src/profiles.ts:154-200`)
   writes the JSON it gets, makes an id only when there is none (159-161),
   and picks a free file name unless `fileName` names the file being
   saved (163-179). Creating, importing, saving and downloading all go
   through it (`ProfileCloud.svelte:376-382`). The editor side has been the
   same since 1.5.0: the folder watcher (`src/electron/main.ts:1100-1131`),
   the `localConfigs` message, and the answer to `profileCloudMounted`,
   which is the bare version string (`ProfileCloud.svelte:373`). So what a
   file contains depends on the element that wrote it. The editor version
   only decides how the user signs in and which element loads.
2. **What a file written today carries.** `id` is a random UUID that the
   editor makes, because the element sends `id: undefined` for a new file
   (`ConfigManager.ts:267-271`). `cloudId` is the Firestore id, present
   only if the file was saved while signed in (243-265, 271). `owner` is
   the Profile Cloud Firebase uid of whoever was signed in (273).
   `localId` comes from the editor (`ProfileCloud.svelte:243`), and
   `modifiedAt` inside the JSON is set at every save
   (`ConfigManager.ts:236`). After the cutover a file goes by
   `configId(cloudId || id)` (`src/lib/configId.ts:27-29`). Nothing in the
   client can map the old Firebase `owner` to a Keycloak id.
3. **Which element an editor loads.** It loads the saved setting
   `profileCloudUrl`, or the default `PROFILE_CLOUD_URL_PROD`
   (`app-helper.store.ts:108-110`). A setting is written to disk only when
   it differs from the default (239-252), so most installs have nothing
   saved and simply follow the new default. Installs that chose the
   nightly or typed an address have that address saved, and the plan's
   rewrite on start covers them. Every editor up to 1.8.1 has
   `https://profile-cloud.web.app` as its default (`configuration.json:63`).
   An older editor therefore never loads the new element; it gets
   whatever `*.web.app` serves. The element's minimum-version check
   (`src/WebComponent.svelte:24`) never meets an older editor in practice.
4. **No internet.** The `import()` of the element fails, and the panel
   shows "Sorry, can't load Profile Cloud" with **Load Offline**
   (`ProfileCloud.svelte:494-496, 544-561`). Load Offline runs the element
   bundled into the editor, the npm package `profile-cloud-offline`.
5. **Sign-in.** 1.7.x and earlier sign in through the central Firebase
   project, inside the renderer (v1.7.7 `src/renderer/lib/auth.store.ts`).
   1.8.0 replaced that with Keycloak in the main process and does not read
   the old session, so an update from 1.7.x starts signed out. 1.8.x
   keeps an offline session. At start it refreshes it
   (`src/electron/auth.ts:465-470`). If the network fails, it retries
   every minute and publishes nothing (227-237), so the element sees no
   sign-in until a refresh succeeds. A revoked or expired session
   publishes `logout` (231-233). Signing in while already signed in
   publishes a new `login` with no `logout` in between, because `login()`
   does not drop the current session (347-375, `acceptTokens` 168-192).
6. **The web editor has no folder.** Its `saveConfig` rejects
   (`src/renderer/preload-window-config.ts:69-79`). Its configs are cloud
   only, before the cutover and after it.

## The cases

"Matches" means that the plan says this and that the code allows it.

### Updating, signed in or not

| Case | What the customer sees | The file | The cloud copy | Plan |
|---|---|---|---|---|
| From 1.7.x or earlier | Signed out after the update. Signs in with Keycloak: same email, password from the recovery mail or "forgot password", or Google | Untouched until edited | Once signed in, uploaded once with the same content (the first-start rule), then follows the file | Matches. 1.8.0 updaters already went through this sign-in |
| From 1.8.x, session still valid | Signed in; nothing visible changes | Untouched | Uploaded once at the first check, then follows the file | Matches |
| From 1.8.x, unused for longer than the realm allows | Signed out. Today that is 30 days; after the realm change it is 6 months | As if signed out | As if signed out | Matches |
| Signed out at the update and after it | Their files, and everyone's public configs | Untouched | Nothing is sent | Matches. No cloud indicator lights while signed out, not even for their own public configs: it counts only the signed-in user's own copy (decided, see "the cloud indicator" under gaps) |
| Signs in weeks later | Nothing special | Untouched | Every file newer than its copy goes up, including edits made while signed out | Matches |

### Kinds of file and config

| Case | What the customer sees | The file | The cloud copy | Plan |
|---|---|---|---|---|
| File with a `cloudId` whose Firestore config was migrated | Both indicators | Keeps `cloudId` until the next save. Then it takes the computed id and loses `cloudId` | Uploaded once, then follows the file | Matches |
| File without `cloudId` (made or imported while signed out, or copied in) | Computer only | Untouched | None until Upload | Matches |
| File whose cloud copy was deleted before the cutover (a hard delete today, `ConfigManager.ts:226-230`) | Computer only | Untouched | None. Upload recreates it under the computed id, private | Matches |
| Config only in the cloud | Cloud only | None until "get the cloud version", which writes the same id with the copy's time | Unchanged | Matches |
| Own public config | As above, and public | As above | Every edit goes up, half-finished ones too | Matches; accepted in section 8 |
| Someone else's config imported **before** the cutover | Signed in at the time: both indicators. Signed out at the time: computer only | Untouched | An import while signed in made a cloud copy of the user's own: the copy gets `id: ""` and is saved with `createMissingConfigs` (`EditorLayout.svelte:620-640`, `ConfigManager.ts:245-265`). That copy is backed up like any other | Matches. After the cutover an import makes no cloud copy (plan table, `tests/upload.test.ts:59`). The review sheet still lists import as unchanged (see "the review sheet" under gaps) |
| A file received from another person, carrying their `cloudId` | Computer only, public or private: someone else's copy does not light the cloud indicator | Untouched. Upload writes a copy with a new id next to it | Upload is refused with `409`, then the copy is created as the user's own | Matches since the decisions (next section, and "the cloud indicator" under gaps) |
| Two files with the same `cloudId` (a file duplicated in Finder) | One is shown, and the log names both | Both untouched | The plan does not say which file backup uploads. Both can, and the newer time wins on each check | A gap: "two files with one id" |
| A config of one of the ~20 accounts left out | Their old account cannot sign in. With a new Keycloak account, Upload on an old file creates a copy under the computed id, since no row has it | Untouched | Comes back as their own, private | Matches. Worth telling them |

### Offline

| Case | What the customer sees | The file | The cloud copy | Plan |
|---|---|---|---|---|
| Update installed offline, or first start offline | "Can't load Profile Cloud" and Load Offline, as today. Load Offline runs the bundled new element: the list, saving and loading work. No sign-in reaches it, because the refresh is failing | Saved as usual | Nothing is sent | Matches ("not in this migration") |
| The network comes back while the bundled element is open | Within a minute the refresh succeeds and the editor posts `login`, and backup runs | Untouched | Uploaded | Matches, if the bundled element knows the API address. It is not loaded from the host, so the address cannot come from where the script came from (see "the bundled element's API address" under gaps) |

### Two computers

| Case | What the customer sees | The file | The cloud copy | Plan |
|---|---|---|---|---|
| The first computer updated, the second not | The second shows the notice (section 6, step 1) | Edits on the second stay there | The first computer's uploads set the copies | Matches |
| The second updates later | Nothing special | Untouched | Its files go up only where the file time is later than the copy's | Matches "the later time wins". A file on the second computer restored from a backup or copied anew gets a fresh time and overwrites the first computer's newer content. Accepted in section 10 |

### Skipping the update, and going back

| Case | What the customer sees | The file | The cloud copy | Plan |
|---|---|---|---|---|
| Stays on an older editor for months | The panel from `*.web.app`, which the plan reduces to a notice. The panel is the only place to save configs, load them or list them, so local configs stop working there, against "local configs keep working" in section 1 | Untouched, but the user cannot work with it | None | **A gap:** "the notice build" |
| The same, after the Firebase projects are deleted | "Can't load" and Load Offline. Load Offline runs the old bundled element: the local list works and sign-in fails | Usable | None | Matches |
| Updates after months | As in the first table. Computed ids and migrated rows do not expire | | | Matches |
| Goes back to an older editor after updating | The notice again. The URL rewrite only replaces the value in memory: it equals the new default, so it is never written (`app-helper.store.ts:239-252, 302-315`), and the older editor still finds the old address or its own old default | Readable, provided the new element keeps the fields the old element requires (`schemas.ts:13-39, 51-54`). One file that fails that check empties the whole old list (`EditorLayout.svelte:92-94`). The plan keeps the format; the end-to-end suite should check it | None | Matches |

Going back has one rare path that loses a file's identity. The old bundled
element is signed in (possible while Firebase Auth still exists), and the
user presses Upload on a file written by the new element. That writes a
fresh Firestore `cloudId` into the file (`ConfigManager.ts:246, 271`). Back
in the new editor, the file goes by that `cloudId` instead of its own id
(`configId.ts:28`) and shows apart from its cloud copy. The answer to "the notice build" under gaps
closes this path: if the last `*.web.app` build mounts, the editor never
offers Load Offline.

## Signing in with another account on the same computer

Setup: the folder holds user A's files, some with private cloud copies, some
public, and some in the old format with `cloudId`. User B signs in, either
after A signs out or directly over A's session (fact 5).

What each rule does to A's files:

1. **Automatic backup.** `shouldUpload` (`src/lib/upload.ts:44-58`) needs a
   copy with the file's id that the signed-in user owns and that is not
   deleted. A's ids belong to A's rows. B's list holds A's public configs
   under owner A and A's private ones not at all, so nothing is uploaded.
   Backup never writes a file. This is safe as long as the user id, the
   list and the token of a request belong to the same user. Two places
   let them drift apart:
   - **The account changes without a `logout`.** A check that started as
     A can send its `PUT` with B's token and get `409`. The plan gives the
     new-id answer to `409` only for Upload. If backup handled `409` the
     same way, it would rewrite A's file.
   - **The `401` wait-and-retry** (section 4.4) retries "with the next
     token from the editor". If that token is B's, a config A created
     while signed in is created under B, and A's file gets `409`.
2. **Upload on A's file while B is signed in.** `PUT` returns `409`, so the
   plan's client gives the file a new id and uploads it. That rewrites
   A's file in place, because the element passes the existing `fileName`
   (`profiles.ts:169-193`). The content is the same, but A's file now
   carries B's id and B's cloud copy holds A's work. When A signs in
   again, the file is no longer A's and is not backed up. A sees their
   cloud copy as cloud only, next to a computer-only file with the same
   content, and pressing Upload there gives a third id. A's private and
   soft-deleted configs behave the same: their rows still exist, so the
   server answers `409` all the same. **This is the one place where a
   local file changes because of who is signed in.**
3. **Get the cloud version of B's own config.** Ids are unique across
   owners: the id is the primary key, and `PUT` refuses another user's id.
   So the file can only meet a file with B's own id, and the plan asks
   first. A file with the same name gets a numbered name
   (`profiles.ts:169-174`). This is safe if the client passes the
   `fileName` only of the file with that id.
4. **Delete in the panel.** A's file is deleted for good, exactly as when
   signed out. It is a deliberate act, and the account does not change the
   outcome. The client must send `DELETE` only for B's own copy; the API
   refuses A's.
5. **B edits A's file.** The file is written, as the user asked, and it is
   not uploaded, because it is not B's. A file in the old format takes its
   computed id, which is A's config id, so it keeps its identity.
6. **What the client keeps.** The client keeps every detail it loads, by id
   (section 4.5). If nothing clears it at sign-out or at a change of
   account, B's panel can show the description and payload of A's
   private configs. That exposes A's data, though no file changes.

**The smallest rule that prevents it:** *the client never changes the id of
a file that already exists. Upload on a file whose id belongs to another user
writes a copy with a new id, as Import does, and uploads the copy. The
original stays as it was.* Two sentences go with it. Backup treats `409` as
a failed upload and nothing more. A request is retried after `401` only with
a token for the same user, and a change of user clears what the client keeps
of the previous one: the list, the details and any check still running.

With these rules a local file changes only through the user's own edit,
rename, overwrite or delete, or through "get the cloud version" after
confirming. None of these depends on who is signed in.

## Gaps, each with a proposed answer

- **The notice build takes away local configs in older editors.** Section
  6, step 1 says the last `*.web.app` build "only shows a notice", but
  section 1 promises that local configs keep working. *Proposal:* that
  build is today's element with sign-in and every Firestore and Storage
  call removed and the notice on top. It still answers
  `profileCloudMounted`, so the editor does not offer Load Offline. List,
  save, rename, delete and load onto a module keep working.
  *Decided:* notice only; the plan now says that older editors lose local
  configs in the panel until they update, and the files stay untouched.
- **Upload of a file whose id is someone else's rewrites the file.**
  *Proposal:* the rule above. Upload makes and uploads a copy, and the
  original is not touched.
  *Decided:* adopted as proposed (plan, sections 4.2 and 4.9).
- **`409` in backup, `401` retries across accounts, and stale state after
  a change of account.** *Proposal:* the two sentences above.
  *Decided:* adopted as proposed (plan, sections 4.4, 4.8 and 4.9).
- **Two files with one id.** The plan shows one and logs both, but does
  not say what backup does. *Proposal:* backup skips an id that more than
  one file holds until only one is left. The log error already names
  both files.
  *Decided:* adopted, and saving one of them from the editor gives it a new
  id; the other keeps the id and its cloud copy (plan, section 4.9).
- **The cloud indicator for a copy that is not the user's.** A public
  config of someone else with the file's id lights the indicator, which
  reads as "backed up". *Proposal:* the cloud indicator lights only for
  the signed-in user's own copy.
  *Decided:* adopted as proposed (plan, section 4.9).
- **The bundled element's API address.** The plan's `api.ts` "adds the
  base URL" without saying where the URL comes from. *Proposal:* a build
  constant, the production host, used when the element is not served
  from the host.
  *Decided:* adopted as proposed (plan, section 4.8).
- **`owner` and `localId` in files.** The plan is silent, and `owner`
  holds an old Firebase uid. *Proposal:* the client ignores both and
  drops them at the next save, like `cloudId`.
  *Decided:* adopted as proposed (plan, section 4.2).
- **The review sheet says import stays the same.** It changes: an import
  while signed in no longer makes a cloud copy. *Proposal:* add a row to
  `docs/profile-cloud-changes-for-review.md`.
  *Decided:* the row is added.
