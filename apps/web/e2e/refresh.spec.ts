import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { ADMIN_STATE } from "../playwright.config";
import { signIn, STUDENT } from "./helpers";

/**
 * How often the website asks the API again. The site makes every API call from one address, so
 * the hosting's inbound limit counts the office's auto-refresh for everyone at once: the live
 * queues (the register, today's requests, escalations and corrections) re-render once a minute
 * while visible (owner, 2026-11-27; it was every 30 s), and other office pages not at all, on a
 * faked clock here so the test doesn't wait.
 */

/** Yesterday in IST, the app's zone, as the Requests page's `day` takes it. */
function yesterdayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() - 86_400_000),
  );
}

/** Count this page's own refreshes: RSC requests for `path` that aren't link prefetches. */
function countRefreshes(page: Page, path: string): () => number {
  let count = 0;
  page.on("request", (request) => {
    const headers = request.headers();
    if (
      new URL(request.url()).pathname === path &&
      headers.rsc === "1" &&
      headers["next-router-prefetch"] === undefined
    ) {
      count += 1;
    }
  });
  return () => count;
}

test.describe("the office's auto-refresh", () => {
  test.use({ storageState: ADMIN_STATE });

  // One refresh in the office layout, for the live queues only (isLiveQueue); the tabs' counts
  // update with them.
  for (const path of ["/admin", "/admin/requests", "/admin/escalations", "/admin/corrections"]) {
    test(`${path} re-renders once a minute, not every 30 s`, async ({ page }) => {
      await page.clock.install();
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const refreshes = countRefreshes(page, path);

      await page.clock.runFor(31_000);
      // Give a refresh that 30 s would have started time to reach the network.
      await page.waitForTimeout(1_500);
      expect(refreshes(), "no refresh at 31 s").toBe(0);

      await page.clock.runFor(30_000); // 61 s in all
      await expect.poll(refreshes, { message: "one refresh by 61 s" }).toBe(1);
    });
  }

  // Pages that don't change by the minute, and a past day's requests, stay as loaded. The titles
  // stay fixed and the date is read in the test: a title built from the date changes when a run
  // crosses midnight IST, and Playwright then can't find the test in its worker.
  const still: [title: string, path: () => string][] = [
    ["/admin/scans", () => "/admin/scans"],
    ["/admin/reports", () => "/admin/reports"],
    ["/admin/requests for yesterday", () => `/admin/requests?day=${yesterdayIst()}`],
  ];
  for (const [title, pathNow] of still) {
    test(`${title} doesn't re-render by itself`, async ({ page }) => {
      const path = pathNow();
      await page.clock.install();
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const refreshes = countRefreshes(page, new URL(path, "http://x").pathname);

      await page.clock.runFor(121_000);
      await page.waitForTimeout(1_500);
      expect(refreshes(), "no refresh in two minutes").toBe(0);
    });
  }

  test("a refresh waits while a form has typed changes, then runs once", async ({ page }) => {
    await page.clock.install();
    await page.goto("/admin");
    const message = page.getByLabel("Message", { exact: true });
    await message.fill("Half typed");
    const refreshes = countRefreshes(page, "/admin");

    await page.clock.runFor(61_000);
    await page.waitForTimeout(1_500);
    expect(refreshes(), "no refresh while typing").toBe(0);
    await expect(message).toHaveValue("Half typed");

    // Focus leaves the form: the missed refresh runs, once.
    await message.blur();
    await expect.poll(refreshes, { message: "the missed refresh runs on leaving" }).toBe(1);
    await page.waitForTimeout(1_500);
    expect(refreshes(), "and only once").toBe(1);
  });

  test("the register says how often it updates", async ({ page }) => {
    await page.goto("/admin");
    await expect(page.getByText(/^Updates every minute\W/)).toBeVisible();
  });
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  // The signed-in person is looked up once per request (lib/session.ts). Signing in and out
  // change the cookies in a Server Action whose redirect renders in the same response: that
  // render must see the new session, never a remembered one.
  test("sign in and sign out take effect in the same response", async ({ page, context }) => {
    await signIn(page, STUDENT);
    await expect(page.getByText("Signed in as Riya Sharma")).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/$/);
    expect((await context.cookies()).map((c) => c.name)).not.toContain("outing_at");
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});
