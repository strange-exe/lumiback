import type { Locator } from "@playwright/test";

import { ADMIN_STATE } from "../playwright.config";

import { expect, test } from "./fixtures";
import { allowLocation, startSharing, stopSharing, stubMapTiles } from "./helpers";

/**
 * Standalone controls on the redesigned screens (Phase 1's exemplars, then the AuthShell family
 * and the public pages, then the student pages) are 48 px tall targets on a phone
 * (.claude/specs/redesign.md 2.1 and 5; 40 px is only for office controls inside table rows at
 * md and up).
 */
const PHONE = { width: 390, height: 844 };
const SIGNED_OUT = { cookies: [], origins: [] };

async function expectTall(target: Locator, label: string): Promise<void> {
  const box = (await target.boundingBox())!;
  expect(box.height, `${label}: ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(48);
}

test.describe("signed out", () => {
  test.use({ storageState: SIGNED_OUT, viewport: PHONE });

  test("sign-in: Forgot password? is a 48 px target", async ({ page }) => {
    await page.goto("/sign-in");
    await expectTall(page.getByRole("link", { name: "Forgot password?" }), "Forgot password?");
  });

  for (const path of ["/register", "/forgot-password", "/privacy", "/download", "/whats-new"]) {
    test(`${path}: the wordmark and the footer links are 48 px targets`, async ({ page }) => {
      await page.goto(path);
      await expectTall(
        page.getByRole("banner").getByRole("link", { name: "Lumiback" }),
        "wordmark",
      );
      const links = page.getByRole("contentinfo").getByRole("link");
      await expect(links).toHaveCount(4);
      for (const link of await links.all()) {
        await expectTall(link, `footer ${await link.textContent()}`);
      }
    });
  }

  test("forgot-password: Back to sign in is a 48 px target", async ({ page }) => {
    await page.goto("/forgot-password");
    await expectTall(page.getByRole("link", { name: "Back to sign in" }), "Back to sign in");
  });

  test("download: its text links are 48 px targets", async ({ page }) => {
    await page.goto("/download");
    await expectTall(
      page.getByRole("link", { name: "Sign in on the website" }),
      "Sign in on the website",
    );
    // public/app/android.json offers per-ABI builds besides the main one.
    const others = page.locator("summary", { hasText: "Other versions" });
    await expectTall(others, "Other versions");
    await others.click();
    const files = page.locator("details ul").getByRole("link");
    await expect(files.first()).toBeVisible();
    for (const file of await files.all()) {
      await expectTall(file, `download ${await file.textContent()}`);
    }
  });

  test("landing: the follow section's join link is a 48 px target", async ({ page }) => {
    await page.goto("/");
    const link = page
      .locator("section", { has: page.locator("#follow-heading") })
      .getByRole("link", { name: "Have a join code?" });
    await expectTall(link, "Have a join code?");
  });

  test("watch: the way to a new code is a 48 px target", async ({ page }) => {
    // A made-up share: the page says it isn't available and offers the join page.
    await page.goto("/watch/00000000-0000-4000-8000-000000000000");
    await expectTall(page.getByRole("link", { name: "Enter a new code" }), "Enter a new code");
  });
});

test.describe("student", () => {
  test.use({ viewport: PHONE });

  test("the live map's zoom buttons are 48 px targets", async ({ page }) => {
    await allowLocation(page.context());
    await stubMapTiles(page.context());
    await startSharing(page);
    // The watch page draws the same map (components/map/LiveMap.tsx), so this covers both.
    for (const name of ["Zoom in", "Zoom out"]) {
      const box = (await page.getByRole("button", { name }).boundingBox())!;
      expect(box.height, `${name}: ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(48);
      expect(box.width, `${name}: ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(48);
    }
    await stopSharing(page);
  });

  test("the main nav and the footer links are 48 px targets on every student page", async ({
    page,
  }) => {
    for (const path of [
      "/home",
      "/history",
      "/share",
      "/share/contacts",
      "/board",
      "/account",
      "/account/password",
    ]) {
      await page.goto(path);
      const nav = page.getByRole("navigation", { name: "Main" }).getByRole("link");
      await expect(nav).toHaveCount(3);
      for (const link of await nav.all()) {
        await expectTall(link, `${path} nav ${await link.textContent()}`);
      }
      const footer = page.getByRole("contentinfo");
      for (const name of ["Account", "Privacy", "Sign out"]) {
        await expectTall(footer.getByRole(name === "Sign out" ? "button" : "link", { name }), name);
      }
      await expectTall(
        page.getByRole("banner").getByRole("link", { name: "Lumiback" }),
        "wordmark",
      );
    }
  });

  test("the back and join links are 48 px targets", async ({ page }) => {
    await page.goto("/account/password");
    await expectTall(page.getByRole("link", { name: "Back to account" }), "Back to account");
    await expectTall(
      page.getByRole("link", { name: "Forgot your current password?" }),
      "Forgot your current password?",
    );
    await page.goto("/share/contacts");
    await expectTall(page.getByRole("main").getByRole("link", { name: "Share" }), "Share");
    await page.goto("/share");
    await expectTall(page.getByRole("link", { name: "Have a join code?" }), "Have a join code?");
  });
});

test.describe("office", () => {
  test.use({ storageState: ADMIN_STATE, viewport: PHONE });

  test("the Register's filter pills are 48 px targets", async ({ page }) => {
    await page.goto("/admin");
    const pills = page.getByRole("navigation", { name: "Filter" }).getByRole("link");
    await expect(pills.first()).toBeVisible();
    for (const pill of await pills.all()) {
      await expectTall(pill, `filter ${await pill.textContent()}`);
    }
  });
});
