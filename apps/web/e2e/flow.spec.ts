import { expect, test } from "./fixtures";

import { ADMIN, checkOut, ensureIn, signIn, STUDENT } from "./helpers";

const SIGNED_OUT = { cookies: [], origins: [] };

test.describe("signed out", () => {
  test.use({ storageState: SIGNED_OUT });

  test("protected pages send visitors to sign in", async ({ page }) => {
    await page.goto("/home");
    await expect(page).toHaveURL("http://localhost:3000/sign-in");
    // Any other page is remembered, to come back to after signing in.
    await page.goto("/history");
    await expect(page).toHaveURL("http://localhost:3000/sign-in?next=%2Fhistory");
  });

  test("signing in returns to the page that was asked for, and only to this site", async ({
    page,
  }) => {
    // An address that points elsewhere is dropped, never carried into the form.
    for (const payload of ["//evil.example", "/\\evil.example", "https://evil.example"]) {
      await page.goto(`/sign-in?next=${encodeURIComponent(payload)}`);
      await expect(page.locator('input[name="next"]')).toHaveCount(0);
    }
    // An emailed link to the office's escalations, opened signed out (one sign-in only: the
    // API allows 20 per 15 minutes from one IP for the whole suite).
    await page.goto("/admin/escalations");
    await expect(page).toHaveURL("http://localhost:3000/sign-in?next=%2Fadmin%2Fescalations");
    await page.getByLabel("University email").fill(ADMIN.email);
    await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("http://localhost:3000/admin/escalations");
  });

  test("wrong password shows a calm, generic error", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("University email").fill(STUDENT.email);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    const form = page.getByRole("region", { name: "Sign in" });
    await expect(form.getByRole("alert")).toHaveText("Invalid email or password");
    // The form resets after its action; only the password should need typing again.
    await expect(form.getByLabel("University email")).toHaveValue(STUDENT.email);
    await expect(form.getByLabel("Password", { exact: true })).toHaveValue("");
  });

  test("the password can be shown while typing", async ({ page }) => {
    await page.goto("/sign-in");
    const password = page.getByLabel("Password", { exact: true });
    await password.fill("check-my-typing");
    await expect(password).toHaveAttribute("type", "password");
    // The label says what a press does; no aria-pressed, which would read "Hide password,
    // pressed" (WAI-ARIA APG toggle buttons keep one label).
    const show = page.getByRole("button", { name: "Show password" });
    await expect(show).not.toHaveAttribute("aria-pressed");
    await show.click();
    await expect(password).toHaveAttribute("type", "text");
    await expect(password).toHaveValue("check-my-typing");
    await expect(page.getByRole("button", { name: "Hide password" })).not.toHaveAttribute(
      "aria-pressed",
    );
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(password).toHaveAttribute("type", "password");
  });

  test("forgot password: ask for a link, then nothing to type here", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    await page.getByLabel("University email").fill(STUDENT.email);
    await page.getByRole("button", { name: "Send link" }).click();
    const sent = page.getByRole("heading", { name: "Check your email" });
    await expect(sent).toBeVisible();
    await expect(sent).toBeFocused();
    // The address stays out of the URL (history and server logs keep URLs).
    await expect(page).toHaveURL("http://localhost:3000/forgot-password");
    await expect(page.getByText(`If ${STUDENT.email} has a Lumiback account`)).toBeVisible();
    await expect(page.getByText("The link works for 1 hour")).toBeVisible();
    // The new password is chosen on the emailed link's page, not here.
    await expect(page.getByRole("textbox")).toHaveCount(0);

    await page.getByRole("button", { name: "Send a new link" }).click();
    await expect(page.getByRole("status").filter({ hasText: "new link" })).toHaveText(
      "If that account exists, a new link is on its way. Use it: older links stop working.",
    );

    await page.getByRole("button", { name: "Use a different email" }).click();
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    await expect(page.getByLabel("University email")).toHaveValue("");
  });

  test("tokens live only in httpOnly cookies", async ({ page, context }) => {
    await signIn(page);
    const cookies = await context.cookies();
    const auth = cookies.filter((c) => c.name.startsWith("outing_"));
    expect(auth.map((c) => c.name).sort()).toEqual(["outing_at", "outing_rt"]);
    for (const cookie of auth) {
      expect(cookie.httpOnly).toBe(true);
      expect(cookie.sameSite).toBe("Lax");
      // Secure in the built app; the dev server leaves it off for plain http (src/lib/cookies.ts).
      expect(cookie.secure).toBe(process.env.E2E_PROD === "1");
    }
    const visibleToScripts = await page.evaluate(() => document.cookie);
    expect(visibleToScripts).not.toContain("outing_");
  });

  test("sign out clears the session", async ({ page, context }) => {
    await signIn(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("http://localhost:3000/");
    const names = (await context.cookies()).map((c) => c.name);
    expect(names).not.toContain("outing_rt");
    await page.goto("/home");
    await expect(page).toHaveURL("http://localhost:3000/sign-in");
  });
});

test.describe("signed out, without JavaScript", () => {
  test.use({ storageState: SIGNED_OUT, javaScriptEnabled: false });

  test("sign out still works before (or without) the page's scripts", async ({ page, context }) => {
    // signIn() waits for client-side state; without scripts, the forms post and redirect.
    await page.goto("/sign-in");
    await page.getByLabel("University email").fill(STUDENT.email);
    await page.getByLabel("Password", { exact: true }).fill(STUDENT.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/home$/);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("http://localhost:3000/");
    const names = (await context.cookies()).map((c) => c.name);
    expect(names).not.toContain("outing_rt");
  });
});

test("check out, see the status board, come back, find it in history", async ({ page }) => {
  await checkOut(page, "Paltan Bazaar");

  await expect(page.getByText("Back by", { exact: true })).toBeVisible();
  // The board's LED countdown is named in words: "1 hour 12 minutes left" / "18 minutes late".
  await expect(page.getByRole("img", { name: /(left|late)$/ })).toBeVisible();

  await page.getByRole("button", { name: "I'm back" }).click();
  await expect(page.getByRole("heading", { name: "Heading out?" })).toBeVisible();

  await page.getByRole("link", { name: "History" }).click();
  const latest = page.getByRole("listitem").first();
  await expect(latest).toContainText("Paltan Bazaar");
  await expect(latest).toContainText("On time");
});

test("the hostel's rules set the return time, and it can't be extended", async ({ page }) => {
  await ensureIn(page);
  // The e2e default rules: open all day, back by 11:59 PM (backend/scripts/e2e_server.py).
  await expect(page.getByRole("region", { name: /outings: 12:00 AM–11:59 PM/ })).toBeVisible();
  await expect(page.getByText("Back by 11:59 PM.", { exact: false }).first()).toBeVisible();
  await checkOut(page, "Robbers Cave");
  await expect(page.getByText("11:59", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Running late? Update your time")).toHaveCount(0);
  await ensureIn(page);
});

test("the server renders today's rules without clock-dependent text", async ({ page }) => {
  await ensureIn(page);
  const html = await (await page.request.get("/home")).text();
  expect(html).toContain("Back by 11:59 PM"); // from the rules, not from a clock
  expect(html).not.toContain("close in"); // countdowns would disagree with hydration
});
