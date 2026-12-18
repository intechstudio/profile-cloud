# Profile Cloud

Shares and backs up Grid Editor configs. One SvelteKit app on Node: the page
at `/`, the web component the editor loads from `/wc/components.js`, and the
API, with its data in Postgres.

## Local development

Needs Node 24 or later, Docker, and a checkout of
[intechstudio/auth](https://github.com/intechstudio/auth) for Keycloak.

1. In the auth checkout: `docker compose up -d`. Keycloak listens on
   `http://localhost:3001`.
2. Here: `cp .env.example .env`. The values work as they are.
3. `npm run dev` starts Postgres from `docker-compose.yml` on
   `localhost:5435`, then the app on `http://localhost:5200`. The server
   applies pending migrations when it starts.

Local development uses only ports 5200 and 5435. If 5200 is taken, vite
stops instead of moving to another port.

A test user and a token for it, from the auth checkout:

```sh
node e2e/test-user.ts create                    # prints {"id","email","password"}
node e2e/test-user.ts token <email> <password>  # prints an ID token
```

Send the token as `Authorization: Bearer <token>`. The first signed-in
request creates the user's row; a token that fails a check gets `401`.
The local Keycloak's ID tokens last 5 minutes (Keycloak's default, checked
on 2026-12-13), so fetch a new one when requests start getting `401`.

```sh
curl -H "Authorization: Bearer $TOKEN" http://localhost:5200/healthz
```

### Database

- `npm run db:migrate` applies pending migrations to `DATABASE_URL` with
  `drizzle-kit migrate`, as the server does when it starts.
- `npm run db:reset` asks for "yes", then removes this project's containers
  and its database volume (`docker compose down -v`). `npm run dev` starts
  an empty database, and the server creates the tables.
- After a change to `src/lib/server/schema.ts`, `npx drizzle-kit generate`
  writes the next migration to `drizzle/`. Check the SQL before committing:
  drizzle-kit leaves out extensions and storage settings, which
  `drizzle/0000_init.sql` adds by hand.

### The production image

```sh
docker compose --profile app up --build
```

Builds the image from the `Dockerfile` and runs it on port 5200 against the
same Postgres, so stop `npm run dev` first.

## Hosting

`docker-compose.hosted.yml` is what the host deploys: the app only, with
`DATABASE_URL`, `OIDC_ISSUER` and `ORIGIN` from its environment, and a health
check on `/healthz`. The database is a separate resource. Its user must own
the database, so that the first migration can create the `pg_trgm`
extension.

## Authentication

Profile Cloud has no sign-in UI. The editor posts its Keycloak ID token into
the web component (`userAuthentication` message). The client keeps it and
sends it as `Authorization: Bearer <token>` with every API call
(`src/lib/api.ts`); the server checks it against the realm's keys.

A call that gets `401` waits for the editor's next token and is retried once,
only if that token is for the same user. With no new token within 30
seconds, the panel shows the signed-out state. A token for another user, or
a sign-out, clears the list, the loaded configs and any call still running.

### Deploys

- Push to `main`: deploys the live channel of `profile-cloud-dev.web.app`,
  built with `PUBLIC_APP_ENV=production` (so it signs in to the `profile-cloud`
  Firebase project), and publishes the npm package.
- Tag: deploys `profile-cloud.web.app`. This is when every released editor
  gets the new code.

### Migration from Firebase

`scripts/migrate-from-firebase.ts` copies accounts, usernames, configs and
the images in their descriptions from Firebase into Postgres. It reads
Firebase with the operator's `gcloud` login and never writes to it. Every run
against production needs the owner's approval.

Needs Node 24 or later and `gcloud` signed in as a user who can read Firebase
Auth, Firestore and Storage in the project. `--uid-map` is the uid map of the
auth checkout. Without `--commit` it is a dry run: it reads everything,
reworks every image, prints counts and ids, and writes nothing. Printed lists
stop after 20 lines; `--report` writes the full lists.

```sh
gcloud auth login
node scripts/migrate-from-firebase.ts --project profile-cloud --uid-map ~/uid-map.json --report ~/migration-dry-run.json
```

`--commit` writes into the database of `--database`, which it names on the
`Mode:` line, in one transaction, then checks the result and prints
`Verify: passed` or the checks that failed. It refuses a database that is
not empty; `--reset` empties it in the same transaction. `--fetch-images` also requests every
rewritten image URL, for a run against a database a server is serving.

```sh
node scripts/migrate-from-firebase.ts --project profile-cloud --uid-map ~/uid-map.json --database "$DATABASE_URL" --commit --report ~/migration.json
```

Exit code 1 means a problem that stops a committed run (listed at the end of
the counts) or a failed check, 2 means bad arguments or a database that is
not empty.

Locally, `--from` reads the same data from JSON files instead of Firebase:

```sh
node scripts/migrate-from-firebase.ts --from tests/fixtures/firebase --uid-map tests/fixtures/firebase/uid-map.json
```

#### A snapshot of Firebase

Agents never call Firebase. The owner reads it once, by hand, with their own
`gcloud` login, and saves what it holds with `--save`: the accounts, the
users, usernames and configs collections, and every object under
`config_images/`, in the format `--from` reads, plus `snapshot.json` with the
project, the bucket, the time of the read and the counts. It writes nothing
else and needs no uid map. It refuses a folder that is not empty, even one
holding only a `.DS_Store`, so let the command create the folder. Each
downloaded object must have the size Storage lists for it, and a zero-byte
`config_images/` folder placeholder is skipped, with a line saying so.

While the save runs, the folder holds a file named `incomplete`; it is removed
last. If the save stops (an error, an expired login, Ctrl-C), the file stays,
the command says so, and `--from` refuses the folder: delete it and save
again. `--from` also refuses a folder without `snapshot.json`, or whose
contents do not match the counts in it.

```sh
gcloud auth login
node scripts/migrate-from-firebase.ts --project profile-cloud --bucket profile-cloud.appspot.com --save ~/Documents/Code/auth/exports/profile-cloud-snapshot
```

The snapshot holds personal data: Firebase uids with their sign-in
identities, every user document, usernames and configs. Keep it next to the
uid map, in the auth checkout's git-ignored `exports/` folder, never in a
tracked folder of any repository, and delete it after the cutover. Every dry run and rehearsal then reads it
instead of Firebase:

```sh
node scripts/migrate-from-firebase.ts --from ~/Documents/Code/auth/exports/profile-cloud-snapshot --uid-map ~/Documents/Code/auth/exports/uid-map.json --report ~/Documents/Code/auth/exports/migration-dry-run.json
```

### Tests

```sh
npm test
```
