import { readFileSync } from "node:fs";

import {
  expect,
  istDate,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "./fixtures";

import {
  ADMIN_STATE,
  DEVELOPER_STATE,
  HEAD_WARDEN_STATE,
  STUDENT_STATE,
  WARDEN_STATE,
} from "../playwright.config";
import { API, CAMPUS, KIOSK_TOKEN, watchForErrors } from "./helpers";

/** An access token from a session the setup project saved. */
function tokenFrom(file: string): string {
  const state = JSON.parse(readFileSync(file, "utf8")) as {
    cookies: { name: string; value: string }[];
  };
  const cookie = state.cookies.find((c) => c.name === "outing_at");
  if (!cookie) throw new Error(`${file} has no access token`);
  return cookie.value;
}

const studentToken = (): string => tokenFrom(STUDENT_STATE);
const adminToken = (): string => tokenFrom(ADMIN_STATE);

/** Open a gate's kiosk in a fresh, signed-out browser and return the code it shows. */
async function openKiosk(browser: Browser, token: string): Promise<{ page: Page; qr: string }> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const first = page.waitForResponse((r) => r.url().endsWith("/kiosk/qr") && r.ok());
  await page.goto(`/kiosk#k=${token}`);
  const { qr } = (await (await first).json()) as { qr: string };
  return { page, qr };
}

/** The office header's actions, by role and accessible name. */
const HEADER_ACTIONS = [
  ["button", "Take the tour again"],
  ["link", "My app"],
  ["button", "Sign out"],
] as const;

/** The office header's name link and every action sit on one row (vertical centres within a
 * few px), each a 44 px tall target that ends on the screen, and the page never scrolls sideways. */
async function expectOneTitleRow(page: Page, width: number): Promise<void> {
  const header = page.getByRole("banner");
  const name = (await header.getByRole("link", { name: /^Lumiback/ }).boundingBox())!;
  const middle = name.y + name.height / 2;
  for (const [role, label] of HEADER_ACTIONS) {
    const box = (await header.getByRole(role, { name: label, exact: true }).boundingBox())!;
    const where = `${label} at ${width} px: ${JSON.stringify(box)}, name ${JSON.stringify(name)}`;
    expect(Math.abs(box.y + box.height / 2 - middle), `${where} (same row)`).toBeLessThanOrEqual(4);
    expect(box.height, `${where} (44 px tall)`).toBeGreaterThanOrEqual(44);
    expect(box.width, `${where} (24 px wide)`).toBeGreaterThanOrEqual(24);
    expect(box.x + box.width, `${where} (on screen)`).toBeLessThanOrEqual(width);
  }
  expect(name.x, "the name starts on the screen").toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

/** WCAG 1.4.12 text spacing (the letter and word spacing a reader's stylesheet may force). */
const TEXT_SPACING =
  "* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; }";

/** With wider text the title row may wrap, but every action stays a whole 44 px target on the
 * screen and the page never scrolls sideways (WCAG 1.4.10 and 1.4.12). */
async function expectHeaderFitsWithTextSpacing(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/admin");
  await page.addStyleTag({ content: TEXT_SPACING });
  const header = page.getByRole("banner");
  const name = (await header.getByRole("link", { name: /^Lumiback/ }).boundingBox())!;
  expect(name.x, "the name starts on the screen").toBeGreaterThanOrEqual(0);
  expect(name.x + name.width, "the name ends on the screen").toBeLessThanOrEqual(width);
  for (const [role, label] of HEADER_ACTIONS) {
    const box = (await header.getByRole(role, { name: label, exact: true }).boundingBox())!;
    const where = `${label} at ${width} px with text spacing: ${JSON.stringify(box)}`;
    expect(box.x, `${where} (starts on screen)`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${where} (ends on screen)`).toBeLessThanOrEqual(width);
    expect(box.height, `${where} (44 px tall)`).toBeGreaterThanOrEqual(44);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    "the page doesn't scroll sideways",
  ).toBeLessThanOrEqual(width);
}

async function makeSureStudentIsIn(request: APIRequestContext, token: string): Promise<void> {
  await request.post(`${API}/outings/current/return`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

test.describe("as a student", () => {
  test("the admin area doesn't exist", async ({ page }) => {
    const response = await page.goto("/admin");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  });
});

test.describe("gate kiosk", () => {
  test("shows a rotating code, and keeps its token off the address bar", async ({ browser }) => {
    const { page, qr } = await openKiosk(browser, KIOSK_TOKEN);
    const errors = watchForErrors(page);
    expect(qr).toMatch(/\/g\/[0-9a-f-]{36}\.\d+\.[0-9A-Z]{10}$/);
    await expect(page.getByRole("heading", { name: "North Gate" })).toBeVisible();
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    expect(page.url()).not.toContain("#k=");

    await page.reload(); // remembered on the tablet
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    expect(errors).toEqual([]);
    await page.context().close();
  });

  test("with reduced motion the countdown still tells the time left", async ({ browser }) => {
    // redesign.md section 3: the animation is off, so the seconds show as text and the bar is
    // drawn from them instead of standing frozen at full.
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    const seconds = page.getByTestId("kiosk-seconds");
    await expect(seconds).toBeVisible();
    await expect(seconds).toHaveText(/^\d+ s$/);
    await expect(seconds).toHaveAccessibleName(/^New code in \d+ seconds?$/);
    // Only one of the two is shown, so a screen reader hears the time once.
    await expect(page.getByRole("img", { name: /^New code in/ })).toHaveCount(1);
    const scale = () =>
      page
        .locator(".kiosk-countdown")
        .evaluate((bar) => new DOMMatrix(getComputedStyle(bar).transform).a);
    const count = async () => Number((await seconds.textContent())!.split(" ")[0]);
    const first = await count();
    // The text counts down, and the bar, drawn from it, drains instead of standing full.
    await expect.poll(count, { timeout: 5_000 }).toBeLessThan(first);
    await expect.poll(scale, { timeout: 5_000 }).toBeLessThan(1);
    await context.close();
  });

  test("a garbled answer leaves it polling, so the code comes back", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    let garble = false; // set once a code shows (dev mode's double effect also asks at start)
    let asked = 0;
    await page.route("**/kiosk/qr", async (route) => {
      asked += 1;
      if (garble) {
        garble = false;
        // A proxy error page answered 200 (a captive portal, a gateway): not the code's JSON.
        await route.fulfill({ status: 200, contentType: "text/html", body: "<html>Bad gateway" });
      } else {
        await route.continue();
      }
    });
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    garble = true;
    const before = asked;
    // The scheduled refresh gets the garbled answer; the loop must still ask again after it.
    await expect.poll(() => asked, { timeout: 40_000 }).toBeGreaterThanOrEqual(before + 2);
    await context.close();
  });

  test("coming back to the tab mid-request never starts a second polling loop", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    let asked = 0;
    let hold = false; // set once a code shows (dev mode's double effect also asks at start)
    let heldAt = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/kiosk/qr", async (route) => {
      asked += 1;
      if (hold) {
        if (!heldAt) heldAt = asked;
        await held; // the scheduled refresh is still on its way...
      }
      await route.continue();
    });
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    hold = true;
    await expect.poll(() => heldAt, { timeout: 25_000 }).toBeGreaterThan(0);
    // ...when the tablet's screen comes back on.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1_000); // a second loop would ask at once
    expect(asked).toBe(heldAt);
    release();
    await context.close();
  });

  test("a code with an unreadable refresh time doesn't make it ask nonstop", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    let asked = 0;
    await page.route("**/kiosk/qr", async (route) => {
      asked += 1;
      const response = await route.fetch();
      const code = (await response.json()) as Record<string, unknown>;
      // Security audit run-15: a bad time would make the next poll's wait NaN, i.e. 0 ms.
      await route.fulfill({ response, json: { ...code, refresh_at: "soon" } });
    });
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("img", { name: "Gate code for North Gate" })).toBeVisible();
    const before = asked;
    await page.waitForTimeout(3_000); // a sane loop waits at least 2 s between asks
    expect(asked - before).toBeLessThanOrEqual(1);
    await context.close();
  });

  test("offline with no code, it tells students how to check out instead", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.route("**/kiosk/qr", (route) => route.abort("internetdisconnected"));
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("heading", { name: /^Reconnecting/ })).toBeVisible();
    await expect(
      page.getByText(
        "Can't scan right now? Check out or back in on the Lumiback app or on lumiback.abhinesh.codes.",
      ),
    ).toBeVisible();
    await expect(page.getByText(/Check the tablet's Wi-Fi/)).toBeVisible();
    await context.close();
  });

  test("turned away (429), it says so instead of keeping a code that has expired", async ({
    browser,
  }) => {
    // Audit run-20: a 429 kept the last code on screen, looking live, after the server had
    // stopped taking it. It now counts as offline: a code only while it still works.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.route("**/kiosk/qr", (route) =>
      route.fulfill({ status: 429, json: { detail: "Too many requests" } }),
    );
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    await expect(page.getByRole("heading", { name: /^Reconnecting/ })).toBeVisible();
    await expect(page.getByRole("img", { name: /^Gate code/ })).toHaveCount(0);
    await context.close();
  });

  test("a code kept up while offline goes the moment it expires, not at the next try", async ({
    browser,
  }) => {
    // Review 2026-12-10: the code was only checked when a try failed, so with tries 15 s apart
    // it could stay up for up to 15 s after the server stopped taking it.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.clock.install();
    let turnAway = false;
    await page.route("**/kiosk/qr", async (route) => {
      if (turnAway) return route.fulfill({ status: 429, json: { detail: "Too many requests" } });
      const response = await route.fetch();
      const code = (await response.json()) as Record<string, unknown>;
      turnAway = true; // every later try is turned away
      // Rolls over in 1 s, so the tablet may keep it up for 41 s (STILL_VALID_FOR_MS).
      const refreshAt = new Date(Date.now() + 1_000).toISOString();
      await route.fulfill({ response, json: { ...code, refresh_at: refreshAt } });
    });
    const refused = () => page.waitForResponse((r) => r.url().endsWith("/kiosk/qr"));
    await page.goto(`/kiosk#k=${KIOSK_TOKEN}`);
    const code = page.getByRole("img", { name: "Gate code for North Gate" });
    await expect(code).toBeVisible();
    // Tries at about 2 s, 17 s and 32 s are turned away while the code still works...
    for (const ms of [2_500, 15_000, 15_000]) {
      const answer = refused();
      await page.clock.runFor(ms);
      await answer;
    }
    await expect(code).toBeVisible();
    // ...and at 42 s, before the next try at 47 s, it has expired: offline, no code.
    await page.clock.runFor(10_000);
    await expect(page.getByRole("heading", { name: /^Reconnecting/ })).toBeVisible();
    await expect(code).toHaveCount(0);
    await context.close();
  });

  test("without a kiosk link it explains how to set up", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    await page.goto("/kiosk");
    await expect(page.getByRole("heading", { name: "Set up this gate tablet" })).toBeVisible();
    await expect(page.getByLabel("Time now")).toHaveText(/^\d{1,2}:\d{2} [AP]M$/);
    // A pairing code nobody made is refused, and the tablet stays unpaired. (A right code would
    // replace the seeded gate's kiosk token, which the other kiosk tests use.)
    const pair = page.getByRole("form", { name: "Pair this tablet" });
    await pair.getByLabel("Pairing code").fill("ZZZZ-ZZZZ");
    await pair.getByRole("button", { name: "Pair this tablet" }).click();
    await expect(pair.getByRole("alert")).toHaveText(
      "That code didn't work. Make a new one on Admin, Gates, and try again.",
    );
    await expect(page.getByRole("heading", { name: "Set up this gate tablet" })).toBeVisible();
    await context.close();
  });

  test("the server never renders the clock, so hydration can't disagree", async ({ request }) => {
    const html = await (await request.get("/kiosk")).text();
    expect(html).toContain('aria-label="Time now"');
    expect(html).not.toMatch(/aria-label="Time now"[^>]*>\s*\d/); // filled in after mount
  });

  test("a phone camera that opens the code gets pointed to the app", async ({ page }) => {
    await page.goto("/g/00000000-0000-4000-8000-000000000000.1.ABCDEFGHIJ");
    await expect(
      page.getByRole("heading", { name: "Scan this in the Lumiback app" }),
    ).toBeVisible();
  });
});

/** Turn the e2e default rules into weekend/holiday rules (form + approval, up to 3 h) and back. */
async function formDay(request: APIRequestContext, on: boolean): Promise<void> {
  const admin = { Authorization: `Bearer ${adminToken()}` };
  const sets = (await (await request.get(`${API}/admin/rule-sets`, { headers: admin })).json()) as {
    id: string;
    name: string;
    days: Record<string, unknown>[];
  }[];
  const rules = sets[0]!;
  const days = rules.days.map((d) => ({ ...d, needs_form: on, max_minutes: on ? 180 : null }));
  const r = await request.put(`${API}/admin/rule-sets/${rules.id}`, {
    headers: admin,
    data: { name: rules.name, days },
  });
  expect(r.ok()).toBe(true);
}

test.describe("as a student on a form day", () => {
  test("ask for today's outing, see it waiting, cancel it", async ({ page, request }) => {
    await makeSureStudentIsIn(request, studentToken());
    await formDay(request, true);
    try {
      await page.goto("/home");
      await expect(
        page.getByText("Needs the hostel office's OK first.", { exact: false }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Check out" })).toHaveCount(0); // approval first
      const form = page.getByRole("form", { name: "Ask for today's outing" });
      await form.getByLabel("Where and why").fill("Shopping at Pacific Mall");
      // Late in the day only "Up to 3 h" is left (shorter choices end past the window), so
      // take whichever choice is offered instead of a fixed "1 h".
      await form.getByRole("radio").first().check();
      await form.getByLabel("Your phone number").fill("98765 43210");
      await form.getByLabel("Emergency contact").fill("Sunita Sharma");
      await form.getByLabel("Relation").fill("Mother");
      await form.getByLabel("Their phone").fill("12345");
      await form.getByRole("button", { name: "Send for approval" }).click();
      await expect(form.getByRole("alert")).toContainText("10-digit Indian mobile number");
      await form.getByLabel("Their phone").fill("91234 56789");
      await form.getByRole("button", { name: "Send for approval" }).click();
      const waiting = page.getByRole("status").filter({ hasText: "Waiting for approval." });
      await expect(waiting).toContainText("Shopping at Pacific Mall");
      await waiting.getByRole("button", { name: "Cancel request" }).click();
      await expect(page.getByRole("form", { name: "Ask for today's outing" })).toBeVisible();
    } finally {
      await formDay(request, false);
    }
  });
});

test.describe("as an admin", () => {
  test.use({ storageState: ADMIN_STATE });

  test("a tap-out at the gate shows up verified in the register and scan log", async ({
    page,
    browser,
    request,
  }) => {
    const token = studentToken();
    await makeSureStudentIsIn(request, token);
    const kiosk = await openKiosk(browser, KIOSK_TOKEN);
    const due = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const scan = await request.post(`${API}/gates/scan`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        qr: kiosk.qr,
        lat: CAMPUS.latitude,
        lng: CAMPUS.longitude,
        accuracy_m: 10,
        expected_return_at: due,
        destination: "Rajpur Road",
      },
    });
    expect(scan.status(), await scan.text()).toBe(200);
    await kiosk.page.context().close();

    await page.goto("/admin");
    const row = page.getByRole("row", { name: /Riya Sharma/ });
    await expect(row).toContainText("Verified at North Gate");
    await expect(row).toContainText("to Rajpur Road");

    await page.getByRole("link", { name: "Scans" }).click();
    await expect(
      page.getByRole("listitem").filter({ hasText: "Riya Sharma" }).first(),
    ).toContainText("Accepted");
    await makeSureStudentIsIn(request, token);
  });

  test("add a gate, open its kiosk link, switch it off", async ({ page, browser }) => {
    await page.goto("/admin/gates");
    const form = page.getByRole("form", { name: "Add a gate" });
    await form.getByLabel("Name").fill("South Gate");
    await form.getByLabel("Latitude").fill("30.2669");
    await form.getByLabel("Longitude").fill("77.9961");
    await form.getByRole("button", { name: "Add gate" }).click();
    const status = page.getByRole("status").filter({ hasText: "Kiosk link for South Gate" });
    const link = await status.locator("code").textContent();
    const token = new URL(link ?? "").hash.replace("#k=", "");
    expect(token.length).toBeGreaterThan(30);

    const kiosk = await openKiosk(browser, token);
    await expect(kiosk.page.getByRole("heading", { name: "South Gate" })).toBeVisible();

    const south = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "South Gate" }) });
    await south.getByRole("button", { name: "Switch off" }).click();
    await expect(south).toContainText("Switched off");
    await kiosk.page.reload();
    await expect(
      kiosk.page.getByRole("heading", { name: "South Gate is switched off" }),
    ).toBeVisible();
    // Students at the gate are told another way to check out or back in.
    await expect(
      kiosk.page.getByText(/^Can't scan right now\? Check out or back in on the Lumiback app/),
    ).toBeVisible();
    await kiosk.page.context().close();
  });

  test("pair a gate's tablet with a code: the old kiosk link stops, only the latest shows", async ({
    page,
    browser,
  }) => {
    // A gate of its own: pairing replaces the gate's kiosk token, which other tests rely on.
    await page.goto("/admin/gates");
    const form = page.getByRole("form", { name: "Add a gate" });
    await form.getByLabel("Name").fill("East Gate");
    await form.getByLabel("Latitude").fill("30.2671");
    await form.getByLabel("Longitude").fill("77.9963");
    await form.getByRole("button", { name: "Add gate" }).click();
    const east = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "East Gate" }) });
    const linkPanel = east.getByRole("status").filter({ hasText: "Kiosk link for East Gate" });
    const codePanel = east.getByRole("status").filter({ hasText: "Pairing code for East Gate" });

    page.once("dialog", (dialog) => void dialog.accept());
    await east.getByRole("button", { name: "New kiosk link" }).click();
    const link = await linkPanel.locator("code").textContent();
    const oldToken = new URL(link ?? "").hash.replace("#k=", "");
    expect(oldToken.length).toBeGreaterThan(30);

    // A code replaces the link on screen: only the latest of the two is shown.
    await east.getByRole("button", { name: "Pair a tablet" }).click();
    await expect(codePanel).toBeVisible();
    await expect(linkPanel).toHaveCount(0);
    const code = (await codePanel.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/).textContent()) ?? "";
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    const old = await openKiosk(browser, oldToken);
    await expect(old.page.getByRole("heading", { name: "East Gate" })).toBeVisible();

    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const tablet = await context.newPage();
    await tablet.goto("/kiosk");
    const pair = tablet.getByRole("form", { name: "Pair this tablet" });
    await pair.getByLabel("Pairing code").fill(code);
    await pair.getByRole("button", { name: "Pair this tablet" }).click();
    await expect(tablet.getByRole("heading", { name: "East Gate" })).toBeVisible();
    await tablet.reload(); // the tablet remembers the gate
    await expect(tablet.getByRole("heading", { name: "East Gate" })).toBeVisible();

    await old.page.reload();
    await expect(
      old.page.getByRole("heading", { name: "This kiosk link was replaced" }),
    ).toBeVisible();
    await old.page.context().close();
    await context.close();

    // And a later kiosk link hides the code.
    page.once("dialog", (dialog) => void dialog.accept());
    await east.getByRole("button", { name: "New kiosk link" }).click();
    await expect(linkPanel).toBeVisible();
    await expect(codePanel).toHaveCount(0);
  });

  test("a gate added by mistake can be removed; a used one stays", async ({ page }) => {
    await page.goto("/admin/gates");
    const form = page.getByRole("form", { name: "Add a gate" });
    await form.getByLabel("Name").fill("Spare Gate");
    await form.getByLabel("Latitude").fill("30.2670");
    await form.getByLabel("Longitude").fill("77.9962");
    await form.getByRole("button", { name: "Add gate" }).click();
    const gateCard = (name: string) =>
      page.getByRole("listitem").filter({ has: page.getByRole("heading", { name }) });
    const spare = gateCard("Spare Gate");
    await expect(spare.getByRole("button", { name: "Remove gate" })).toBeVisible();
    // The seeded gate has taken scans (seeded outings), so it can only be switched off.
    const used = gateCard("North Gate");
    await expect(used.getByRole("button", { name: "Remove gate" })).toHaveCount(0);
    await expect(used).toContainText("stays for the records");

    page.once("dialog", (dialog) => void dialog.accept());
    await spare.getByRole("button", { name: "Remove gate" }).click();
    await expect(page.getByRole("heading", { name: "Spare Gate" })).toHaveCount(0);
  });

  test("change how long gate scans are kept", async ({ page }) => {
    await page.goto("/admin/settings");
    const days = page.getByLabel("Keep campus records for (days)");
    await days.fill("90");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.reload();
    await expect(days).toHaveValue("90");
    await days.fill("180");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
  });

  test("outing rules: add a hostel with its warden, mark a holiday", async ({ page }) => {
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/admin/rules");
    await expect(page.getByRole("heading", { name: "Outing rules" })).toBeVisible();
    await expect(page.getByText("Default for students without a hostel")).toBeVisible();

    const hostels = page.getByRole("region", { name: "Hostels" });
    const blank = hostels.locator("form").last();
    await blank.getByLabel("Hostel").fill("Hostel 7");
    await blank.getByLabel("Warden", { exact: true }).fill("Mr. Negi");
    await blank.getByLabel("Warden's phone").fill("98765 00000");
    await blank.getByRole("button", { name: "Add hostel" }).click();
    await expect(hostels.getByText("Added Hostel 7.")).toBeVisible();
    const saved = hostels.locator("form").filter({ has: page.locator('input[value="Hostel 7"]') });
    await expect(saved.getByLabel("Warden's phone")).toHaveValue("+919876500000"); // dialable
    await hostels.getByRole("button", { name: "Remove Hostel 7" }).click();
    await expect(page.locator('input[value="Hostel 7"]')).toHaveCount(0);

    const holidays = page.getByRole("region", { name: "Holidays" });
    const tomorrow = istDate(1);
    await holidays.getByLabel("Date").fill(tomorrow);
    await holidays.getByLabel("Holiday").fill("Founders' Day");
    await holidays.getByRole("button", { name: "Add holiday" }).click();
    await expect(holidays.getByRole("listitem").filter({ hasText: "Founders' Day" })).toBeVisible();
    await holidays
      .getByRole("listitem")
      .filter({ hasText: "Founders' Day" })
      .getByRole("button", { name: /^Remove Founders' Day, / }) // each names its holiday
      .click();
    await expect(holidays.getByText("No upcoming holidays.")).toBeVisible();
  });

  test("rules form: approval reveals its own settings, and the summary says what students see", async ({
    page,
  }) => {
    await page.goto("/admin/rules");
    const sunday = page.getByRole("group", { name: "Sunday" });
    await expect(sunday.getByText("no form needed")).toBeVisible();
    await expect(sunday.getByLabel(/Sunday: maximum hours/)).toHaveCount(0);

    await sunday.getByLabel(/Sunday: needs a form/).check();
    await sunday.getByLabel(/Sunday: outings from/).fill("10:00");
    await sunday.getByLabel(/Sunday: back by/).fill("20:00");
    await sunday.getByLabel(/Sunday: maximum hours/).fill("3");
    await sunday.getByLabel(/Sunday: no form needed from/).fill("18:00");
    await expect(
      sunday.getByText(
        "10:00 AM–8:00 PM · needs approval · up to 3 h · no form needed from 6:00 PM",
      ),
    ).toBeVisible();
    await page.screenshot({ path: "e2e/shots/after/admin-rules-approval.png", fullPage: true });

    // Times in the wrong order are flagged before saving. Nothing is saved in this test.
    await sunday.getByLabel(/Sunday: back by/).fill("09:00");
    await expect(sunday.getByText("“Back by” must be after “Outings from”")).toBeVisible();
  });

  test("a weekend request: the student asks, an admin approves", async ({ page, request }) => {
    const admin = { Authorization: `Bearer ${adminToken()}` };
    const student = { Authorization: `Bearer ${studentToken()}` };
    await makeSureStudentIsIn(request, studentToken());
    const sets = (await (
      await request.get(`${API}/admin/rule-sets`, { headers: admin })
    ).json()) as {
      id: string;
      name: string;
      days: Record<string, unknown>[];
    }[];
    const rules = sets[0]!;
    const withForm = (needs: boolean) => ({
      name: rules.name,
      days: rules.days.map((d) => ({ ...d, needs_form: needs, max_minutes: needs ? 180 : null })),
    });
    const put = (needs: boolean) =>
      request.put(`${API}/admin/rule-sets/${rules.id}`, { headers: admin, data: withForm(needs) });
    expect((await put(true)).ok()).toBe(true);
    try {
      const sent = await request.post(`${API}/outings/request`, {
        headers: student,
        data: {
          purpose: "Shopping at Pacific Mall",
          phone: "9876543210",
          emergency_name: "Sunita Sharma",
          emergency_relation: "Mother",
          emergency_phone: "9123456789",
        },
      });
      expect(sent.status(), await sent.text()).toBe(201);

      await page.goto("/admin");
      await page.getByRole("link", { name: "1 outing request to decide" }).click();
      // The newest request (earlier tests may have left a cancelled one from the same student).
      const waiting = page
        .getByRole("article")
        .filter({ hasText: "Riya Sharma" })
        .filter({ hasText: "Waiting for you" });
      // Pin it: once decided it no longer says "Waiting for you".
      const id = await waiting.getAttribute("aria-labelledby");
      const card = page.locator(`article[aria-labelledby="${id}"]`);
      await expect(card).toContainText("Shopping at Pacific Mall");
      await expect(card.getByRole("link", { name: "+91 91234 56789" })).toHaveAttribute(
        "href",
        "tel:+919123456789",
      );
      await page.screenshot({ path: "e2e/shots/after/admin-request-pending.png", fullPage: true });
      await card.getByRole("button", { name: "Decline" }).click();
      await expect(card.getByRole("alert")).toHaveText("Say why, so the student knows what to do.");
      await card.getByRole("button", { name: "Approve" }).click();
      await expect(card).toContainText("Approved by Asha Rawat");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: "e2e/shots/after/admin-request-approved-mobile.png",
        fullPage: true,
      });
    } finally {
      await put(false);
    }
  });

  test("People lists every hostel's students before any search, like the app", async ({ page }) => {
    // A student of its own in Hostel 3 (the plain e2e seed has none with a hostel).
    const id = `28${String(Date.now()).slice(-8)}`;
    const name = `Kavya ${id.slice(-4)}`;
    await page.goto("/admin/people");
    await page.getByRole("button", { name: "Add a person" }).click();
    const add = page.getByRole("dialog", { name: "Add a person" });
    await add.getByLabel("Name", { exact: true }).fill(name);
    await add.getByLabel("Student ID", { exact: true }).fill(id);
    await add.getByLabel("Hostel (optional)").selectOption({ label: "Hostel 3" });
    await add.getByRole("button", { name: "Add and email link" }).click();
    await expect(add).toBeHidden();

    // No search typed: they're listed, with their role controls.
    await page.goto("/admin/people");
    const row = page.getByRole("listitem").filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Hostel 3");
    await expect(row.getByText("Warden", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: "All students" }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("make someone a hostel's warden, then a student again", async ({ page }) => {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await page.goto("/admin/people?q=riya");
    const riya = page.getByRole("listitem").filter({ hasText: "Riya Sharma" });
    // Nothing changed yet: nothing to save.
    await expect(riya.getByRole("button", { name: "Save role" })).toHaveCount(0);

    // A click before the page has hydrated is undone by React (the radios are controlled), and
    // a cold dev server hydrates late: click again until the choice holds.
    await expect(async () => {
      await riya.getByText("Warden", { exact: true }).click();
      await expect(riya.getByRole("radio", { name: "Warden", exact: true })).toBeChecked({
        timeout: 1_000,
      });
    }).toPass();
    await riya.getByRole("checkbox", { name: "Hostel 3" }).check();
    await riya.getByRole("button", { name: "Save role" }).click();
    await expect(riya).toContainText("Now a warden.");
    await expect(riya).toContainText("Warden of Hostel 3");
    expect(asked.at(-1)).toContain("Make Riya Sharma the warden of Hostel 3?");

    await riya.getByText("Student", { exact: true }).click();
    await riya.getByRole("button", { name: "Save role" }).click();
    await expect(riya).toContainText("Now a student.");
    await expect(riya).not.toContainText("Warden of");
  });

  test("download the register as CSV", async ({ page }) => {
    await page.goto("/admin");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^outings-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const text = readFileSync(await file.path(), "utf8");
    // A byte order mark first, so Excel reads names in any script; then plain column names.
    expect(text.codePointAt(0)).toBe(0xfeff);
    expect(text.split("\n")[0]).toContain(
      "Student,Roll number,Hostel,Email,Destination,Left (IST)",
    );
  });

  test("a refused register download comes back to the form with the reason", async ({ page }) => {
    await page.goto("/admin/export?from=2026-01-01&to=2026-06-30");
    await expect(page).toHaveURL(/\/admin\?export_error=range&from=2026-01-01&to=2026-06-30/);
    const form = page.getByRole("region", { name: "Download the register" });
    await expect(form.getByRole("alert")).toHaveText(/at most 92 days/);
    await expect(form.getByLabel("From")).toHaveValue("2026-01-01"); // the dates are kept
  });

  test("requests: look up an earlier day, then back to today", async ({ page }) => {
    await page.goto("/admin/requests");
    const yesterday = istDate(-1);
    await page.getByLabel("Show another day").fill(yesterday);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`day=${yesterday}`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Outing requests, ");
    await page.getByRole("link", { name: "Back to today" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Outing requests");
  });

  // Owner, 2026-11-26: on a phone the sections are one row that scrolls sideways inside itself
  // (three wrapped rows took ~170 px above every page), with the current one scrolled into view.
  for (const width of [320, 390]) {
    test(`office nav is one sideways row at ${width} px, current section in view`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/admin/settings");
      const nav = page.getByRole("navigation", { name: "Hostel office" });
      const list = nav.getByRole("list");
      await expect(list).toHaveAttribute("data-scrolled", "true");
      const box = (await list.boundingBox())!;
      const current = (await nav.locator('[aria-current="page"]').boundingBox())!;
      // One row: the 48 px tabs (plus the list's padding) never stack into a second row.
      expect(current.height).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeLessThan(current.height * 2);
      // The list scrolls itself; the page never does.
      expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);
      // Settings is near the end of an admin's list, so it only shows if the row scrolled to it.
      expect(current.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(current.x + current.width).toBeLessThanOrEqual(box.x + box.width + 1);
    });
  }

  test("office nav wraps on a wide screen, every section in view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    const list = page.getByRole("navigation", { name: "Hostel office" }).getByRole("list");
    expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  });

  // Staff get a fourth link (their office) in the app header; at 320 px it must not push the
  // page sideways (it used to end at x=387).
  test("the app header fits a 320 px screen with the office link", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/account");
    const main = page.getByRole("navigation", { name: "Main" });
    await expect(main.getByRole("link")).toHaveCount(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    const box = (await main.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  });

  // The row scrolls inside itself, so a tab the keyboard reaches must be scrolled fully into
  // view (the browser leaves a half-visible one where it is) and its focus ring, which the
  // scroller would clip, must have room all round.
  test("office nav at 390 px: tabbing to a section shows it whole, with its focus ring", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/admin");
    const nav = page.getByRole("navigation", { name: "Hostel office" });
    await expect(nav.getByRole("list")).toHaveAttribute("data-scrolled", "true");
    const links = await nav.getByRole("link").count();
    expect(links).toBeGreaterThan(8);
    // The tab key reaches the nav after the header's own links.
    for (let i = 0; i < 12 && !(await nav.locator("a:focus").count()); i++) {
      await page.keyboard.press("Tab");
    }
    const RING = 6; // outline width + offset (globals.css :focus-visible)
    const measure = () =>
      page.evaluate(() => {
        const a = document.activeElement as HTMLElement;
        const list = a.closest("ul")!;
        const ul = list.getBoundingClientRect();
        const r = a.getBoundingClientRect();
        // An edge that fades (hides more tabs) must not dim the link's ring either.
        const fade = (name: string) => parseFloat(list.style.getPropertyValue(name)) || 0;
        return {
          label: a.textContent,
          left: r.left - ul.left - fade("--fade-start"),
          right: ul.right - r.right - fade("--fade-end"),
          top: r.top - ul.top,
          bottom: ul.bottom - r.bottom,
          inViewport: r.left >= 0 && r.right <= window.innerWidth,
        };
      });
    for (let i = 0; i < links; i++) {
      // The row settles within a frame of the Tab (the browser's own focus scroll, then the
      // nav's): wait for every side to have room, then check each with its own message.
      await expect
        .poll(async () => {
          const b = await measure();
          return b.inViewport && Math.min(b.left, b.right, b.top, b.bottom) >= RING - 0.01;
        })
        .toBe(true)
        .catch(() => undefined);
      const box = await measure();
      const where = `${i}: ${box.label}`;
      expect(box.inViewport, `${where} is in the viewport`).toBe(true);
      for (const side of ["left", "right", "top", "bottom"] as const) {
        expect(box[side], `${where} has room for the focus ring (${side})`).toBeGreaterThanOrEqual(
          RING - 0.01,
        );
      }
      if (i < links - 1) await page.keyboard.press("Tab");
    }
  });

  // Firefox makes a scrolling box a tab stop of its own, even with links inside; the row's
  // edge mask hid its focus ring, so Tab seemed to vanish for a press (cross-engine check,
  // 2026-11-26). Tab goes from the header's last action straight to the first section.
  test("office nav at 390 px: Tab goes from Sign out straight to the first section", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/admin");
    const nav = page.getByRole("navigation", { name: "Hostel office" });
    await expect(nav.getByRole("list")).toHaveAttribute("data-scrolled", "true");
    await page.getByRole("button", { name: "Sign out" }).focus();
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name: "Register" })).toBeFocused();
  });

  // At 390 px the first view ends with a whole tab and only a few pixels of the next, which
  // doesn't read as "more this way" (screenshot review, 2026-11-26). Each edge that hides tabs
  // fades out instead, so the cut is always visible; the fade goes once the row is scrolled
  // to that end, and the wide layout, which wraps, never has one.
  test("office nav fades the edge that hides more sections, on a phone only", async ({ page }) => {
    const fade = (list: Locator) =>
      list.evaluate((el) => ({
        start: el.style.getPropertyValue("--fade-start"),
        end: el.style.getPropertyValue("--fade-end"),
        mask: getComputedStyle(el).maskImage,
      }));
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/admin");
    const list = page.getByRole("navigation", { name: "Hostel office" }).getByRole("list");
    await expect(list).toHaveAttribute("data-scrolled", "true");
    // Register is current: nothing hidden before it, tabs hidden after.
    expect(await fade(list)).toMatchObject({ start: "0px", end: "32px" });
    expect((await fade(list)).mask).toContain("linear-gradient");

    await list.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect.poll(() => fade(list).then((f) => [f.start, f.end])).toEqual(["32px", "0px"]);

    await list.evaluate((el) => el.scrollTo({ left: 200 }));
    await expect.poll(() => fade(list).then((f) => [f.start, f.end])).toEqual(["32px", "32px"]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => fade(list).then((f) => f.mask)).toBe("none");
  });

  // Owner, 2026-11-26: on a phone Tour, My app and Sign out wrapped under the name, a whole
  // extra row above every page. They share the name's row at every width from 320 px.
  for (const width of [320, 360, 390]) {
    test(`office header: the name and every action share one row at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/admin");
      await expectOneTitleRow(page, width);
      // The signed-in name only shows from sm up (it has no room on a phone).
      await expect(page.getByRole("banner").getByText("Asha Rawat")).toBeHidden();
    });
  }

  test("office header at 1440 px: one row, with the signed-in name", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    await expectOneTitleRow(page, 1440);
    const name = page.getByRole("banner").getByText("Asha Rawat");
    await expect(name).toBeVisible();
    const signOut = (await page.getByRole("button", { name: "Sign out" }).boundingBox())!;
    const box = (await name.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - (signOut.y + signOut.height / 2))).toBeLessThan(4);
  });

  // The one-row header has little slack at 320 px: wider text (text spacing, text-only zoom, a
  // bigger default font) must wrap the actions under the name, never push Sign out off screen.
  for (const width of [320, 360]) {
    test(`office header at ${width} px with text spacing: wraps, never overflows`, async ({
      page,
    }) => {
      await expectHeaderFitsWithTextSpacing(page, width);
    });
  }
});

test.describe("as a warden", () => {
  test.use({ storageState: WARDEN_STATE });

  test("sees the daily pages and their hostel, not campus setup", async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto("/admin");
    const nav = page.getByRole("navigation", { name: "Hostel office" });
    // People: their own hostels' students (account controls), not roles or adding people.
    for (const name of ["Register", "Requests", "Escalations", "Scans", "My hostel", "People"]) {
      await expect(nav.getByRole("link", { name })).toBeVisible();
    }
    for (const name of ["Gates", "Rules", "Settings"]) {
      await expect(nav.getByRole("link", { name })).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    for (const path of [
      "/admin/gates",
      "/admin/rules",
      "/admin/people/import",
      "/admin/settings",
    ]) {
      expect((await page.goto(path))?.status(), path).toBe(404);
    }
  });

  test("updates their hostel's warden contact", async ({ page }) => {
    await page.goto("/admin/hostel");
    const form = page.getByRole("form", { name: "Hostel 3" });
    await form.getByLabel("Warden's phone").fill("98765 00033");
    await form.getByRole("button", { name: "Save contact" }).click();
    await expect(form).toContainText("Saved.");
    await page.reload();
    await expect(
      page.getByRole("form", { name: "Hostel 3" }).getByLabel("Warden's phone"),
    ).toHaveValue("+919876500033");
  });

  test("office header: the name and every action share one row at 320 px", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/admin");
    await expectOneTitleRow(page, 320);
  });
});

test.describe("as a head warden", () => {
  test.use({ storageState: HEAD_WARDEN_STATE });

  test("sees every hostel's office, the rules and students, not gates or settings", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto("/admin");
    await expect(page.getByText("Head warden", { exact: true })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Hostel office" });
    for (const name of ["Register", "Requests", "Escalations", "Scans", "Rules", "People"]) {
      await expect(nav.getByRole("link", { name })).toBeVisible();
    }
    for (const name of ["Gates", "Settings", "My hostel"]) {
      await expect(nav.getByRole("link", { name })).toHaveCount(0);
    }
    await nav.getByRole("link", { name: "Rules" }).click();
    await expect(page.getByRole("heading", { name: "Outing rules" })).toBeVisible();
    expect(errors).toEqual([]);
    for (const path of ["/admin/gates", "/admin/people/import", "/admin/settings"]) {
      expect((await page.goto(path))?.status(), path).toBe(404);
    }
  });

  // "Head warden" is the longest role label the header's name carries; 640 px is where the
  // role moves into a pill beside the name and the signed-in name appears too.
  for (const width of [320, 640]) {
    test(`office header: the name and every action share one row at ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/admin");
      await expectOneTitleRow(page, width);
    });

    test(`office header at ${width} px with text spacing: the longest role still fits`, async ({
      page,
    }) => {
      await expectHeaderFitsWithTextSpacing(page, width);
    });
  }
});

test.describe("as a developer", () => {
  test.use({ storageState: DEVELOPER_STATE });

  // A developer as themselves also has View as, at the end of the section tabs. On a phone it
  // used to wrap onto a row of its own; it stays on the tabs' row, outside their scroller, so
  // its menu (which drops below it) isn't clipped by the row's scrolling or its edge fade.
  for (const width of [320, 390]) {
    test(`office header at ${width} px: View as adds no row, and its menu opens whole`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/admin");
      await expectOneTitleRow(page, width);
      const nav = page.getByRole("navigation", { name: "Hostel office" });
      const list = nav.getByRole("list");
      await expect(list).toHaveAttribute("data-scrolled", "true");
      const button = nav.getByRole("button", { name: "View as" });
      const row = (await list.boundingBox())!;
      const own = (await button.boundingBox())!;
      const middle = own.y + own.height / 2;
      expect(middle, "View as sits on the tabs' row").toBeGreaterThan(row.y);
      expect(middle, "View as sits on the tabs' row").toBeLessThan(row.y + row.height);
      expect(own.x + own.width).toBeLessThanOrEqual(width);
      expect(own.height).toBeGreaterThanOrEqual(44);
      // The tabs still scroll inside their own row, and the page doesn't.
      expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

      await button.click();
      const menu = page.getByRole("menu", { name: "View as" });
      await expect(menu).toHaveAttribute("data-state", "open");
      await expect(menu.getByRole("menuitemradio", { name: "Developer" })).toBeFocused();
      // Measured at rest, after its opening animation (which may hold its last frame).
      await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const box = (await menu.boundingBox())!;
      expect(box.x, "menu starts on the screen").toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, "menu ends on the screen").toBeLessThanOrEqual(width);
      // Nothing clips or covers it: the centre of every item is that item.
      const hits = await menu.getByRole("menuitemradio").evaluateAll((items) =>
        items.map((item) => {
          const r = item.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { label: item.textContent, hit: item.contains(hit) };
        }),
      );
      expect(hits.length).toBe(5);
      for (const h of hits) expect(h.hit, `${h.label} is visible, not clipped`).toBe(true);
      await page.keyboard.press("Escape");
      await expect(button).toBeFocused();
    });
  }

  test("office header at 1440 px: one row, every tab and View as in view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    await expectOneTitleRow(page, 1440);
    const nav = page.getByRole("navigation", { name: "Hostel office" });
    expect(await nav.getByRole("list").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      false,
    );
    await expect(nav.getByRole("button", { name: "View as" })).toBeInViewport({ ratio: 1 });
  });
});
