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

Profile Cloud has no sign-in UI. The editor posts its ID token into the web
component (`userAuthentication` message), and Profile Cloud signs that token
into its own Firebase project (`profile-cloud`, or `profile-cloud-dev`
outside production) with `signInWithCredential`. All Firestore data is keyed
by the Profile Cloud uid.

The OIDC provider is chosen by the token's `iss` claim
(`src/lib/authProvider.ts`):

| Token                       | `iss`                                | Provider                                                   |
| --------------------------- | ------------------------------------ | ---------------------------------------------------------- |
| Firebase (released editors) | `https://securetoken.google.com/...` | `oidc.is-auth` in production, `oidc.is-auth-dev` otherwise |
| Keycloak (new editors)      | anything else                        | `oidc.keycloak`                                            |
| No readable `iss`           |                                      | same as Firebase                                           |

A re-posted token that already signed in the current user is not signed in
again.

### Firebase console

Authentication > Sign-in method > OpenID Connect, in `profile-cloud`:

| Provider id     | Issuer                                           | Client id     |
| --------------- | ------------------------------------------------ | ------------- |
| `oidc.is-auth`  | unchanged                                        | unchanged     |
| `oidc.keycloak` | `https://auth.intech.studio/realms/intechstudio` | `grid-editor` |

For every other `oidc.keycloak` setting, including the grant type, copy the
existing `oidc.is-auth` provider.

### Deploys

- Push to `main`: deploys the live channel of `profile-cloud-dev.web.app`,
  built with `PUBLIC_APP_ENV=production` (so it signs in to the `profile-cloud`
  Firebase project), and publishes the npm package.
- Tag: deploys `profile-cloud.web.app`. This is when every released editor
  gets the new code.

### Linking existing users to Keycloak

Without a link, a Keycloak sign-in would create a new, empty account.
`scripts/link-keycloak-users.ts` links every existing account to its Keycloak
id under `oidc.keycloak`, using a map of old `is-api-auth` uid to Keycloak id
(`{ "<firebase uid>": "<keycloak id>" }`). Keep the map out of this repo.
Run it on `profile-cloud` before the Keycloak editor release.

Needs Node 24 or later and `gcloud` signed in as a user who can manage Firebase
Auth users in the project. It reads every account, prints counts and local ids
only, and writes nothing unless `--commit` is passed. The first line names the
project. Printed id lists stop after 20 lines; `--report` writes the full lists.

`--map` takes the path to the map; the commands below use `~/uid-map.json`.
Dry run:

```sh
gcloud auth login
node scripts/link-keycloak-users.ts --project profile-cloud --legacy-provider oidc.is-auth --map ~/uid-map.json
```

Check the counts. "Legacy uid not in map" for most accounts means the map does
not belong to this project: stop.

Trial: link one account first. `--only` takes an old `is-api-auth` uid; the
counts still cover every account, but `--commit` links only that one. It exits
1 and says why if that account is not in "To link".

```sh
read "TRIAL_UID?Legacy uid to link first: "
node scripts/link-keycloak-users.ts --project profile-cloud --legacy-provider oidc.is-auth --map ~/uid-map.json --only "$TRIAL_UID" --commit --report ~/link-report-trial.json
```

Sign in with that user's Keycloak account and check their profiles are there.
Then link the rest:

```sh
node scripts/link-keycloak-users.ts --project profile-cloud --legacy-provider oidc.is-auth --map ~/uid-map.json --commit --report ~/link-report-profile-cloud.json
```

Running it again is safe: linked accounts report as "Already linked". Exit
code 1 means a conflict or a failed link (listed by local id), 2 means bad
arguments.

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

### Tests

```sh
npm test
```
