import { readFileSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, istDate, test, type Browser, type Page, type Route } from "./fixtures";

import { ADMIN_STATE, WARDEN_STATE } from "../playwright.config";
import { FAULT_HEADER } from "../src/lib/test-faults";
import { axeProblems, checkOut, E2E_PASSWORD, signIn, watchForErrors } from "./helpers";

// Multi-day home leave (behind campus_settings.leave_enabled, off by default). The rules and
// their limits are covered by the backend's tests/test_home_leave.py; here: the pages, end to
// end. Booking needs a student with a hostel and an emergency contact, and a second hostel's
// warden: the demo accounts (`e2e_server.py --demo`), so that part runs with E2E_DEMO=1.

/** Seeded by e2e_server.py --demo: in Hostel 3, with an emergency contact. */
const DEMO_STUDENT = { email: "student@geu.ac.in", password: E2E_PASSWORD };
/** Seeded by e2e_server.py --demo: the warden of Hostel 5 only. */
const OTHER_WARDEN = { email: "warden2@geu.ac.in", password: E2E_PASSWORD };

async function contextPage(
  browser: Browser,
  storageState?: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  // browser.newContext() inside a test takes the project's `use` options, the seeded student's
  // session included: a context for someone else starts explicitly signed out.
  const context = await browser.newContext({
    storageState: storageState ?? { cookies: [], origins: [] },
  });
  const page = await context.newPage();
  return { page, close: () => context.close() };
}

/** Ticks or unticks "Let students book home leave" on Settings (an admin), and saves. */
async function setLeave(browser: Browser, on: boolean): Promise<void> {
  const { page, close } = await contextPage(browser, ADMIN_STATE);
  await page.goto("/admin/settings");
  const box = page.getByLabel("Let students book home leave");
  await box.setChecked(on);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Let students book home leave")).toBeChecked({ checked: on });
  await close();
}

test("with leave switched off, students see no booking and the office no Leave section", async ({
  page,
  browser,
}) => {
  const errors = watchForErrors(page);
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
  await expect(page.getByText("Going home for a few nights?")).toHaveCount(0);

  const { page: office, close } = await contextPage(browser, ADMIN_STATE);
  await office.goto("/admin");
  const nav = office.getByRole("navigation", { name: "Hostel office" });
  await expect(nav.getByRole("link", { name: "Register" })).toBeVisible();
  await expect(nav.getByRole("link", { name: /^Leave/ })).toHaveCount(0);
  await expect(office.getByRole("link", { name: "On leave" })).toHaveCount(0);
  await office.goto("/admin/leave");
  await expect(office.getByRole("heading", { name: /not found/i })).toBeVisible();
  await close();
  expect(errors).toEqual([]);
});

test("with leave switched off, a student who is out never hears about home leave", async ({
  page,
}) => {
  await checkOut(page, "Rajpur Road");
  // Were the out view to read /leave here, the read would fail (src/lib/test-faults.ts).
  const fail = (route: Route): Promise<void> =>
    route.continue({ headers: { ...route.request().headers(), [FAULT_HEADER]: "/leave" } });
  const site = (url: URL): boolean => url.origin === "http://localhost:3000";
  await page.route(site, fail);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Rajpur Road" })).toBeVisible();
  await expect(page.getByText(/Couldn't load your home leave/)).toHaveCount(0);
  await page.unroute(site, fail);
  await page.getByRole("button", { name: "I'm back" }).click();
  await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
});

test.describe("booking and deciding home leave", () => {
  test.skip(!process.env.E2E_DEMO, "needs the demo accounts: E2E_DEMO=1");
  test.describe.configure({ mode: "serial", timeout: 90_000 });

  let student: { page: Page; close: () => Promise<void> };

  test.beforeAll(async ({ browser }) => {
    await setLeave(browser, true);
    student = await contextPage(browser);
    await signIn(student.page, DEMO_STUDENT);
  });

  test.afterAll(async ({ browser }) => {
    // Leave the student with nothing booked, and leave switched off for the other specs.
    await student.page.goto("/home");
    const cancel = student.page.getByRole("button", { name: /^Cancel leave/ });
    if (await cancel.isVisible()) {
      await cancel.click();
      await expect(student.page.getByText("Going home for a few nights?")).toBeVisible();
    }
    await student.close();
    await setLeave(browser, false);
  });

  test("a student books, the hostel's warden approves, and the student sees it", async ({
    browser,
  }) => {
    const page = student.page;
    const errors = watchForErrors(page);
    await page.goto("/home");
    await page.getByText("Going home for a few nights?").click();
    // Their contact is shown read-only, with a way to change it.
    await expect(page.getByText("Demo Parent (Parent)")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit in Account" })).toBeVisible();

    await page.getByLabel("Leaving on").fill(istDate(1));
    await page.getByLabel("Nights away").selectOption("2");
    await page.getByLabel("Going to").fill("Home, Lucknow");
    // The declaration is required: the browser refuses the form without it.
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect(page.getByRole("heading", { name: /waiting for approval/ })).toHaveCount(0);
    await page.getByLabel("My parent or guardian knows I'm going home").check();
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect(
      page.getByRole("heading", { name: "Home leave: waiting for approval" }),
    ).toBeVisible();

    const { page: warden, close } = await contextPage(browser, WARDEN_STATE);
    const wardenErrors = watchForErrors(warden);
    await warden.goto("/admin");
    const nav = warden.getByRole("navigation", { name: "Hostel office" });
    await expect(nav.getByRole("link", { name: "Leave, 1 waiting" })).toBeVisible();
    await expect(
      warden.getByRole("link", { name: /1 home leave request to decide/ }),
    ).toBeVisible();

    await warden.goto("/admin/leave");
    const card = warden.getByRole("article").filter({ hasText: "Demo Student" });
    await expect(card.getByText("Waiting", { exact: true })).toBeVisible();
    await expect(card.getByText("Home, Lucknow")).toBeVisible();
    await expect(card.getByRole("link", { name: /\+91 90000 00199/ })).toHaveAttribute(
      "href",
      /^tel:/,
    );
    // Declining needs a note for the student.
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card.getByRole("alert")).toHaveText("Say why, so the student knows what to do.");
    await card.getByLabel("I called their parent or guardian (optional)").check();
    await card.getByRole("button", { name: "Approve" }).click();
    await expect(warden.getByText(/No leave waiting for a decision/)).toBeVisible();

    await warden.goto("/admin/leave?view=booked");
    const booked = warden.getByRole("article").filter({ hasText: "Demo Student" });
    await expect(booked.getByText("Booked", { exact: true })).toBeVisible();
    await expect(booked.getByText(/after calling their parent or guardian/)).toBeVisible();
    await expect(booked.getByRole("button", { name: /Change return day/ })).toBeVisible();

    const axe = await new AxeBuilder({ page: warden }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await close();
    expect(wardenErrors).toEqual([]);

    await page.goto("/home");
    await expect(page.getByRole("heading", { name: "Home leave approved" })).toBeVisible();
    // Tomorrow's leave: not one of its days yet, so only the gate (or Cancel) for now.
    await expect(page.getByRole("button", { name: "I've left for home" })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("home leave is not a Register filter: the Register points to the Leave page", async ({
    browser,
  }) => {
    const { page, close } = await contextPage(browser, WARDEN_STATE);
    const errors = watchForErrors(page);
    await page.goto("/admin");
    const filter = page.getByRole("navigation", { name: "Filter" });
    await expect(filter.getByRole("link", { name: "Everyone out" })).toBeVisible();
    await expect(filter.getByRole("link", { name: "On leave" })).toHaveCount(0);
    await expect(
      page.getByText("Students away on home leave are on the Leave page.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Leave page" })).toHaveAttribute(
      "href",
      "/admin/leave?view=away",
    );
    await expect(page.getByText("Home leave is downloaded from the Leave page.")).toBeVisible();
    // A kept or typed state=leave is just everyone out.
    await page.goto("/admin?state=leave");
    await expect(filter.getByRole("link", { name: "Everyone out" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await close();
    expect(errors).toEqual([]);
  });

  test("another hostel's warden sees none of it", async ({ browser }) => {
    const { page, close } = await contextPage(browser);
    await signIn(page, OTHER_WARDEN);
    await page.goto("/admin/leave?view=booked");
    await expect(page.getByRole("heading", { name: "Home leave" })).toBeVisible();
    await expect(page.getByText("No approved leave that hasn't started yet.")).toBeVisible();
    await expect(page.getByText("Demo Student")).toHaveCount(0);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await close();
  });

  test("out on an ordinary outing, the student still sees the approved leave and can cancel it", async () => {
    const page = student.page;
    const errors = watchForErrors(page);
    await checkOut(page, "Paltan Bazaar");
    const panel = page.getByRole("region", { name: "Home leave approved" });
    await expect(panel.getByText(/to Home, Lucknow/)).toBeVisible();
    // Read and cancel only: no starting the leave and no new booking while out.
    await expect(page.getByRole("button", { name: "I've left for home" })).toHaveCount(0);
    await expect(page.getByText("Going home for a few nights?")).toHaveCount(0);
    expect(await axeProblems(page)).toEqual([]);

    await panel.getByRole("button", { name: "Cancel leave" }).click();
    await expect(page.getByRole("heading", { name: "Home leave approved" })).toHaveCount(0);
    // Still out: cancelling the leave leaves the outing alone.
    await expect(page.getByRole("heading", { name: "Paltan Bazaar" })).toBeVisible();
    await page.getByRole("button", { name: "I'm back" }).click();
    await expect(page.getByText("Going home for a few nights?")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("an away leave is on the Leave page, not the Register, and once back it is in the leave register", async ({
    browser,
  }) => {
    // A leave that starts today: booked, approved, and started from Today.
    const page = student.page;
    await page.goto("/home");
    await page.getByText("Going home for a few nights?").click();
    await page.getByLabel("Leaving on").fill(istDate(0));
    await page.getByLabel("Nights away").selectOption("1");
    await page.getByLabel("Going to").fill("Home, Haridwar");
    await page.getByLabel("My parent or guardian knows I'm going home").check();
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect(
      page.getByRole("heading", { name: "Home leave: waiting for approval" }),
    ).toBeVisible();

    const { page: warden, close } = await contextPage(browser, WARDEN_STATE);
    await warden.goto("/admin/leave");
    const card = warden.getByRole("article").filter({ hasText: "Demo Student" });
    await card.getByRole("button", { name: "Approve" }).click();
    await expect(warden.getByText(/No leave waiting for a decision/)).toBeVisible();

    await page.goto("/home");
    await page.getByRole("button", { name: "I've left for home" }).click();
    await expect(page.getByText(/On home leave, back by/)).toBeVisible();

    // Away and not due: not in the Register's Everyone out, only on the Leave page.
    await warden.goto("/admin");
    const whosOut = warden.getByRole("region", { name: "Who's out" });
    await expect(whosOut.getByRole("heading", { name: "Who's out" })).toBeVisible();
    // Any text, linked or not: a row names the student whether or not the name is a link.
    await expect(whosOut.getByText("Demo Student")).toHaveCount(0);

    // The leave carries its outing: when they left and how, and Record return on it.
    await warden.goto("/admin/leave?view=away");
    await expect(card.getByText("Away", { exact: true })).toBeVisible();
    await expect(card.getByText(/^Left /)).toBeVisible();
    await expect(card.getByText("Self-reported")).toBeVisible();
    await expect(card.getByRole("button", { name: /Change return day/ })).toBeVisible();
    expect(await axeProblems(warden)).toEqual([]);
    await card.getByRole("button", { name: /^Record return/ }).click();
    const dialog = warden.getByRole("dialog");
    await dialog.getByLabel("Reason").fill("Seen back at the hostel desk");
    await dialog.getByRole("button", { name: "Record return" }).click();
    await expect(warden.getByText("Nobody is away on home leave.")).toBeVisible();

    // Back: a row of the leave register, and not in the Register's lists.
    await warden.goto("/admin/leave?view=past");
    const register = warden.getByRole("region", { name: "Past home leave" });
    const row = register.getByRole("row").filter({ hasText: "Home, Haridwar" });
    await expect(row.getByRole("link", { name: "Demo Student" })).toBeVisible();
    await expect(row.getByText("Recorded by the office")).toBeVisible();
    await expect(row.getByText("Back", { exact: true })).toBeVisible();
    // A handful of past leaves: one page, no Older leave link.
    await expect(warden.getByRole("link", { name: "Older leave" })).toHaveCount(0);
    expect(await axeProblems(warden)).toEqual([]);

    // A date range with nothing in it, then back to all dates.
    await warden.getByLabel("From", { exact: true }).first().fill("2001-01-01");
    await warden.getByLabel("To", { exact: true }).first().fill("2001-01-31");
    await warden.getByRole("button", { name: "Show" }).click();
    await expect(warden.getByText("No past leave for these filters.")).toBeVisible();
    await warden.getByRole("link", { name: "All dates" }).click();
    await expect(row).toBeVisible();

    // The leave register downloads as a spreadsheet.
    await warden.goto(`/admin/leave?view=past&from=${istDate(-1)}&to=${istDate(0)}`);
    const download = warden.waitForEvent("download");
    await warden
      .getByRole("region", { name: "Download the leave register" })
      .getByRole("button", { name: "Download CSV" })
      .click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^home-leave-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const text = readFileSync(await file.path(), "utf8");
    expect(text.codePointAt(0)).toBe(0xfeff);
    expect(text.split("\n")[0]).toContain("Student,Roll number,Hostel,Email,Destination,Start day");
    expect(text).toContain("Home, Haridwar");
    await close();

    await page.goto("/home");
    await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
  });

  test("a leave booked before leave is switched off stays reachable for the student and the office", async ({
    browser,
  }) => {
    const page = student.page;
    const errors = watchForErrors(page);
    await page.goto("/home");
    await page.getByText("Going home for a few nights?").click();
    await page.getByLabel("Leaving on").fill(istDate(3));
    await page.getByLabel("Going to").fill("Home, Mussoorie");
    await page.getByLabel("My parent or guardian knows I'm going home").check();
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect(
      page.getByRole("heading", { name: "Home leave: waiting for approval" }),
    ).toBeVisible();

    await setLeave(browser, false);
    try {
      // Off stops new bookings only: the waiting leave still shows, with no booking form.
      await page.goto("/home");
      await expect(
        page.getByRole("heading", { name: "Home leave: waiting for approval" }),
      ).toBeVisible();
      await expect(page.getByText("Going home for a few nights?")).toHaveCount(0);

      const { page: office, close } = await contextPage(browser, ADMIN_STATE);
      const nav = office.getByRole("navigation", { name: "Hostel office" });
      await office.goto("/admin/leave");
      await expect(nav.getByRole("link", { name: /^Leave/ })).toBeVisible();
      const card = office.getByRole("article").filter({ hasText: "Home, Mussoorie" });
      await card.getByRole("button", { name: "Approve" }).click();
      await expect(office.getByText(/No leave waiting for a decision/)).toBeVisible();

      await page.goto("/home");
      await expect(page.getByRole("heading", { name: "Home leave approved" })).toBeVisible();
      await page.getByRole("button", { name: "Cancel leave" }).click();
      await expect(page.getByRole("heading", { name: "Home leave approved" })).toHaveCount(0);
      // Nothing open and bookings closed: the leave area is gone.
      await page.goto("/home");
      await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
      await expect(page.getByRole("heading", { name: /^Home leave/ })).toHaveCount(0);
      await expect(page.getByText("Going home for a few nights?")).toHaveCount(0);

      // The office keeps its Leave section (the leave is on record), and so does the record.
      await office.goto("/admin/leave?view=past");
      await expect(nav.getByRole("link", { name: /^Leave/ })).toBeVisible();
      const past = office
        .getByRole("region", { name: "Past home leave" })
        .getByRole("row")
        .filter({ hasText: "Home, Mussoorie" });
      const href = await past.getByRole("link", { name: "Demo Student" }).getAttribute("href");
      await office.goto(href!.split("?")[0]);
      const record = office.getByRole("navigation", { name: "Record" });
      await expect(record.getByRole("link", { name: "Home leave" })).toBeVisible();
      await close();
      expect(errors).toEqual([]);
    } finally {
      await setLeave(browser, true); // as it was, for the next test
    }
  });

  test("a booking sent after an admin switched leave off takes the form away, with no raw error", async ({
    browser,
  }) => {
    const page = student.page;
    await page.goto("/home");
    await page.getByText("Going home for a few nights?").click();
    await page.getByLabel("Leaving on").fill(istDate(2));
    await page.getByLabel("Going to").fill("Home, Rishikesh");
    await page.getByLabel("My parent or guardian knows I'm going home").check();
    // Switched off while this page is still open.
    await setLeave(browser, false);
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect(page.getByText("Going home for a few nights?")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();
    await expect(page.getByText("Not Found")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /waiting for approval/ })).toHaveCount(0);
  });
});
