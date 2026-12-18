// The Profile Cloud panel in the editor: the nav button that opens it, and
// the element the editor loads into it from the server. The element's parts
// carry data-testid attributes; a uikit button cannot carry one itself, so
// the action ids sit on a wrapper around it.

import { expect, type Locator, type Page } from "@playwright/test";

export class ProfileCloudPanel {
  readonly navButton: Locator;
  // The custom element; its name is profile-cloud-prod for the test server.
  readonly element: Locator;
  readonly loadError: Locator;
  readonly signInButton: Locator;
  // The editor's own window that the panel's sign-in button opens.
  readonly signInModalButton: Locator;
  readonly items: Locator;
  readonly refreshButton: Locator;
  readonly refreshDot: Locator;
  // The selected config's card.
  readonly detailName: Locator;
  readonly publicToggle: Locator;
  // The account block: the username to choose, or "Logged in as <name>".
  readonly usernameField: Locator;
  readonly signedInAs: Locator;
  readonly signOutButton: Locator;

  constructor(readonly page: Page) {
    this.navButton = page.getByTestId("nav-profile-cloud");
    this.element = page.locator("profile-cloud-prod");
    this.loadError = page.getByText("Sorry, can't load Profile Cloud");
    this.signInButton = this.element.getByRole("button", {
      name: /^(log ?in|sign ?in)$/i,
    });
    this.signInModalButton = page
      .getByText("Login to profile cloud")
      .locator("..")
      .getByRole("button", { name: "Sign in" });
    this.items = this.element.getByTestId("config-item");
    this.refreshButton = this.element
      .getByTestId("refresh")
      .getByRole("button");
    this.refreshDot = this.element.getByTestId("refresh-dot");
    this.detailName = this.element.getByPlaceholder("Add name");
    this.publicToggle = this.element.getByTestId("public-toggle");
    this.usernameField = this.element
      .getByTestId("username-save")
      .locator("xpath=..")
      .getByRole("textbox");
    this.signedInAs = this.element.getByText(/Logged in as/);
    this.signOutButton = this.signedInAs
      .locator("xpath=..")
      .getByRole("button");
  }

  // The nav button toggles the panel, and the editor may start with it open.
  async open() {
    await expect(async () => {
      const classes = (await this.navButton.getAttribute("class")) ?? "";
      if (!/\bselected\b/.test(classes)) await this.navButton.click();
      await expect(this.navButton).toHaveClass(/\bselected\b/, {
        timeout: 1000,
      });
    }).toPass();
    await expect(this.element).toBeInViewport();
    // The list has rendered: the element is mounted and has its files.
    await expect(this.element.getByText(/^My Configs/)).toBeVisible();
  }

  // Refresh, until the cloud list has come back.
  async refresh() {
    const list = this.page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/v1/configs" &&
        r.request().method() === "GET",
    );
    await this.refreshButton.click();
    await list;
  }

  // Refresh, then time for the backup check the new list starts to send what
  // it would: refresh() returns before that check's PUTs go out.
  async refreshAndSettle() {
    await this.refresh();
    await this.page.waitForTimeout(2000);
  }

  item(id: string) {
    return this.element.locator(
      `[data-testid="config-item"][data-config-id="${id}"]`,
    );
  }

  // Opens every folder of the list, so that what is listed is on screen and
  // what is missing is really missing. The tree folds its folders when the
  // user changes.
  async expandAll() {
    // An empty folder never opens; clicking a folder also selects it.
    const closed = this.element
      .locator(".tree-pane .header:not(.expanded)")
      .filter({ hasNotText: /\(0\)\s*$/ });
    for (let i = 0; i < 20 && (await closed.count()) > 0; i++) {
      await closed.first().click();
    }
  }

  // Lists everyone's public configs too, so that a config that should not
  // be listed would show.
  async showCommunityConfigs() {
    const hide = this.element.getByText("Hide community configs");
    await hide.click();
    await expect(this.element.getByText(/^Community Configs/)).toBeVisible();
  }

  // Whether a config is in the list at all.
  async listed(id: string) {
    await this.expandAll();
    return (await this.item(id).count()) > 0;
  }

  // Which of the two indicators are lit: on this computer, in the cloud.
  async where(id: string) {
    await this.expandAll();
    const item = this.item(id);
    const lit = async (name: string) =>
      (await item.getByTestId(name).getAttribute("data-lit")) === "true";
    return {
      computer: await lit("indicator-local"),
      cloud: await lit("indicator-cloud"),
    };
  }

  async select(id: string) {
    await this.expandAll();
    await this.item(id).click();
    await expect(this.item(id)).toHaveClass(/border-selected/);
  }

  action(
    name: "delete" | "overwrite" | "link" | "copy" | "download" | "upload",
  ) {
    return this.element.getByTestId(`action-${name}`).getByRole("button");
  }

  // Delete and Overwrite ask in a tooltip first.
  async confirm(name: "delete" | "overwrite") {
    await this.action(name).click();
    await this.page
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
  }

  // "+" in the panel: saves the selected module, element or snippet.
  async saveFromEditor(kind: RegExp, name: string) {
    await this.element.getByRole("button", { name: "+", exact: true }).click();
    await this.element.getByRole("radio").filter({ hasText: kind }).click();
    await this.element.getByRole("button", { name: "Next" }).click();
    // The dialog takes the top of the panel; a selected config's card, with
    // inputs of its own, stays below it.
    await this.element.getByRole("textbox").first().fill(name);
    await this.element.getByRole("button", { name: "Save" }).click();
  }

  // The name in the selected config's card, if a config is selected.
  async selectedName() {
    if ((await this.detailName.count()) === 0) return undefined;
    return this.detailName.inputValue();
  }

  async rename(name: string) {
    await this.detailName.fill(name);
    await this.detailName.press("Enter");
  }
}
