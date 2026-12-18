// What every scenario gets: users made on demand, an editor with its own
// user data and folder, and the test database. Each test has its own of all
// three, so no test cleans up after another.

import { test as base } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "./database.ts";
import { Editor, type EditorOptions } from "./editor.ts";
import { createUser, type TestUser } from "./users.ts";

interface Fixtures {
  // A new Keycloak user each call, deleted at global teardown.
  makeUser: () => Promise<TestUser>;
  // A fresh user data folder and profile folder; for a second editor, or to
  // start the same one again.
  makeEditorOptions: () => EditorOptions;
  // Launches an editor; every one launched is closed after the test.
  launchEditor: (options?: EditorOptions) => Promise<Editor>;
  // An editor with fresh options, already open.
  editor: Editor;
  db: Database;
}

export const test = base.extend<Fixtures>({
  makeUser: async ({}, use) => {
    await use(createUser);
  },

  makeEditorOptions: async ({}, use, testInfo) => {
    const made: string[] = [];
    await use(() => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "profile-cloud-e2e-"));
      made.push(root);
      const options = {
        userDataDir: path.join(root, "user-data"),
        folder: path.join(root, "folder"),
      };
      fs.mkdirSync(options.userDataDir);
      fs.mkdirSync(options.folder);
      return options;
    });
    // Kept when a test fails, to look at.
    if (testInfo.status === testInfo.expectedStatus) {
      for (const root of made)
        fs.rmSync(root, { recursive: true, force: true });
    } else {
      await testInfo.attach("folders", { body: made.join("\n") });
    }
  },

  launchEditor: async ({ makeEditorOptions }, use, testInfo) => {
    const launched: Editor[] = [];
    await use(async (options = makeEditorOptions()) => {
      const editor = await Editor.launch(options);
      launched.push(editor);
      return editor;
    });
    for (const [i, editor] of launched.entries()) {
      if (testInfo.status !== testInfo.expectedStatus) {
        const screenshot = testInfo.outputPath(`editor-${i + 1}.png`);
        await editor.window
          .screenshot({ path: screenshot, timeout: 5000 })
          .then(() =>
            testInfo.attach(path.basename(screenshot), { path: screenshot }),
          )
          .catch(() => {});
      }
      await editor.close();
      const log = testInfo.outputPath(`editor-${i + 1}.log`);
      fs.writeFileSync(
        log,
        editor.log.join("") +
          `\nRefused, outside this computer:\n${editor.blocked.join("\n")}\n`,
      );
      await testInfo.attach(path.basename(log), { path: log });
    }
  },

  editor: async ({ launchEditor }, use) => {
    await use(await launchEditor());
  },

  db: async ({}, use) => {
    const db = new Database();
    await use(db);
    await db.close();
  },
});

export { expect } from "@playwright/test";
