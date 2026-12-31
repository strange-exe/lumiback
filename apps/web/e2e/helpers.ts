import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { STUDENT_TWO_STATE } from "../playwright.config";

/**
 * Seeded by backend/scripts/e2e_server.py into the local *_test database only. Every seeded
 * account shares this password; keep it equal to E2E_PASSWORD there.
 */
export const E2E_PASSWORD = "lantern@123";
export const STUDENT = { email: "e2e@geu.ac.in", password: E2E_PASSWORD };
/**
 * A second seeded student (Ishaan Rana, Hostel 3) for tests that check out and come back. The
 * backend allows 20 check-outs an hour per student (CHECK_OUTS in backend/app/api/outings.py)
 * and a full run used 19 on STUDENT, so the check-out-heavy tests use this one instead.
 */
export const STUDENT_TWO = { email: "e2e-two@geu.ac.in", password: E2E_PASSWORD };
/** In a describe block, `test.use(AS_STUDENT_TWO)` runs its tests signed in as STUDENT_TWO. */
export const AS_STUDENT_TWO = { storageState: STUDENT_TWO_STATE };
export const ADMIN = { email: "e2e-admin@geu.ac.in", password: E2E_PASSWORD };
/** Warden of the seeded "Hostel 3". */
export const WARDEN = { email: "e2e-warden@geu.ac.in", password: E2E_PASSWORD };
export const HEAD_WARDEN = { email: "e2e-head@geu.ac.in", password: E2E_PASSWORD };
/** Seeded with the developer role (only a server script grants it): can view as others. */
export const DEVELOPER = { email: "e2e-dev@geu.ac.in", password: E2E_PASSWORD };
/** The seeded "North Gate" kiosk's device token (see e2e_server.py). */
export const KIOSK_TOKEN = "e2e-kiosk-token-north-gate-0000000000";
export const API = "http://127.0.0.1:8100";
/** How long the first share of a run may take to go live (the dev server compiles its routes then). */
export const FIRST_SHARE_TIMEOUT = 20_000;

/**
 * Sign in through the form, once React has hydrated it. Needs scripts: a test that runs with
 * JavaScript disabled fills the form itself (flow.spec.ts).
 *
 * Sign-ins are limited to 20 per 15 minutes per address and the whole run comes from one. This
 * has 16 call sites: 6 in auth.setup.ts and 10 in specs, 2 of which run only with E2E_DEMO=1.
 * Call sites, not sign-ins: a test retried on CI signs in again. Before adding one, see whether
 * a saved session (playwright.config.ts) will do.
 */
export async function signIn(page: Page, who = STUDENT): Promise<void> {
  await page.goto("/sign-in");
  await waitForHydration(page);
  await page.getByLabel("University email").fill(who.email);
  await page.getByLabel("Password", { exact: true }).fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/** Make sure the student starts "in" (tests share one account). */
export async function ensureIn(page: Page): Promise<void> {
  await page.goto("/home");
  const back = page.getByRole("button", { name: "I'm back" });
  // isVisible() doesn't wait: read before the out view has drawn, it says false and the student
  // stays out for every later test. Wait until the page shows one state or the other.
  await expect(back.or(page.getByRole("heading", { name: "Heading out?" }))).toBeVisible();
  if (await back.isVisible()) {
    await back.click();
    await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
  }
}

export async function checkOut(page: Page, destination: string): Promise<void> {
  await ensureIn(page);
  await page.getByLabel("Where to? (optional)").fill(destination);
  await page.getByRole("button", { name: "Check out" }).click();
  await expect(page.getByRole("heading", { name: destination })).toBeVisible();
}

/** Collects console errors and failed requests for a page. */
export function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  return errors;
}

/** Near Graphic Era's main gate. */
export const CAMPUS = { latitude: 30.2687, longitude: 77.9947, accuracy: 12 };

/** Grant location and place the device on campus (Chromium's geolocation emulation). */
export async function allowLocation(context: BrowserContext): Promise<void> {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(CAMPUS);
}

/** Serve map tiles locally so functional tests never depend on the tile CDN. */
export async function stubMapTiles(context: BrowserContext): Promise<void> {
  const blank = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  );
  await context.route(/tile\.openstreetmap\.org/, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: blank }),
  );
}

/** Make sure no share is running (tests share one student account). */
export async function stopSharing(page: Page): Promise<void> {
  // Reloading a sharing tab would itself end the share (tab-close beacon) mid-click.
  if (!page.url().endsWith("/share")) await page.goto("/share");
  const stop = page.getByRole("button", { name: "Stop sharing" });
  const start = page.getByRole("button", { name: "Start sharing" });
  // isVisible() doesn't wait: right after loading, neither button may be there yet, and a running
  // share would look like none. Wait for the page to show one of its two states first.
  await expect(stop.or(start)).toBeVisible();
  if (await stop.isVisible()) {
    await stop.click();
    await expect(page.getByRole("heading", { name: "Share your way back" })).toBeVisible();
  }
}

/** Start a 1-hour tab share from /share. Location must already be allowed. */
export async function startSharing(page: Page): Promise<void> {
  await stopSharing(page);
  await page.getByRole("button", { name: "Start sharing" }).click();
  // The first share of a run is the first request to the share server action and to the three
  // /api/share routes (location, access-log, session), which the dev server compiles on demand:
  // 3-4 s each on a cold start (the 2026-11-26 full run timed out at 5 s with the location PUT
  // still pending). Every later share is quick, so only the first wait needs the room.
  await expect(page.getByRole("heading", { name: "You're sharing your location" })).toBeVisible({
    timeout: FIRST_SHARE_TIMEOUT,
  });
  await expect(page.getByText(/^Live · updated/)).toBeVisible({ timeout: FIRST_SHARE_TIMEOUT });
}

/**
 * Wait until React has hydrated every form control on the page. "networkidle" is not that signal:
 * a long page (the people list) hydrates in time slices after the network goes quiet, and a
 * screenshot's caret hiding sets an inline style on each input, which React then reports as a
 * hydration mismatch. React tags each host node it has hydrated with a `__reactProps$` key,
 * except the hidden `$ACTION_*` inputs it adds to server-action forms, which stay untagged.
 */
export async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const controls = document.querySelectorAll(
        'input:not([name^="$ACTION"]), select, textarea, button, form',
      );
      return (
        controls.length > 0 &&
        [...controls].every((el) => Object.keys(el).some((key) => key.startsWith("__reactProps$")))
      );
    },
    undefined,
    { timeout: 30_000 },
  );
}

/** WCAG 2.2 A/AA problems on the page as it is now (open dialogs and bars included). */
export async function axeProblems(page: Page): Promise<string[]> {
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  return axe.violations.map(
    (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`,
  );
}

/**
 * DESIGN.md §6 for one state of a page: at 1440 and 390 wide, light and dark (each scheme
 * proven active first), no axe problems and no sideways scrolling. FEAT_SHOTS=<dir> also saves
 * a screenshot of each for review.
 */
export async function designMatrix(page: Page, name: string): Promise<void> {
  const size = page.viewportSize();
  for (const [label, width, height] of [
    ["desktop", 1440, 900],
    ["mobile", 390, 844],
  ] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(
        scheme === "dark",
      );
      // A scheme flip starts colour transitions (the active nav link, buttons): fill and label
      // fade across each other for ~150 ms, and a fast runner's axe pass sampled that crossing.
      // Judge the resting colours: jump running CSS transitions to their end (never infinite
      // animations). Waiting for them is unreliable: headless Chromium sometimes renders no
      // frames for seconds, so a 150 ms transition stalled in ~1 of 20 probes and hung a test.
      await page.evaluate(() => {
        for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `no sideways scrolling (${name} ${label})`).toBe(false);
      expect(await axeProblems(page), `${name} ${label} ${scheme}`).toEqual([]);
      const dir = process.env.FEAT_SHOTS;
      if (dir) {
        await page.screenshot({
          path: `${dir}/${name}-${label}-${scheme}.png`,
          animations: "disabled",
        });
      }
    }
  }
  if (size) await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: null });
}

/** Create a join code on the share screen and return it as shown. */
export async function newJoinCode(page: Page): Promise<string> {
  await page.getByRole("button", { name: /Get a join code|New code/ }).click();
  const code = page.getByText(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await expect(code).toBeVisible();
  return (await code.textContent()) ?? "";
}

/**
 * What breaks the L0 rule (redesign.md 2.4) on the page as it is now: form controls, and good,
 * warn or danger text, inside an ambient region but on no L1 pane or opaque surface.
 */
export async function l0Problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const token = (name: string) => root.getPropertyValue(name).trim().toLowerCase();
    const probe = document.createElement("span");
    document.body.append(probe);
    const rgb = (value: string): string => {
      probe.style.color = value;
      return getComputedStyle(probe).color;
    };
    const tones = new Set(["--good", "--warn", "--danger"].map((t) => rgb(token(t))));
    const pane = rgb(token("--glass-pane"));
    probe.remove();
    const opaque = (el: Element): boolean => {
      const bg = getComputedStyle(el).backgroundColor;
      if (bg === pane) return true;
      const m = /rgba?\(([^)]+)\)/.exec(bg);
      if (!m) return false;
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      return parts.length < 4 || Number(parts[3]) === 1;
    };
    const covered = (el: Element, self: boolean): boolean => {
      for (let n: Element | null = self ? el : el.parentElement; n; n = n.parentElement) {
        if (n === document.body) return false;
        if (opaque(n)) return true;
      }
      return false;
    };
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const out: string[] = [];
    for (const region of document.querySelectorAll(".ambient")) {
      const controls = region.querySelectorAll(
        "input:not([type=hidden]), select, textarea, [role=switch]",
      );
      for (const el of controls) {
        if (visible(el) && !covered(el, false)) out.push(`control ${el.outerHTML.slice(0, 80)}`);
      }
      for (const el of region.querySelectorAll("*")) {
        if (!visible(el) || !el.childNodes.length) continue;
        const ownText = [...el.childNodes].some(
          (c) => c.nodeType === Node.TEXT_NODE && c.textContent!.trim(),
        );
        if (ownText && tones.has(getComputedStyle(el).color) && !covered(el, true)) {
          out.push(`tone ${el.outerHTML.slice(0, 80)}`);
        }
      }
    }
    return out;
  });
}

/**
 * Checks that an open student dialog is an L3 sheet (redesign.md 2.5): the --glass-bar fill and
 * a tinted backdrop blurred 4 px. Under reduced transparency, more contrast or Solid surfaces the
 * sheet is opaque and unblurred instead, so call this with the defaults only.
 */
export async function expectSheet(dialog: Locator): Promise<void> {
  const sheet = await dialog.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue("--glass-bar");
    document.body.append(probe);
    const bar = getComputedStyle(probe).color;
    probe.remove();
    return {
      fill: getComputedStyle(el).backgroundColor,
      bar,
      backdrop: getComputedStyle(el, "::backdrop").backdropFilter,
    };
  });
  expect(sheet.fill).toBe(sheet.bar);
  expect(sheet.backdrop).toBe("blur(4px)");
}
