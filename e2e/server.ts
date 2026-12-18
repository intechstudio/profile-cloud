// Playwright's webServer: Profile Cloud as it runs in production, against
// a database of its own. Playwright starts this before global setup, so it
// makes the database itself, then builds and runs the server.
//
// The element is built into e2e/.work and served from there, not from
// public/wc, which belongs to whoever runs `npm run dev`. Its name is
// profile-cloud-prod, the name the editor gives any address it does not know,
// and it reports "development", so the editor signs in at the local Keycloak.
//
// E2E_SKIP_BUILD=1 reuses the last build. Any other value, 0 included,
// builds.
//
// One run at a time: a second run would drop this run's database, build into
// the same folders and delete this run's users. The lock names this process,
// and global teardown removes it. A run that was killed leaves a lock whose
// process is gone, and the next run takes it over. A run that is refused
// here never reaches its global teardown, so it leaves the running one alone.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  DATABASE,
  DATABASE_URL,
  ISSUER,
  LOCK_FILE,
  POSTGRES_URL,
  REPO_DIR,
  SERVER_PORT,
  SERVER_URL,
  WORK_DIR,
} from "./env.ts";

const SERVER_DIR = path.join(WORK_DIR, "server");

takeLock();

const client = new pg.Client(`${POSTGRES_URL}/profile_cloud`);
await client.connect();
await client.query(`drop database if exists ${DATABASE} with (force)`);
await client.query(`create database ${DATABASE}`);
await client.end();

if (process.env.E2E_SKIP_BUILD !== "1") {
  const env = { ...process.env, PUBLIC_APP_ENV: "development" };
  // Output only when a build fails: the element's build also tries to tell a
  // developer's editor on port 9000, and says so when none listens.
  const run = (command: string, args: string[], extra = {}) => {
    try {
      execFileSync(command, args, {
        cwd: REPO_DIR,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      const { stdout, stderr } = e as { stdout?: Buffer; stderr?: Buffer };
      process.stderr.write(`${stdout ?? ""}${stderr ?? ""}`);
      throw e;
    }
  };
  run("npm", ["run", "build"]);
  run(
    "npx",
    [
      "vite",
      "build",
      "--config",
      "vite.config.webcomponent.ts",
      "--outDir",
      path.join(SERVER_DIR, "public/wc"),
      "--emptyOutDir",
    ],
    { WEB_COMPONENT_NAME: "profile-cloud-prod" },
  );
}

// The server reads public/wc and drizzle/ from its working directory.
fs.mkdirSync(SERVER_DIR, { recursive: true });
const migrations = path.join(SERVER_DIR, "drizzle");
if (!fs.existsSync(migrations)) {
  fs.symlinkSync(path.join(REPO_DIR, "drizzle"), migrations);
}
process.chdir(SERVER_DIR);

Object.assign(process.env, {
  HOST: "127.0.0.1",
  PORT: String(SERVER_PORT),
  ORIGIN: SERVER_URL,
  DATABASE_URL,
  OIDC_ISSUER: ISSUER,
  BODY_SIZE_LIMIT: "10M",
});
await import(pathToFileURL(path.join(REPO_DIR, "build/index.js")).href);

function takeLock() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  try {
    fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: "wx" });
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const pid = Number(fs.readFileSync(LOCK_FILE, "utf8"));
  if (!pid || isRunning(pid)) {
    throw new Error(
      `Another \`npm run e2e\` is running (process ${pid || "unknown"}). ` +
        `Wait for it to finish, or remove ${LOCK_FILE} if none is.`,
    );
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
