// Scenario 3: another account cannot change local files. A's files stay as
// they are, byte for byte, whatever B does while signed in on the same
// computer, and B never sees A's private configs.

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { configId } from "../src/lib/configId.ts";
import { presetFile } from "./configs.ts";
import { expect, test } from "./fixtures.ts";
import {
  configsDir,
  fileTime,
  readConfigs,
  snapshotFolder,
  writeConfigFile,
} from "./folder.ts";
import { Modules } from "./pages/modules.ts";
import { waitsFor } from "./rules.ts";

test("another account signed in on the same computer cannot change A's files", async ({
  editor,
  makeUser,
  browser,
  db,
}) => {
  const { panel } = editor;
  const { folder } = editor.options;
  const modules = await Modules.of(editor.window);
  const [a, b] = await Promise.all([makeUser(), makeUser()]);
  const tag = randomUUID().slice(0, 6);
  const aName = `a-${tag}`;
  // Users from before the cutover, with their usernames.
  await db.insertUser(a.id, aName);
  const bName = `b-${tag}`;
  await db.insertUser(b.id, bName);

  const fileId = async (name: string) =>
    (await readConfigs(folder)).find((f) => f.json?.name === name)?.id;
  const ids = { public: "", private: "", cloudOnly: "", oldFormat: "" };

  await test.step("A signs in and makes a public, a private and a cloud-only config", async () => {
    await panel.open();
    await panel.showCommunityConfigs();
    await editor.signIn(a, browser);
    await modules.addFirst("EN16");
    for (const [key, name] of [
      ["public", "A public"],
      ["private", "A private"],
      ["cloudOnly", "A cloud only"],
    ] as const) {
      await modules.setComment(name);
      await panel.saveFromEditor(/EN16 Module/, name);
      await expect.poll(() => fileId(name)).toBeDefined();
      ids[key] = (await fileId(name))!;
      await expect
        .poll(async () => (await db.config(ids[key]))?.ownerId)
        .toBe(a.id);
    }

    await panel.select(ids.public);
    await panel.publicToggle.click();
    await expect
      .poll(async () => (await db.config(ids.public))?.public)
      .toBe(true);

    await fs.rm(path.join(configsDir(folder), "A cloud only.json"));
    await expect
      .poll(() => panel.where(ids.cloudOnly))
      .toEqual({ computer: false, cloud: true });
  });

  await test.step("A's folder also holds a file in the old format with a migrated row", async () => {
    const firestoreId = `LegacyA${tag}`;
    ids.oldFormat = configId(firestoreId);
    const modifiedAt = new Date(Date.now() - 24 * 3600 * 1000);
    const file = presetFile({
      name: "A old format",
      cloudId: firestoreId,
      owner: "firebaseUidOfA",
      localId: randomUUID(),
    });
    await db.insertMigratedConfig({
      id: ids.oldFormat,
      ownerId: a.id,
      name: "A old format",
      target: "encoder",
      kind: "preset",
      payload: file.configs,
      modifiedAt,
    });
    // Older than its row, so nothing is due for upload.
    await writeConfigFile(
      folder,
      "A old format.json",
      file,
      modifiedAt.getTime() - 3600 * 1000,
    );
    await panel.refreshButton.click();
    await expect
      .poll(() => panel.where(ids.oldFormat))
      .toEqual({ computer: true, cloud: true });
  });

  const aPublicEdited = "A public, edited signed out";

  await test.step("A signs out and edits the public config by hand, so its file is newer than its copy", async () => {
    await editor.signOut();
    const file = (await readConfigs(folder)).find((f) => f.id === ids.public)!;
    await writeConfigFile(folder, file.path, {
      ...file.json,
      name: aPublicEdited,
    });
    await panel.expandAll();
    await expect(panel.item(ids.public)).toContainText(aPublicEdited);
    // Due for upload, and B's list holds its copy, as it holds every public
    // one: a backup that ignored the owner would send it as B.
    const edited = (await readConfigs(folder)).find(
      (f) => f.id === ids.public,
    )!;
    expect(fileTime(edited)).toBeGreaterThan(
      (await db.config(ids.public))!.modifiedAt.getTime(),
    );
  });

  // What must not change from here on.
  const aFiles = await snapshotFolder(configsDir(folder));
  const aFileIds = new Set(
    (await readConfigs(folder)).flatMap((f) => [
      f.id!,
      configId(String(f.json?.cloudId || f.id)),
    ]),
  );
  let aRows = await db.configsOf(a.id);
  const bCloud = presetFile({ name: "B cloud" });

  // PUTs of A's ids since a request index. Backup uploads only the user's own
  // copies; the server would refuse B's PUT of A's id, so the request is the
  // only trace.
  const putsOfA = (from: number) =>
    editor.apiRequests
      .slice(from)
      .filter(
        (r) =>
          r.method === "PUT" &&
          aFileIds.has(r.path.replace(/^\/v1\/configs\//, "")),
      );
  // The request index when B last signed in.
  let fromB = 0;

  const bSeesNoPrivateConfigOfA = async () => {
    expect(await panel.listed(ids.cloudOnly)).toBe(false);
    for (const id of [ids.private, ids.public, ids.oldFormat]) {
      // The file is on this computer, but its cloud copy is A's, not B's.
      expect(await panel.where(id)).toEqual({ computer: true, cloud: false });
    }
  };

  await test.step("B signs in", async () => {
    await db.insertMigratedConfig({
      id: bCloud.id,
      ownerId: b.id,
      name: "B cloud",
      target: "encoder",
      kind: "preset",
      payload: bCloud.configs,
      modifiedAt: new Date(Date.now() - 3600 * 1000),
    });
    fromB = editor.apiRequests.length;
    await editor.signIn(b, browser);
    await expect(panel.signedInAs).toContainText(bName);
    await expect.poll(() => panel.listed(bCloud.id)).toBe(true);
    await bSeesNoPrivateConfigOfA();
  });

  await test.step("B presses Refresh, and none of B's backup checks uploads A's files", async () => {
    await panel.refresh();
    await panel.refreshAndSettle();
    await bSeesNoPrivateConfigOfA();
    expect(putsOfA(fromB)).toEqual([]);
  });

  await test.step("B presses Upload on A's private file", async () => {
    await panel.select(ids.private);
    await panel.action("upload").click();
  });

  await test.step("Upload wrote a copy with a new id, uploaded as B's", async (step) => {
    waitsFor(step, "uploadCopyForOthersId");
    await expect
      .poll(async () => (await readConfigs(folder)).length)
      .toBe(Object.keys(aFiles).length + 1);
    const copy = (await readConfigs(folder)).find((f) => !(f.path in aFiles))!;
    expect(aFileIds.has(copy.id!)).toBe(false);
    await expect
      .poll(async () => (await db.config(copy.id!))?.ownerId)
      .toBe(b.id);
  });

  await test.step("B gets the cloud version of one of B's configs", async () => {
    await panel.select(bCloud.id);
    await panel.action("download").click();
    await expect.poll(() => fileId("B cloud")).toBe(bCloud.id);
  });

  await test.step("while B was signed in, A's rows stayed as they were", async () => {
    expect(await db.configsOf(a.id)).toEqual(aRows);
  });

  await test.step("A signs in over B's session, then B over A's with A's private cloud-only config open", async () => {
    await editor.signIn(a, browser, { overSession: true });
    await expect(panel.signedInAs).toContainText(aName);
    // A's own backup sends the edit A made signed out; from B's sign-in on,
    // A's rows stay as they are now.
    await expect
      .poll(async () => (await db.config(ids.public))?.name)
      .toBe(aPublicEdited);
    aRows = await db.configsOf(a.id);
    await expect.poll(() => panel.listed(ids.cloudOnly)).toBe(true);
    await panel.select(ids.cloudOnly);
    await expect(panel.detailName).toHaveValue("A cloud only");
    await expect(modules.loadProfileButton(0)).toBeVisible();
    fromB = editor.apiRequests.length;
    await editor.signIn(b, browser, { overSession: true });
    await expect(panel.signedInAs).toContainText(bName);
  });

  await test.step("B's panel no longer shows A's config: not in the list, the card, the overlay or the username", async (step) => {
    waitsFor(step, "clearOnUserChange");
    // The card and the overlay first: opening the list's folders selects them.
    await expect.poll(() => panel.selectedName()).not.toBe("A cloud only");
    await expect(modules.loadProfileButton(0)).toHaveCount(0);
    await expect(panel.element).not.toContainText(aName);
    if (await panel.usernameField.count()) {
      await expect(panel.usernameField).not.toHaveValue(aName);
    }
    expect(await panel.listed(ids.cloudOnly)).toBe(false);
    await bSeesNoPrivateConfigOfA();
  });

  // After the check above: a Refresh would reload the list it looks at.
  await test.step("signed in over A's session, B's backup checks upload none of A's files either", async () => {
    await panel.refreshAndSettle();
    expect(putsOfA(fromB)).toEqual([]);
  });

  await test.step("A's files are byte for byte the same, with the same times", async () => {
    const now = await snapshotFolder(configsDir(folder));
    for (const [file, before] of Object.entries(aFiles)) {
      expect(now[file], file).toEqual(before);
    }
  });

  await test.step("no row of B's carries an id of A's files, and A's rows are unchanged", async () => {
    const bIds = (await db.configsOf(b.id)).map((row) => row.id);
    expect(bIds.filter((id) => aFileIds.has(id))).toEqual([]);
    expect(await db.configsOf(a.id)).toEqual(aRows);
  });

  await test.step("back as A, an edit to A's file goes up to A's row", async () => {
    await editor.signIn(a, browser, { overSession: true });
    await expect
      .poll(() => panel.where(ids.private))
      .toEqual({ computer: true, cloud: true });
    await panel.select(ids.private);
    await panel.rename("A private, edited");
    await expect
      .poll(async () => {
        const row = await db.config(ids.private);
        return [row?.ownerId, row?.name];
      })
      .toEqual([a.id, "A private, edited"]);
    const [file] = (await readConfigs(folder)).filter(
      (f) => f.id === ids.private,
    );
    expect(file.path).toBe("A private, edited.json");
    expect(fileTime(file)).toBeGreaterThan(aFiles["A private.json"].modifiedMs);
  });
});
