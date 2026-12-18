// The harness itself: a desktop editor of its own, the panel from the test
// server, a real sign-in at the local Keycloak, and the user in the test
// database.

import fs from "node:fs";
import path from "node:path";
import { SERVER_URL } from "./env.ts";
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

  await test.step("the user signs in at the local Keycloak", async () => {
    await editor.signIn(user, browser);
    expect(fs.existsSync(path.join(userDataDir, "auth.bin"))).toBe(true);
  });

  await test.step("the test server knows the user", async () => {
    // Today's element signs in to Firebase and never calls the API, so the
    // test makes the first signed-in call with the editor's own token. With
    // the client on the API the panel makes it.
    const state = await editor.authState();
    if (state?.event !== "login") throw new Error("not signed in");
    const me = await fetch(`${SERVER_URL}/v1/me`, {
      headers: { authorization: `Bearer ${state.idToken}` },
    });
    expect(me.status).toBe(200);
    expect(await db.user(user.id)).toMatchObject({ id: user.id });
  });
});
