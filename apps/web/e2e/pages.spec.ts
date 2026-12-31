import type { Page } from "@playwright/test";

import { ADMIN_STATE } from "../playwright.config";

import { expect, test } from "./fixtures";

import { watchForErrors } from "./helpers";

// Page chrome a professional site has: the nav says where you are, the CSP runs only the app's
// own scripts, and shared links preview properly (src/lib/security-headers.ts, src/lib/site.ts).

const SIGNED_OUT = { cookies: [], origins: [] };

test("the student nav marks the page being shown", async ({ page }) => {
  const errors = watchForErrors(page); // also catches CSP violations, logged as console errors
  const main = page.getByRole("navigation", { name: "Main" });
  const footer = page.getByRole("contentinfo");
  for (const [path, nav, name] of [
    ["/home", main, "Today"],
    ["/history", main, "History"],
    ["/share", main, "Share"],
    ["/account", footer, "Account"],
    ["/account/password", footer, "Account"],
  ] as const) {
    await page.goto(path);
    const current = nav.locator('[aria-current="page"]');
    await expect(current, path).toHaveCount(1);
    await expect(current, path).toHaveText(name);
    // Only one link in the whole layout says so.
    await expect(page.locator('a[aria-current="page"]'), path).toHaveCount(1);
  }
  expect(errors).toEqual([]);
});

test("every script on a page carries the response's nonce", async ({ request }) => {
  const response = await request.get("/home");
  const csp = response.headers()["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce, csp).toBeTruthy();
  const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
  expect(scriptSrc).not.toContain("'unsafe-inline'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'self'");
  // The built app drops what only the dev server needs: eval, and the live-reload socket. This
  // is also the proof that the production run is not on the dev server by accident.
  if (process.env.E2E_PROD === "1") {
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("ws:");
  } else {
    expect(scriptSrc).toContain("'unsafe-eval'");
  }

  const html = await response.text();
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`);

  // A fresh nonce per request.
  const again = (await request.get("/home")).headers()["content-security-policy"] ?? "";
  expect(again).not.toContain(`'nonce-${nonce}'`);

  expect(response.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(response.headers()["permissions-policy"]).toContain("geolocation=(self)");
});

test("a missing image path is still an HTML page under the CSP", async ({ request }) => {
  const response = await request.get("/no-such-file.png");
  expect(response.status()).toBe(404);
  expect(response.headers()["content-type"]).toContain("text/html");
  const csp = response.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("script-src 'self' 'nonce-");
  expect(csp).toContain("object-src 'none'");
});

test("real static files still load, and never carry a session cookie", async ({ request }) => {
  for (const [path, type] of [
    ["/og.png", "image/png"],
    ["/icon.svg", "image/svg+xml"],
    ["/apple-icon.png", "image/png"],
    ["/icons/lantern-192.png", "image/png"],
    ["/manifest.webmanifest", "application/manifest+json"],
  ] as const) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"], path).toContain(type);
    expect(response.headers()["set-cookie"], path).toBeUndefined();
  }
});

/** The first Tab lands on the skip link, it shows, and following it moves focus into <main>. */
async function expectSkipLink(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip, path).toBeFocused();
  await expect(skip, path).toBeVisible();
  // Out of sight until focused, then a 48 px pill fixed at the top left, over the header.
  const box = (await skip.boundingBox())!;
  expect(await skip.evaluate((a) => getComputedStyle(a).position), path).toBe("fixed");
  expect(box.x, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
  expect(box.y, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
  expect(box.width, JSON.stringify(box)).toBeGreaterThan(48);
  expect(box.height, JSON.stringify(box)).toBeGreaterThanOrEqual(48);
  await page.keyboard.press("Enter");
  await expect(page.locator("main#content"), path).toBeFocused();
  // Focus has left the link, so it is out of the way again.
  expect(await skip.evaluate((a) => getComputedStyle(a).position), path).toBe("absolute");
}

test("the first Tab stop skips to the page content", async ({ page }) => {
  await expectSkipLink(page, "/home");
});

test("every page has exactly one skip target", async ({ page }) => {
  // The axe rule for duplicate ids is deprecated and outside the tags the suite runs, so this
  // count is the guard against a page shipping two targets, or none.
  for (const path of ["/home", "/share", "/watch/00000000-0000-4000-8000-000000000000"]) {
    await page.goto(path);
    await expect(page.locator("#content"), path).toHaveCount(1);
    await expect(page.locator("main#content"), path).toHaveCount(1);
  }
});

test.describe("office", () => {
  test.use({ storageState: ADMIN_STATE });

  test("the first Tab stop skips past the office header and its section tabs", async ({ page }) => {
    await expectSkipLink(page, "/admin");
    await expect(page.locator("#content")).toHaveCount(1);
    // The Register streams in after the header; until then <main> holds only the loading
    // placeholder, with nothing in it to Tab to.
    await expect(page.getByRole("heading", { name: "Register", level: 1 })).toBeVisible();
    await expect(page.locator("main#content")).toBeFocused();
    // The next Tab continues inside the content, not back at the wordmark.
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => document.activeElement?.closest("main#content") !== null),
    ).toBe(true);
  });
});

test.describe("signed out", () => {
  test.use({ storageState: SIGNED_OUT });

  test("signed-out pages have the skip link and exactly one target", async ({ page }) => {
    for (const path of ["/", "/sign-in", "/privacy", "/join"]) {
      await page.goto(path);
      await expect(page.locator("main#content"), path).toHaveCount(1);
      await expect(page.locator("#content"), path).toHaveCount(1);
    }
    await expectSkipLink(page, "/sign-in");
  });

  test("public pages run under the CSP without violations", async ({ page }) => {
    const errors = watchForErrors(page);
    for (const path of ["/", "/privacy", "/download", "/whats-new", "/join", "/sign-in"]) {
      await page.goto(path);
      await expect(page.locator("h1").first(), path).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test("a /join link previews as an invitation, with the card image", async ({ request }) => {
    const html = await (await request.get("/join")).text();
    expect(html).toContain('<meta property="og:title" content="Follow someone home on Lumiback"');
    expect(html).toMatch(/<meta property="og:image" content="https?:\/\/[^"]+\/og\.png"/);
    expect(html).not.toContain('name="robots" content="noindex');
    const image = await request.get("/og.png");
    expect(image.headers()["content-type"]).toBe("image/png");
  });

  test("robots.txt lets crawlers read pages and points at the sitemap", async ({ request }) => {
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /api/");
    expect(robots).toMatch(/Sitemap: https?:\/\/\S+\/sitemap\.xml/);
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("/privacy</loc>");
    expect(sitemap).not.toContain("/home</loc>");
  });
});
