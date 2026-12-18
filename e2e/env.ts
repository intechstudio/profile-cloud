// Where the suite finds and puts everything. Read by the Playwright config,
// global setup and teardown, the fixtures, and e2e/server.ts, which runs in
// a process of its own.

import os from "node:os";
import path from "node:path";

export const REPO_DIR = path.resolve(import.meta.dirname, "..");

// Git-ignored: the built element, the users to delete, test results.
export const WORK_DIR = path.join(REPO_DIR, "e2e", ".work");
export const USERS_FILE = path.join(WORK_DIR, "users.txt");
// Held by the running suite's server, so only one run at a time.
export const LOCK_FILE = path.join(WORK_DIR, "lock");

// Not 5200, which `npm run dev` uses.
export const SERVER_PORT = 5210;
export const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;

export const POSTGRES_URL =
  "postgres://profile_cloud:profile_cloud@localhost:5435";
export const DATABASE = "profile_cloud_e2e";
export const DATABASE_URL = `${POSTGRES_URL}/${DATABASE}`;

// The auth checkout's Keycloak, already running. The editor's development
// sign-in uses it (configuration.json in grid-editor).
export const AUTH_DIR =
  process.env.AUTH_DIR ?? path.join(os.homedir(), "Documents/Code/auth");
export const ISSUER = "http://localhost:3001/realms/intechstudio";

// Built once with `npm run s:build` in that checkout. The default is the
// worktree of grid-editor's feat/profile-cloud-api, which has what the
// scenarios need from the editor; ~/Documents/Code/grid-editor once that
// branch is merged.
export const GRID_EDITOR_DIR =
  process.env.GRID_EDITOR_DIR ??
  path.join(os.homedir(), "Documents/Code/grid-editor-profile-cloud");
