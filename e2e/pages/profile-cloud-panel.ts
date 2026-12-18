// The Profile Cloud panel in the editor: the nav button that opens it, and
// the element the editor loads into it from the server.
//
// The element's parts get data-testid attributes with the client on the API;
// until then the sign-in button is found by its name.

import { expect, type Locator, type Page } from "@playwright/test";

export class ProfileCloudPanel {
  readonly navButton: Locator;
  // The custom element; its name is profile-cloud-prod for the test server.
  readonly element: Locator;
  readonly loadError: Locator;
  readonly signInButton: Locator;
  // The editor's own window that the panel's sign-in button opens.
  readonly signInModalButton: Locator;

  constructor(page: Page) {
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
  }
}
