// Runs after the webServer is up (e2e/server.ts made the database). Checks
// what the suite does not start itself, and deletes users a stopped run left.

import fs from "node:fs";
import path from "node:path";
import { GRID_EDITOR_DIR, ISSUER } from "./env.ts";
import { deleteRecordedUsers } from "./users.ts";

export default async function globalSetup() {
  const discovery = `${ISSUER}/.well-known/openid-configuration`;
  const keycloak = await fetch(discovery).catch(() => undefined);
  if (!keycloak?.ok) {
    throw new Error(
      `Keycloak does not answer at ${discovery}. Start it in the auth checkout.`,
    );
  }

  for (const built of ["dist/main/index.js", "dist/renderer/index.html"]) {
    if (!fs.existsSync(path.join(GRID_EDITOR_DIR, built))) {
      throw new Error(
        `No ${built} in ${GRID_EDITOR_DIR}. Run \`npm run s:build\` there, or set GRID_EDITOR_DIR.`,
      );
    }
  }

  await deleteRecordedUsers();
}
