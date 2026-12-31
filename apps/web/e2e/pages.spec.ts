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

test.describe("signed out", () => {
  test.use({ storageState: SIGNED_OUT });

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
