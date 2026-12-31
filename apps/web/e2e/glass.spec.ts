import AxeBuilder from "@axe-core/playwright";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import {
  SOLID_COOKIE,
  SOLID_ON,
  THEME_COOKIE,
  THEME_NAMES,
  type ThemeName,
} from "../src/lib/theme";

import {
  allowLocation,
  AS_STUDENT_TWO,
  axeProblems,
  ensureIn,
  l0Problems,
  newJoinCode,
  startSharing,
  stopSharing,
  stubMapTiles,
  watchForErrors,
} from "./helpers";

/**
 * Ambient light and layered glass in the browser (.claude/specs/redesign.md 2.4 to 2.6, section 6
 * new tests 4, 6 and 8). Chromium only: the media features are set through CDP. The CSS rules
 * themselves are pinned in src/app/glass-css.test.ts; contrast of every token pair in
 * src/lib/theme-css.test.ts.
 */
test.skip(({ browserName }) => browserName !== "chromium", "CDP media emulation");
// Lets CI's shards split this file's tests between them (it is the second-longest file). One
// worker still runs them one at a time.
test.describe.configure({ mode: "parallel" });

const ORIGIN = "http://localhost:3000";
const SIGNED_OUT = { cookies: [], origins: [] };
/** Any unknown path: the not-found page, the AuthShell with no form. */
const NOT_FOUND = "/no-such-page";
/** A gate code scanned with a phone's own camera lands on /g/<code> (design.spec.ts uses it too). */
const GATE_CODE = "/g/00000000-0000-4000-8000-000000000000.1.AAAAAAAAAA";

/** The student pages besides Today, all on ambient light since Phase 2 group 2. */
const STUDENT_PAGES = [
  "/history",
  "/share",
  "/share/contacts",
  "/board",
  "/account",
  "/account/password",
];

/**
 * The pages moved so far: [path, signed in]. Phase 1's exemplars, then Phase 2 group 1 (the
 * AuthShell family, with not-found for the shell's non-form pages, and the public reading pages),
 * then group 2 (the student pages).
 */
const PAGES: [string, boolean][] = [
  ["/sign-in", false],
  ["/home", true],
  ...STUDENT_PAGES.map((path): [string, boolean] => [path, true]),
  ["/", false],
  ["/register", false],
  ["/join", false],
  ["/forgot-password", false],
  ["/verify", false],
  ["/set-password", false],
  [NOT_FOUND, false],
  ["/privacy", false],
  ["/whats-new", false],
  ["/download", false],
  [GATE_CODE, false],
];

type Feature = { name: string; value: string };

async function emulate(page: Page, features: Feature[]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features });
}

async function open(
  browser: Browser,
  path: string,
  signedIn: boolean,
  cookies: { name: string; value: string }[] = [],
): Promise<{ context: BrowserContext; page: Page }> {
  const context = signedIn
    ? await browser.newContext({ storageState: "e2e/.auth/student.json" })
    : await browser.newContext({ storageState: SIGNED_OUT });
  if (cookies.length) {
    await context.addCookies(cookies.map((c) => ({ ...c, url: ORIGIN })));
  }
  const page = await context.newPage();
  return { context, page };
}

/** What the glass layers look like on the page as it is now. */
async function glassState(page: Page) {
  return page.evaluate(() => {
    const alpha = (color: string): number => {
      const m = /rgba?\(([^)]+)\)/.exec(color);
      if (!m) return color === "transparent" ? 0 : 1;
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      return parts.length > 3 ? Number(parts[3]) : 1;
    };
    const all = [...document.querySelectorAll<HTMLElement>("body *")];
    const blurred = all.filter((el) => {
      const s = getComputedStyle(el);
      return s.backdropFilter !== "none" && s.backdropFilter !== "";
    });
    const panes = [...document.querySelectorAll<HTMLElement>(".glass-pane")].map((el) =>
      alpha(getComputedStyle(el).backgroundColor),
    );
    const ambient = [...document.querySelectorAll<HTMLElement>(".ambient")].map(
      (el) => getComputedStyle(el, "::before").content,
    );
    return { blurred: blurred.map((el) => el.className), panes, ambient };
  });
}

test.describe("fallbacks", () => {
  for (const [path, signedIn] of PAGES) {
    test(`${path}: at most two blurred elements, and ambient light by default`, async ({
      browser,
    }) => {
      const { context, page } = await open(browser, path, signedIn);
      if (signedIn) await ensureIn(page);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const state = await glassState(page);
      expect(state.blurred.length, state.blurred.join(" | ")).toBeLessThanOrEqual(2);
      expect(state.ambient.length, "the page has ambient light").toBeGreaterThan(0);
      for (const content of state.ambient) expect(content).not.toBe("none");
      for (const a of state.panes)
        expect(a, "an L1 pane is translucent by default").toBeLessThan(1);
      await context.close();
    });

    for (const [name, features, cookies, ambientOff] of [
      [
        "reduced transparency",
        [{ name: "prefers-reduced-transparency", value: "reduce" }],
        [],
        false,
      ],
      ["more contrast", [{ name: "prefers-contrast", value: "more" }], [], true],
      ["forced colours", [{ name: "forced-colors", value: "active" }], [], true],
      ["Solid surfaces", [], [{ name: SOLID_COOKIE, value: SOLID_ON }], false],
    ] as [string, Feature[], { name: string; value: string }[], boolean][]) {
      test(`${path} under ${name}: no blur, opaque panes, no axe problems`, async ({ browser }) => {
        const { context, page } = await open(browser, path, signedIn, cookies);
        const errors = watchForErrors(page);
        if (signedIn) await ensureIn(page);
        await emulate(page, features);
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        // Past the hero, so the landing header has turned into its bar where it sticks.
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(100);
        const state = await glassState(page);
        expect(state.blurred, "nothing is blurred").toEqual([]);
        for (const a of state.panes) expect(a, "panes are opaque").toBe(1);
        for (const content of state.ambient) {
          if (ambientOff) expect(content, "ambient light is off").toBe("none");
          else expect(content, "ambient light stays").not.toBe("none");
        }
        if (name === "forced colours") {
          // axe reads the author colours, not the forced ones: under forced colours it reports
          // the Sign in button's label as #f7f4ec on white (1.09) while the browser paints black
          // on white. The system palette sets contrast there, so only that rule is left out.
          const axe = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
            .disableRules(["color-contrast"])
            .analyze();
          expect(axe.violations.map((v) => v.id)).toEqual([]);
        } else {
          expect(await axeProblems(page)).toEqual([]);
        }
        // The not-found page answers 404 on purpose, and Chromium logs that as a console error.
        // Its console line names no URL, so each one is only excused against one 404 of the
        // page's own URL; any other 404 still fails here, as its response line or its console line.
        const own404 = `404 ${ORIGIN}${NOT_FOUND}`;
        const console404 =
          "console: Failed to load resource: the server responded with a status of 404 (Not Found)";
        let excusable = path === NOT_FOUND ? errors.filter((e) => e === own404).length : 0;
        const unexpected = errors.filter((e) => {
          if (path === NOT_FOUND && e === own404) return false;
          if (e === console404 && excusable > 0) {
            excusable -= 1;
            return false;
          }
          return true;
        });
        expect(unexpected).toEqual([]);
        await context.close();
      });
    }
  }
});

/**
 * The L0 rule (2.4): on ambient light, form controls and good, warn or danger text sit on an L1
 * pane or an opaque surface. A control's own fill does not count (its border meets what is
 * around it); a tone's own fill does (a soft pill behind its words). Every student page is on
 * ambient light since Phase 2 group 2; a live share is checked on its own below.
 */
const L0_PAGES: [string, boolean][] = [
  ["/sign-in", false],
  ["/register", false],
  ["/join", false],
  ["/forgot-password", false],
  ["/verify", false],
  // Without the emailed link: the page's "doesn't work" state, with its danger-tinted alert.
  ["/set-password", false],
  ["/home", true],
  ...STUDENT_PAGES.map((path): [string, boolean] => [path, true]),
  ["/", false],
];

for (const theme of THEME_NAMES) {
  for (const scheme of ["light", "dark"] as const) {
    test(`L0 rule in ${theme} / ${scheme}: controls and tone text sit on L1 or opaque`, async ({
      browser,
    }) => {
      for (const [path, signedIn] of L0_PAGES) {
        const { context, page } = await open(browser, path, signedIn, [
          { name: THEME_COOKIE, value: theme satisfies ThemeName },
        ]);
        await page.emulateMedia({ colorScheme: scheme });
        if (path === "/home") await ensureIn(page);
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const bad = await l0Problems(page);
        expect(bad, `${path} in ${theme}/${scheme}`).toEqual([]);
        await context.close();
      }
    });
  }
}

// As the second student: STUDENT already asks for about ten join codes a run (share, w3 and
// design specs), which is the backend's limit per sharer per hour, so two more here would leave
// the later share and w3 tests with "Too many attempts".
test.describe("live share layers", () => {
  test.use(AS_STUDENT_TWO);

  for (const scheme of ["light", "dark"] as const) {
    test(`L0 rule on a live share (${scheme}): its lists, code and Stop sit on L1 cards`, async ({
      page,
    }) => {
      await allowLocation(page.context());
      await stubMapTiles(page.context());
      await page.emulateMedia({ colorScheme: scheme });
      await startSharing(page);
      // The live share's lists, its Invite card with a code, and the Stop card are on screen now.
      await newJoinCode(page);
      expect(await page.locator(".ambient").count(), "the share page has ambient light").toBe(1);
      expect(await l0Problems(page), `live share in ${scheme}`).toEqual([]);
      await stopSharing(page);
    });
  }
});

test("the Tour's backdrop stays clear: no blur, no tint", async ({ page }) => {
  const setup = await page.context().newPage();
  await ensureIn(setup);
  await setup.close();
  await page.addInitScript(() => window.localStorage.setItem("lb-tour-under-test", "1"));
  await page.goto("/home");
  const dialog = page.locator("dialog[data-tour-dialog]");
  await expect(dialog).toHaveAttribute("data-state", "open");
  const backdrop = await dialog.evaluate((el) => {
    const s = getComputedStyle(el, "::backdrop");
    return { filter: s.backdropFilter, background: s.backgroundColor };
  });
  expect(backdrop.filter).toBe("none");
  expect(backdrop.background).toBe("rgba(0, 0, 0, 0)");
  // The student card takes the L3 panel fill only (2.5): --glass-bar, nothing blurred.
  const card = await page.locator(".tour-card").evaluate((el) => {
    const s = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue("--glass-bar");
    document.body.append(probe);
    const bar = getComputedStyle(probe).color;
    probe.remove();
    return { fill: s.backgroundColor, bar, filter: s.backdropFilter };
  });
  expect(card.fill).toBe(card.bar);
  expect(card.filter).toBe("none");
  await page.keyboard.press("Escape");
});

/** The colour a computed `rgb()`/`rgba()` names, as [r, g, b, a]. */
function channels(color: string): number[] {
  const parts = /rgba?\(([^)]+)\)/
    .exec(color)![1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  return parts.length === 3 ? [...parts, 1] : parts;
}

function hexChannels(hex: string): number[] {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return [...rgb, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
}

function expectColor(actual: string, hex: string, label: string): void {
  const a = channels(actual);
  const b = hexChannels(hex);
  for (let i = 0; i < 4; i++) {
    expect(Math.abs(a[i] - b[i]), `${label}: ${actual} vs ${hex}`).toBeLessThanOrEqual(
      i === 3 ? 0.01 : 1,
    );
  }
}

function luminance([r, g, b]: number[]): number {
  const [lr, lg, lb] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function ratio(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `over` (with its alpha) painted on the opaque `under`. */
function over(top: number[], under: number[]): number[] {
  return [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
}

test.describe("the landing hero", () => {
  test.use({ storageState: SIGNED_OUT });

  for (const theme of THEME_NAMES) {
    for (const scheme of ["light", "dark"] as const) {
      test(`${theme} / ${scheme}: text, hover and focus use the hero tokens`, async ({
        page,
        context,
      }) => {
        await context.addCookies([{ name: THEME_COOKIE, value: theme, url: ORIGIN }]);
        // Reduced motion: the header stays on the hero (the sticky one is checked below).
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        const t = await page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          const names = ["--on-hero", "--hero", "--hero-accent", "--hero-focus", "--hero-hover"];
          return Object.fromEntries(
            [...names, "--hero-edge"].map((n) => [n, root.getPropertyValue(n).trim()]),
          );
        });
        const hero = page.locator(".hero-field");
        await expect(hero.locator("img")).toHaveCount(0);
        const style = (selector: string, prop: string) =>
          page
            .locator(selector)
            .first()
            .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

        expectColor(await style("h1", "color"), t["--on-hero"], "h1");
        expectColor(await style("h1 span", "color"), t["--hero-accent"], "h1 span");
        const primary = '.hero-field a[href="/register"]';
        expectColor(await style(primary, "background-color"), t["--hero-accent"], "primary fill");
        expectColor(await style(primary, "color"), t["--hero"], "primary label");
        const secondary = '.hero-field a[href="/sign-in"]';
        expectColor(await style(secondary, "color"), t["--on-hero"], "secondary text");
        expectColor(await style(secondary, "border-top-color"), t["--hero-edge"], "secondary edge");
        const android = '.hero-field a[href="/download"]';
        expectColor(await style(android, "color"), t["--on-hero"], "Android link");
        expect(await style(android, "text-decoration-line")).toBe("underline");
        for (const link of ['header a[href="/sign-in"]', 'header a[href="/join"]']) {
          expectColor(await style(link, "color"), t["--on-hero"], link);
        }

        // Hover fills.
        for (const selector of [secondary, 'header a[href="/sign-in"]']) {
          await page.locator(selector).first().hover();
          expectColor(
            await style(selector, "background-color"),
            t["--hero-hover"],
            `${selector} hover`,
          );
        }

        // Keyboard focus: every hero and header control rings in --hero-focus.
        await page.mouse.move(0, 0);
        const rings: string[] = [];
        // The skip link is the first stop on every page (components/ui/SkipLink.tsx). It is a
        // pill of its own on top of the page, not a hero control.
        await page.keyboard.press("Tab");
        await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
        // Header (2), then the hero's three: nothing else comes before them.
        for (let i = 0; i < 5; i++) {
          await page.keyboard.press("Tab");
          rings.push(
            await page.evaluate(() => {
              const el = document.activeElement!;
              return `${el.getAttribute("href")} ${getComputedStyle(el).outlineColor}`;
            }),
          );
        }
        for (const ring of rings) {
          const [href, ...color] = ring.split(" ");
          expect(["/join", "/sign-in", "/register", "/download"]).toContain(href);
          expectColor(color.join(" "), t["--hero-focus"], `focus on ${href}`);
        }
      });
    }
  }

  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    test(`at ${width}x${height} the buttons are in the first view`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      // Still, so the words' scroll-driven reveal doesn't shift the boxes measured below.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await expect(page.locator('.hero-field a[href="/register"]')).toBeInViewport();
      const box = (await page.locator(".hero-field").boundingBox())!;
      expect(box.y).toBe(0);
      const h1 = (await page.locator("#hero-heading").boundingBox())!;
      if (width >= 768) {
        expect(box.height).toBeGreaterThanOrEqual(Math.min(0.88 * height, 760) - 1);
      } else {
        // A phone: no tall empty field above the words. They start 32 px under the 64 px
        // header, and the hero ends 32 px under its last line (the Android link).
        expect(h1.y).toBeLessThanOrEqual(64 + 32 + 1);
        const android = (await page.locator('.hero-field a[href="/download"]').boundingBox())!;
        expect(box.y + box.height - (android.y + android.height)).toBeLessThanOrEqual(32 + 1);
      }
    });
  }
});

test.describe("the landing header", () => {
  test.use({ storageState: SIGNED_OUT });

  test("with reduced motion it scrolls away and never sticks", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.mouse.wheel(0, 800);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(700);
    const header = page.locator("header.site-header");
    expect(await header.evaluate((el) => getComputedStyle(el).position)).not.toBe("sticky");
    await expect(header).not.toBeInViewport();
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop),
    ).toBe("auto");
  });

  for (const theme of THEME_NAMES) {
    for (const scheme of ["light", "dark"] as const) {
      test(`${theme} / ${scheme}: once stuck, its links and focus pass on its bar`, async ({
        page,
        context,
      }) => {
        await context.addCookies([{ name: THEME_COOKIE, value: theme, url: ORIGIN }]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await page.mouse.wheel(0, 800);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(700);
        const header = page.locator("header.site-header");
        expect(await header.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
        await expect(header).toBeInViewport();
        expect(
          await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop),
        ).toBe("64px");
        const page_ = hexChannels(
          await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--page").trim(),
          ),
        );
        const bg = over(
          channels(await header.evaluate((el) => getComputedStyle(el).backgroundColor)),
          page_,
        );
        const link = page.locator('header a[href="/sign-in"]');
        const fg = channels(await link.evaluate((el) => getComputedStyle(el).color));
        expect(ratio(fg, bg), "link on the bar").toBeGreaterThanOrEqual(4.5);
        // The ring's colour is the header's --hdr-focus (registered, so it resolves to rgb()).
        const ring = channels(
          await header.evaluate((el) => getComputedStyle(el).getPropertyValue("--hdr-focus")),
        );
        expect(ratio(ring, bg), "focus on the bar").toBeGreaterThanOrEqual(3);
      });

      test(`${theme} / ${scheme}: in the first 64 px it is never half way`, async ({
        page,
        context,
      }) => {
        await context.addCookies([{ name: THEME_COOKIE, value: theme, url: ORIGIN }]);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        const hero = hexChannels(
          await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--hero").trim(),
          ),
        );
        const header = page.locator("header.site-header");
        const link = page.locator('header a[href="/sign-in"]');
        for (const y of [16, 32, 48]) {
          await page.evaluate(
            (top) =>
              new Promise<void>((done) => {
                window.scrollTo(0, top);
                requestAnimationFrame(() => requestAnimationFrame(() => done()));
              }),
            y,
          );
          expect(await page.evaluate(() => window.scrollY)).toBe(y);
          // Under the header at this scroll is still the hero field.
          const fill = channels(
            await header.evaluate((el) => getComputedStyle(el).backgroundColor),
          );
          const bg = over(fill, hero);
          const fg = channels(await link.evaluate((el) => getComputedStyle(el).color));
          const ring = channels(
            await header.evaluate((el) => getComputedStyle(el).getPropertyValue("--hdr-focus")),
          );
          expect(ratio(fg, bg), `link at ${y} px`).toBeGreaterThanOrEqual(4.5);
          expect(ratio(ring, bg), `focus at ${y} px`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
});
