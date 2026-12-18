// Scenario 1: the folder alone, with no internet. Saving, renaming,
// overwriting, loading and deleting work from the file alone, and changes
// made to the folder from outside show without a restart.

import fs from "node:fs/promises";
import path from "node:path";
import { presetFile } from "./configs.ts";
import { expect, test } from "./fixtures.ts";
import { configsDir, readConfigs, writeConfigFile } from "./folder.ts";
import { Modules } from "./pages/modules.ts";
import { waitsFor } from "./rules.ts";

test("a signed-out user works with configs in the folder with no internet", async ({
  editor,
}) => {
  const { panel } = editor;
  const { folder } = editor.options;
  const modules = await Modules.of(editor.window);
  let id = "";

  await test.step("the element loads, then the internet goes away", async () => {
    await panel.open();
    await expect(panel.signInButton).toBeVisible();
    await editor.app.context().setOffline(true);
    await modules.addFirst("EN16");
  });

  // From here to the delete, nothing may reach the API.
  const requestsBefore = editor.apiRequests.length;

  await test.step("a config saved from a virtual module is a file with an id", async () => {
    await modules.setComment("first version");
    await panel.saveFromEditor(/EN16 Module/, "Folder profile");

    await expect.poll(() => readConfigs(folder)).toHaveLength(1);
    const [file] = await readConfigs(folder);
    expect(file.path).toBe("Folder profile.json");
    expect(file.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(file.json?.configs)).toContain("first version");
    id = file.id!;

    await expect(panel.item(id)).toBeVisible();
    expect(await panel.where(id)).toEqual({ computer: true, cloud: false });
  });

  await test.step("a rename renames the file and keeps the id", async () => {
    await panel.select(id);
    await panel.rename("Renamed profile");
    await expect
      .poll(async () => (await readConfigs(folder)).map((f) => [f.path, f.id]))
      .toEqual([["Renamed profile.json", id]]);
  });

  await test.step("an overwrite from the module changes the payload", async () => {
    await modules.setComment("second version");
    await panel.select(id);
    await panel.confirm("overwrite");
    await expect
      .poll(async () => JSON.stringify((await readConfigs(folder))[0].json))
      .toContain("second version");
    const [file] = await readConfigs(folder);
    expect(file.id).toBe(id);
    expect(JSON.stringify(file.json)).not.toContain("first version");
  });

  await test.step("the config loads onto a second virtual module", async () => {
    await modules.addRight("EN16");
    await panel.select(id);
    await expect(modules.loadProfileButton(1)).toHaveText("Load Profile");
    await modules.loadProfileButton(1).click();
    // The editor compares the module's page with the profile, event by event.
    await expect(modules.loadProfileButton(1)).toHaveText("Re-Load Profile");
  });

  await test.step("a delete removes the file", async () => {
    await panel.select(id);
    await panel.confirm("delete");
    await expect.poll(() => readConfigs(folder)).toEqual([]);
    await expect(panel.item(id)).toHaveCount(0);
  });

  await test.step("none of it sent a request to the API", async () => {
    expect(editor.apiRequests.slice(requestsBefore)).toEqual([]);
  });

  const outside = presetFile({ name: "From outside" });

  await test.step("a file written from outside shows without a restart", async () => {
    await writeConfigFile(folder, "From outside.json", outside);
    await expect(panel.item(outside.id)).toContainText("From outside");
    expect(await panel.where(outside.id)).toEqual({
      computer: true,
      cloud: false,
    });
  });

  await test.step("a change from outside shows without a restart", async () => {
    await writeConfigFile(folder, "From outside.json", {
      ...outside,
      name: "Changed outside",
    });
    await expect(panel.item(outside.id)).toContainText("Changed outside");
  });

  await test.step("a file removed from outside goes from the list", async () => {
    await fs.rm(path.join(configsDir(folder), "From outside.json"));
    await expect(panel.item(outside.id)).toHaveCount(0);
  });

  await test.step("a file without an id is named in a message, and the others load", async (step) => {
    waitsFor(step, "unreadableFile");
    const good = presetFile({ name: "Next to the broken one" });
    const { id: _, ...withoutId } = presetFile({ name: "Without an id" });
    await writeConfigFile(folder, "Without an id.json", withoutId);
    await writeConfigFile(folder, "Next to the broken one.json", good);
    await expect(panel.item(good.id)).toBeVisible();
    await expect(editor.window.getByText(/Without an id\.json/)).toBeVisible();
  });
});
