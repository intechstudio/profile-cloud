// Virtual modules in the editor, through grid-editor's own page objects from
// the checkout (GRID_EDITOR_DIR). Its utility.js and modulePage.js load
// grid-editor's copy of @playwright/test, which Playwright refuses, so only
// the pages that import none are used; the few module locators needed here
// are written out below.

import { expect, type Locator, type Page } from "@playwright/test";
import path from "node:path";
import { GRID_EDITOR_DIR } from "../env.ts";

const PAGES = path.join(GRID_EDITOR_DIR, "playwright-tests/pages");

type ModuleType = "BU16" | "EF44" | "EN16" | "PBF4" | "PO16";

export class Modules {
  private constructor(
    readonly page: Page,
    // grid-editor's ConnectModulePage and ConfigPage.
    private connect: {
      openVirtualModules(): Promise<void>;
      addModule(type: ModuleType): Promise<void>;
    },
    private config: {
      turnOffMinimalistMode(): Promise<void>;
      addCommentBlock(text: string): Promise<void>;
    },
  ) {}

  static async of(page: Page) {
    const { ConnectModulePage } = await import(
      path.join(PAGES, "connectModulePage.js")
    );
    const { ConfigPage } = await import(path.join(PAGES, "configPage.js"));
    return new Modules(page, new ConnectModulePage(page), new ConfigPage(page));
  }

  // The module at a grid position; the first one added is at 0,0.
  module(dx: number, dy = 0): Locator {
    return this.page.locator(`[id="grid-device-dx\\:${dx}\\;dy\\:${dy}"]`);
  }

  async addFirst(type: ModuleType) {
    await this.connect.openVirtualModules();
    await this.connect.addModule(type);
    await expect(this.module(0)).toBeVisible();
  }

  // Adds a module to the right of the first one, at 1,0.
  async addRight(type: ModuleType) {
    await this.module(0).locator("> div:nth-child(2) > .flex").click();
    await this.connect.addModule(type);
    await expect(this.module(1)).toBeVisible();
  }

  // Adds a comment block to the selected event, or sets the text of the one
  // already there, and stores the change on the module.
  async setComment(text: string) {
    const comment = this.page.getByLabel("Comment");
    if ((await comment.count()) === 0) {
      await this.config.turnOffMinimalistMode();
      await this.config.addCommentBlock(text);
    } else {
      await comment.fill(text);
    }
    await this.page.getByRole("button", { name: "Store", exact: true }).click();
    await expect(this.page.getByText("0 active changes")).toBeVisible();
  }

  // With a profile selected in the panel, each compatible module offers to
  // load it. The label turns to "Re-Load Profile" once the module's page
  // equals the profile, event by event (the editor's isProfileLoaded).
  loadProfileButton(dx: number, dy = 0) {
    // The overlay also has a bare activator button with the same name.
    return this.module(dx, dy).locator("button.main", {
      hasText: /^\s*(Re-)?Load Profile\s*$/,
    });
  }
}
