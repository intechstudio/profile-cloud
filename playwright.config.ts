// The end-to-end suite: the editor against a real Profile Cloud, Postgres
// and Keycloak. Run with `npm run e2e`; docs/e2e-test-plan.md says what it
// covers and what it needs.

import { defineConfig } from "@playwright/test";
import path from "node:path";
import { SERVER_URL, WORK_DIR } from "./e2e/env.ts";

export default defineConfig({
  testDir: "e2e",
  // Builds, results and the report.
  testIgnore: "**/.work/**",
  outputDir: path.join(WORK_DIR, "results"),
  // One editor window at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  timeout: 2 * 60 * 1000,
  expect: { timeout: 15 * 1000 },
  reporter: [
    ["list"],
    ["html", { outputFolder: path.join(WORK_DIR, "report"), open: "never" }],
  ],
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  webServer: {
    command: "node e2e/server.ts",
    url: `${SERVER_URL}/healthz`,
    // The first start builds the server and the element.
    timeout: 5 * 60 * 1000,
    reuseExistingServer: false,
  },
  use: { trace: "retain-on-failure" },
  projects: [{ name: "desktop" }],
});
