// The desktop editor from the grid-editor checkout, launched the way a user
// starts it, apart from what a test needs: its own user data folder, a
// settings file written before launch, and e2e/editor-hook.cjs, which keeps
// it from opening a browser or reaching anything outside this computer.
// Sign-in still goes through Keycloak for real.

import {
  _electron,
  expect,
  type Browser,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { GRID_EDITOR_DIR, ISSUER, SERVER_URL } from "./env.ts";
import { ProfileCloudPanel } from "./pages/profile-cloud-panel.ts";
import type { TestUser } from "./users.ts";

const HOOK = path.join(import.meta.dirname, "editor-hook.cjs");

export interface EditorOptions {
  // Settings, the session file and the single-instance lock all live here.
  userDataDir: string;
  // The editor's profile folder.
  folder: string;
}

export interface ApiRequest {
  method: string;
  path: string;
}

export type AuthState =
  | { event: "login"; providerId: string; idToken: string }
  | { event: "logout" }
  | null;

export class Editor {
  readonly panel: ProfileCloudPanel;

  private constructor(
    readonly app: ElectronApplication,
    readonly window: Page,
    readonly options: EditorOptions,
    // Every request the window made to the test server, in order.
    readonly apiRequests: ApiRequest[],
    // The main process's output and the window's console.
    readonly log: string[],
  ) {
    this.panel = new ProfileCloudPanel(window);
  }

  // Addresses outside this computer the editor tried to reach; refused.
  get blocked(): string[] {
    return [...this.log.join("").matchAll(/^\[e2e\] refused (.+)$/gm)].map(
      (match) => match[1],
    );
  }

  static async launch(options: EditorOptions) {
    const settings = path.join(options.userDataDir, "config.json");
    if (!fs.existsSync(settings)) writeSettings(settings, options.folder);

    const app = await _electron.launch({
      executablePath: createRequire(path.join(GRID_EDITOR_DIR, "package.json"))(
        "electron",
      ),
      args: [
        "-r",
        HOOK,
        GRID_EDITOR_DIR,
        `--user-data-dir=${options.userDataDir}`,
        // window.__gridTest, in editors that have it; others ignore the flag.
        "--grid-test-hooks",
      ],
      env: { ...process.env, E2E_GRID_EDITOR_DIR: GRID_EDITOR_DIR },
    });
    const log: string[] = [];
    const apiRequests: ApiRequest[] = [];
    app.process().stdout?.on("data", (data) => log.push(String(data)));
    app.process().stderr?.on("data", (data) => log.push(String(data)));

    try {
      const window = await app.firstWindow();
      window.on("console", (message) =>
        log.push(`[window ${message.type()}] ${message.text()}\n`),
      );
      window.on("request", (request) => {
        if (request.url().startsWith(SERVER_URL)) {
          apiRequests.push({
            method: request.method(),
            path: new URL(request.url()).pathname,
          });
        }
      });
      await window.waitForLoadState("domcontentloaded");
      return new Editor(app, window, options, apiRequests, log);
    } catch (e) {
      // Not handed to the fixture, which closes only the editors it gets.
      await closeApp(app);
      throw e;
    }
  }

  async openedUrls(): Promise<string[]> {
    return this.app.evaluate(
      () => (globalThis as unknown as { __e2eOpened: string[] }).__e2eOpened,
    );
  }

  async authState(): Promise<AuthState> {
    return this.window.evaluate(() =>
      (
        window as unknown as {
          electron: { auth: { getState(): Promise<AuthState> } };
        }
      ).electron.auth.getState(),
    );
  }

  async userDataPath(): Promise<string> {
    return this.app.evaluate(({ app }) => app.getPath("userData"));
  }

  // The id of the user the editor is signed in as: the ID token's subject.
  async signedInUser(): Promise<string | undefined> {
    const state = await this.authState();
    if (state?.event !== "login") return undefined;
    const payload = state.idToken.split(".")[1];
    return JSON.parse(Buffer.from(payload, "base64url").toString()).sub;
  }

  // Signs in through the panel as a user would: the panel's button, then
  // Keycloak's form in a browser of its own, then back to the editor's
  // loopback listener. With overSession, while someone is signed in: the
  // panel offers no sign-in then, so the test starts the editor's sign-in
  // itself, as its sign-in window does. The editor keeps the current session
  // until the new one arrives, with no sign-out in between.
  async signIn(user: TestUser, browser: Browser, { overSession = false } = {}) {
    const before = (await this.openedUrls()).length;
    if (overSession) {
      await this.window.evaluate(() => {
        void (
          window as unknown as {
            electron: { auth: { login(): Promise<void> } };
          }
        ).electron.auth.login();
      });
    } else {
      await this.panel.signInButton.click();
      await this.panel.signInModalButton.click();
    }
    let authorizeUrl = "";
    await expect
      .poll(async () => {
        authorizeUrl =
          (await this.openedUrls())
            .slice(before)
            .find((url) =>
              url.startsWith(`${ISSUER}/protocol/openid-connect/auth?`),
            ) ?? "";
        return authorizeUrl;
      }, "the editor opens Keycloak's sign-in page")
      .not.toBe("");

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(authorizeUrl);
      await page.locator("#username").fill(user.email);
      await page.locator("#password").fill(user.password);
      await page.locator("#kc-login").click();
      await expect(
        page.getByRole("heading", { name: "Signed in" }),
      ).toBeVisible();
    } finally {
      await context.close();
    }
    await expect
      .poll(() => this.signedInUser(), "the editor is signed in as the user")
      .toBe(user.id);
    // The editor's sign-in window now says "Signed in as"; the user closes it.
    if (!overSession) {
      const window = this.window
        .getByRole("dialog")
        .filter({ hasText: "Signed in as" });
      await window.getByRole("button", { name: "Close" }).click();
      await expect(window).toBeHidden();
    }
  }

  // The panel's Logout button, next to "Logged in as".
  async signOut() {
    await this.panel.signOutButton.click();
    await expect
      .poll(() => this.signedInUser(), "the editor is signed out")
      .toBeUndefined();
  }

  async close() {
    await closeApp(this.app);
  }
}

async function closeApp(app: ElectronApplication) {
  const child = app.process();
  if (child.exitCode !== null) return;
  const exited = new Promise((done) => child.once("exit", done));
  await Promise.race([
    app.close().catch(() => {}),
    new Promise((done) => setTimeout(done, 10_000)),
  ]);
  if (child.exitCode === null) child.kill();
  await exited;
}

function writeSettings(file: string, folder: string) {
  const { version } = JSON.parse(
    fs.readFileSync(path.join(GRID_EDITOR_DIR, "package.json"), "utf8"),
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      profileFolder: folder,
      presetFolder: folder,
      profileCloudUrl: SERVER_URL,
      // No welcome window, no tour, no update check, no tray.
      firstLaunch: false,
      welcomeOnStartup: false,
      lastVersion: version,
      disableAutoUpdate: true,
      analyticsEnabled: false,
      alwaysRunInTheBackground: false,
    }),
  );
}
