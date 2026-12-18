// Scenario 2: backup while signed in. A file with a cloud copy of the user's
// own goes up when it is newer than the copy, however it changed; nothing
// goes up while signed out; other files stay local until Upload.

import fs from "node:fs/promises";
import path from "node:path";
import { presetFile } from "./configs.ts";
import type { ConfigRow } from "./database.ts";
import { expect, test } from "./fixtures.ts";
import {
  configsDir,
  fileTime,
  readConfigs,
  writeConfigFile,
} from "./folder.ts";
import { Modules } from "./pages/modules.ts";
import { waitsFor } from "./rules.ts";

test("a signed-in user's configs are backed up to the cloud", async ({
  editor,
  makeUser,
  browser,
  db,
}) => {
  const { panel } = editor;
  const { folder } = editor.options;
  const modules = await Modules.of(editor.window);
  const a = await makeUser();
  // With a username chosen, the panel offers Logout.
  await db.insertUser(a.id, `a-${a.id.slice(0, 6)}`);
  const ids = { edited: "", panelDelete: "", diskDelete: "" };

  const file = async (id: string) =>
    (await readConfigs(folder)).find((f) => f.id === id);
  // A hand edit: the file is written again with another name inside.
  const editByHand = async (id: string, name: string) => {
    const before = (await file(id))!;
    await writeConfigFile(folder, before.path, { ...before.json, name });
    return fileTime((await file(id))!);
  };
  const puts = (from: number) =>
    editor.apiRequests
      .slice(from)
      .filter((r) => r.method === "PUT" && r.path.startsWith("/v1/configs/"));

  await test.step("A signs in and saves three configs from a virtual module", async () => {
    await panel.open();
    await editor.signIn(a, browser);
    await modules.addFirst("EN16");
    for (const [key, name] of [
      ["edited", "Edited by hand"],
      ["panelDelete", "Deleted in the panel"],
      ["diskDelete", "Deleted on disk"],
    ] as const) {
      await modules.setComment(name);
      await panel.saveFromEditor(/EN16 Module/, name);
      await expect
        .poll(async () =>
          (await readConfigs(folder)).find((f) => f.json?.name === name),
        )
        .toBeDefined();
      ids[key] = (await readConfigs(folder)).find(
        (f) => f.json?.name === name,
      )!.id!;
    }
  });

  await test.step("each new config has a row with the file's id and owner A", async () => {
    for (const id of Object.values(ids)) {
      await expect.poll(async () => (await db.config(id))?.ownerId).toBe(a.id);
      await expect
        .poll(() => panel.where(id))
        .toEqual({ computer: true, cloud: true });
    }
  });

  await test.step("the row keeps the file's modified time", async (step) => {
    waitsFor(step, "backupByFileTime");
    for (const id of Object.values(ids)) {
      const time = fileTime((await file(id))!);
      await expect
        .poll(async () => (await db.config(id))?.modifiedAt.getTime())
        .toBe(time);
    }
  });

  await test.step("a hand edit goes up", async (step) => {
    waitsFor(step, "backupByFileTime");
    const time = await editByHand(ids.edited, "Edited once");
    await expect
      .poll(async () => {
        const row = await db.config(ids.edited);
        return [row?.name, row?.modifiedAt.getTime()];
      })
      .toEqual(["Edited once", time]);
  });

  await test.step("signed out, an edit stays on the computer", async () => {
    await editor.signOut();
    const from = editor.apiRequests.length;
    const row = await db.config(ids.edited);
    await editByHand(ids.edited, "Edited signed out");
    await panel.expandAll();
    await expect(panel.item(ids.edited)).toContainText("Edited signed out");
    expect(await panel.where(ids.edited)).toEqual({
      computer: true,
      cloud: false,
    });
    expect(puts(from)).toEqual([]);
    expect(await db.config(ids.edited)).toEqual(row);
  });

  await test.step("A signs in again", async () => {
    await editor.signIn(a, browser);
    await expect
      .poll(() => panel.where(ids.edited))
      .toEqual({ computer: true, cloud: true });
  });

  await test.step("the edit made while signed out goes up at sign-in", async (step) => {
    waitsFor(step, "backupByFileTime");
    const time = fileTime((await file(ids.edited))!);
    await expect
      .poll(async () => {
        const row = await db.config(ids.edited);
        return [row?.name, row?.modifiedAt.getTime()];
      })
      .toEqual(["Edited signed out", time]);
  });

  const dropped = presetFile({ name: "Dropped in" });

  await test.step("a file dropped into the folder stays local", async () => {
    const from = editor.apiRequests.length;
    await writeConfigFile(folder, "Dropped in.json", dropped);
    await expect
      .poll(() => panel.where(dropped.id))
      .toEqual({ computer: true, cloud: false });
    await panel.refresh();
    expect(puts(from)).toEqual([]);
    expect(await db.config(dropped.id)).toBeUndefined();
  });

  await test.step("Upload gives it a cloud copy with its id, and the file stays", async () => {
    const before = (await file(dropped.id))!;
    await panel.select(dropped.id);
    await panel.action("upload").click();
    await expect
      .poll(async () => (await db.config(dropped.id))?.ownerId)
      .toBe(a.id);
    await expect
      .poll(() => panel.where(dropped.id))
      .toEqual({ computer: true, cloud: true });
    const after = (await file(dropped.id))!;
    expect([after.sha256, after.modifiedMs]).toEqual([
      before.sha256,
      before.modifiedMs,
    ]);
  });

  await test.step("a delete in the panel removes the file and soft deletes the row", async () => {
    await panel.select(ids.panelDelete);
    await panel.confirm("delete");
    await expect.poll(() => file(ids.panelDelete)).toBeUndefined();
    await expect
      .poll(async () => (await db.config(ids.panelDelete))?.deletedAt)
      .toBeInstanceOf(Date);
    await expect.poll(() => panel.listed(ids.panelDelete)).toBe(false);
  });

  await test.step("a delete in the file system keeps the row: the config is in the cloud only", async () => {
    const { path: name } = (await file(ids.diskDelete))!;
    await fs.rm(path.join(configsDir(folder), name));
    await expect
      .poll(() => panel.where(ids.diskDelete))
      .toEqual({ computer: false, cloud: true });
    expect((await db.config(ids.diskDelete))?.deletedAt).toBeNull();
  });

  // The copy as it was before Download, and the requests from then on: a
  // backup started by the new file could make the copy's time match the file's.
  let copy: ConfigRow;
  let fromDownload = 0;

  await test.step("getting the cloud version writes a file with the same id", async () => {
    await panel.select(ids.diskDelete);
    copy = (await db.config(ids.diskDelete))!;
    fromDownload = editor.apiRequests.length;
    await panel.action("download").click();
    await expect.poll(() => file(ids.diskDelete)).toBeDefined();
    await expect
      .poll(() => panel.where(ids.diskDelete))
      .toEqual({ computer: true, cloud: true });
  });

  await test.step("the fetched file has the copy's time, and the next Refresh sends no PUT", async (step) => {
    waitsFor(step, "cloudVersionTime");
    expect(fileTime((await file(ids.diskDelete))!)).toBe(
      copy.modifiedAt.getTime(),
    );
    await panel.refresh();
    // Time for a backup check to send what it would.
    await editor.window.waitForTimeout(2000);
    expect(puts(fromDownload)).toEqual([]);
    expect(await db.config(ids.diskDelete)).toEqual(copy);
  });
});
