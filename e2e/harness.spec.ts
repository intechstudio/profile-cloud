// The harness itself: a desktop editor of its own, the panel from the test
// server, a real sign-in at the local Keycloak, and the user in the test
// database.

import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./fixtures.ts";

test("a user opens Profile Cloud in the editor and signs in", async ({
  editor,
  makeUser,
  browser,
  db,
}) => {
  const user = await makeUser();
  const { userDataDir } = editor.options;

  await test.step("the editor keeps its data in the test's own folder", async () => {
    expect(fs.realpathSync(await editor.userDataPath())).toBe(
      fs.realpathSync(userDataDir),
    );
    // The package manager's folder, which would be the owner's Documents.
    const documents = await editor.app.evaluate(({ app }) =>
      app.getPath("documents"),
    );
    expect(fs.realpathSync(documents)).toBe(
      fs.realpathSync(path.join(userDataDir, "documents")),
    );
  });

  await test.step("the panel loads from the test server", async () => {
    await editor.panel.open();
    await expect(editor.panel.signInButton).toBeVisible();
    await expect(editor.panel.loadError).toBeHidden();
    expect(editor.apiRequests).toContainEqual({
      method: "GET",
      path: "/wc/components.js",
    });
  });

  await test.step("the user signs in at the local Keycloak, and the test server knows them", async () => {
    await editor.signIn(user, browser);
    expect(fs.existsSync(path.join(userDataDir, "auth.bin"))).toBe(true);
    // The panel's own signed-in calls make the user known.
    await expect.poll(() => db.user(user.id)).toMatchObject({ id: user.id });
  });
});
