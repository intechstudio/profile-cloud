// Scenario 4: files from before the cutover. Files written by the v1.8.1
// element carry a random id, a Firestore cloudId, a Firebase owner and a
// localId; their cloud copies were migrated under ids computed from the
// cloudId. They line up, go up once, and stay untouched until edited.

import fs from "node:fs/promises";
import path from "node:path";
import { configId } from "../src/lib/configId.ts";
import { expect, test } from "./fixtures.ts";
import {
  configsDir,
  fileTime,
  readConfigs,
  snapshotFolder,
  writeConfigFile,
} from "./folder.ts";
import { waitsFor } from "./rules.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures/before-cutover");

type OldFile = {
  name: string;
  type: string;
  configType: "profile" | "preset" | "snippet";
  configs: unknown;
  cloudId: string;
  modifiedAt: string;
};

test("files from before the cutover line up with their migrated copies", async ({
  makeUser,
  makeEditorOptions,
  launchEditor,
  browser,
  db,
}) => {
  const a = await makeUser();
  const options = makeEditorOptions();
  const { folder } = options;
  const old: Record<string, OldFile> = {};
  for (const name of await fs.readdir(FIXTURES)) {
    old[name] = JSON.parse(
      await fs.readFile(path.join(FIXTURES, name), "utf8"),
    );
  }
  const idOf = (name: string) => configId(old[name].cloudId);
  const matched = ["Old matched one.json", "Old matched two.json"];
  const withoutRow = "Old without a row.json";
  const duplicates = ["Old duplicate.json", "Old duplicate copy.json"];

  await test.step("A's configs were migrated, and the folder holds files from v1.8.1", async () => {
    await db.insertUser(a.id, `a-${a.id.slice(0, 6)}`);
    for (const name of [...matched, duplicates[0]]) {
      const file = old[name];
      await db.insertMigratedConfig({
        id: idOf(name),
        ownerId: a.id,
        name: file.name,
        target: file.type,
        kind: file.configType,
        payload: file.configs,
        // The Firestore timestamp, which the file also carries inside.
        modifiedAt: new Date(file.modifiedAt),
      });
    }
    // A file's modified time is a moment later than the time inside it.
    for (const [name, file] of Object.entries(old)) {
      await writeConfigFile(
        folder,
        name,
        await fs.readFile(path.join(FIXTURES, name), "utf8"),
        new Date(file.modifiedAt).getTime() + 2000,
      );
    }
  });

  const before = await snapshotFolder(configsDir(folder));
  const editor = await launchEditor(options);
  const { panel } = editor;
  const puts = (id: string) =>
    editor.apiRequests.filter(
      (r) => r.method === "PUT" && r.path === `/v1/configs/${id}`,
    );

  await test.step("A starts the editor", async () => {
    await panel.open();
  });

  await test.step("the two files with one id are named in the log", async (step) => {
    waitsFor(step, "duplicateIds");
    // Logged once, when the element first gets the folder.
    const both = new RegExp(duplicates.map((d) => `(?=.*'${d}')`).join(""));
    await expect(editor.window.getByText(both).first()).toBeVisible();
  });

  await test.step("A signs in and presses Refresh twice", async () => {
    await editor.signIn(a, browser);
    await panel.refresh();
    await panel.refresh();
  });

  await test.step("the matched files show both indicators", async () => {
    for (const name of matched) {
      await expect
        .poll(() => panel.where(idOf(name)), name)
        .toEqual({ computer: true, cloud: true });
    }
  });

  await test.step("each matched file is uploaded once and only once, with its time", async (step) => {
    waitsFor(step, "backupByFileTime");
    for (const name of matched) {
      await expect
        .poll(async () => (await db.config(idOf(name)))?.modifiedAt.getTime())
        .toBe(Math.floor(before[name].modifiedMs));
    }
    await panel.refreshAndSettle();
    for (const name of matched) {
      expect(puts(idOf(name)), name).toHaveLength(1);
    }
  });

  await test.step("the file without a row shows as on the computer only, and is not uploaded", async () => {
    await expect
      .poll(() => panel.where(idOf(withoutRow)))
      .toEqual({ computer: true, cloud: false });
    expect(puts(idOf(withoutRow))).toEqual([]);
    expect(await db.config(idOf(withoutRow))).toBeUndefined();
  });

  await test.step("the id two files hold is not uploaded", async (step) => {
    waitsFor(step, "duplicateIds");
    await panel.refreshAndSettle();
    expect(puts(idOf(duplicates[0]))).toEqual([]);
  });

  await test.step("no file changed on disk", async () => {
    expect(await snapshotFolder(configsDir(folder))).toEqual(before);
  });

  await test.step("after an edit, the file carries the computed id and no cloudId, owner or localId", async () => {
    const name = matched[0];
    await panel.select(idOf(name));
    await panel.rename("Old matched one, edited");
    const file = async () =>
      (await readConfigs(folder)).find(
        (f) => f.path === "Old matched one, edited.json",
      );
    await expect.poll(file).toBeDefined();
    const json = (await file())!.json!;
    expect(json.id).toBe(idOf(name));
    expect(json).not.toHaveProperty("cloudId");
    expect(json).not.toHaveProperty("owner");
    expect(json).not.toHaveProperty("localId");
    await expect
      .poll(async () => {
        const row = await db.config(idOf(name));
        return [row?.ownerId, row?.name];
      })
      .toEqual([a.id, "Old matched one, edited"]);
    expect(fileTime((await file())!)).toBeGreaterThan(
      Math.floor(before[name].modifiedMs),
    );
  });
});
