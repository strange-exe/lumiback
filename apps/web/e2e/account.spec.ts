import { readFileSync } from "node:fs";

import { expect, test } from "./fixtures";

import { STUDENT } from "./helpers";

const SIGNED_OUT = { cookies: [], origins: [] };
/** Seeded only so this test can delete it (backend/scripts/e2e_server.py). */
const DELETABLE = { email: "e2e-delete@geu.ac.in", password: STUDENT.password };

test.describe("signed out", () => {
  test.use({ storageState: SIGNED_OUT });

  // The manifest and icon checks live in e2e/icons.spec.ts.

  test("the privacy notice is public and linked from sign-up", async ({ page }) => {
    await page.goto("/register");
    await page.getByRole("link", { name: "privacy notice" }).click();
    await expect(page.getByRole("heading", { name: "Privacy", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "How long we keep it" })).toBeVisible();
  });

  test("after sign-up the code is asked for in place, with the password kept from the form", async ({
    page,
  }) => {
    // Audit run-17: the code goes with the password chosen at sign-up. The e2e API prints
    // codes instead of emailing them (backend/scripts/e2e_server.py), so a wrong code stands in:
    // "Invalid or expired code" comes from the API, which a code sent without a password
    // never reaches (the form would ask for it first).
    const email = `e2e-signup-${Date.now()}@geu.ac.in`;
    await page.goto("/register");
    await page.getByLabel("Full name").fill("New Student");
    await page.getByLabel("University email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("harbour-lantern-quietly-71");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeFocused();
    // The address stays out of the URL (history and server logs keep URLs).
    await expect(page).toHaveURL("/verify");
    await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
    expect(await page.content()).not.toContain("harbour-lantern-quietly-71");
    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Verify email" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Invalid or expired code");

    // A reload lands on the code's own page, which asks for the password, with the address
    // filled in from this tab.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    await expect(page.getByLabel("University email")).toHaveValue(email);
    await expect(page.getByLabel("University email")).toHaveAttribute("autocomplete", "username");
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  });

  test("sign-up names the field a refusal is about and marks it invalid", async ({ page }) => {
    await page.goto("/register");
    // Only punctuation: the API refuses it as a name (no letter or digit).
    await page.getByLabel("Full name").fill("...");
    await page.getByLabel("University email").fill(`e2e-field-${Date.now()}@geu.ac.in`);
    await page.getByLabel("Password", { exact: true }).fill("harbour-lantern-quietly-71");
    await page.getByRole("button", { name: "Create account" }).click();
    const name = page.getByLabel("Full name");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription("Name must contain a letter or digit.");
    await expect(page.getByLabel("University email")).not.toHaveAttribute("aria-invalid");
  });

  test("the code's own page asks for the password chosen at sign-up", async ({ page }) => {
    await page.goto("/verify");
    await page.getByLabel("University email").fill("new.student@geu.ac.in");
    await page.getByLabel("6-digit code").fill("482915");
    await page.getByRole("button", { name: "Verify email" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(
      "Enter the password you chose when you signed up.",
    );
  });

  test("the data export needs a signed-in visitor", async ({ request }) => {
    const response = await request.get("/api/account/export", {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    expect(response.status()).toBe(401);
  });

  test("deleting an account needs the password, then erases it for good", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("University email").fill(DELETABLE.email);
    await page.getByLabel("Password", { exact: true }).fill(DELETABLE.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/home$/);

    await page.getByRole("link", { name: "Account" }).click();
    await expect(page.getByText(DELETABLE.email)).toBeVisible();
    await page.getByText("Delete account").click();

    const form = page.locator("details form");
    await form.getByLabel("Password", { exact: true }).fill("not-my-password-1");
    await form.getByLabel('Type "delete" to confirm').fill("delete");
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(form.getByRole("alert")).toHaveText("That password isn't right");

    await form.getByLabel("Password", { exact: true }).fill(DELETABLE.password);
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByText("Your account and all its data were deleted.")).toBeVisible();

    await page.getByLabel("University email").fill(DELETABLE.email);
    await page.getByLabel("Password", { exact: true }).fill(DELETABLE.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Invalid email or password");
  });
});

test.describe("signed out, without JavaScript", () => {
  test.use({ storageState: SIGNED_OUT, javaScriptEnabled: false });

  test("a new code can be asked for before (or without) the page's scripts", async ({ page }) => {
    await page.goto("/verify");
    await page.getByLabel("University email").fill(`e2e-resend-${Date.now()}@geu.ac.in`);
    await page.getByRole("button", { name: "Send a new code" }).click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "If that account needs it, a new code is on its way." }),
    ).toBeVisible();
  });
});

test("download my data saves the student's own records as JSON", async ({ page }) => {
  await page.goto("/account");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download my data" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^lumiback-data-\d{4}-\d{2}-\d{2}\.json$/);
  const data = JSON.parse(readFileSync(await file.path(), "utf8")) as {
    format: string;
    account: { email: string };
    outings: unknown[];
  };
  expect(data.format).toBe("lumiback-export");
  expect(data.account.email).toBe(STUDENT.email);
  expect(Array.isArray(data.outings)).toBe(true);
  await expect(page.getByText("Downloaded. Check your downloads folder.")).toBeVisible();
});
