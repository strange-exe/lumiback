import { readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Browser, type Page } from "./fixtures";

import { STUDENT_STATE, WARDEN_STATE } from "../playwright.config";
import { API, axeProblems, watchForErrors } from "./helpers";

// Share contacts: the seeded student (Riya Sharma) invites the seeded warden (Meera Joshi; any
// verified role may be a share contact). The invite, accept, decline and remove rules are
// covered by the backend's tests; here: the pages.

const OWNER = "Riya Sharma";
const INVITEE = "Meera Joshi";
const INVITEE_EMAIL = "e2e-warden@geu.ac.in";

/** An access token from a session the setup project saved. */
function tokenFrom(file: string): string {
  const state = JSON.parse(readFileSync(file, "utf8")) as {
    cookies: { name: string; value: string }[];
  };
  const cookie = state.cookies.find((c) => c.name === "outing_at");
  if (!cookie) throw new Error(`${file} has no access token`);
  return cookie.value;
}

const auth = (file: string) => ({ Authorization: `Bearer ${tokenFrom(file)}` });

interface ContactRow {
  id: string;
}

/** Remove every share contact of one account, both ways (tests share the seeded accounts). */
async function clearContacts(request: APIRequestContext, file: string): Promise<void> {
  const response = await request.get(`${API}/contacts`, { headers: auth(file) });
  expect(response.ok()).toBe(true);
  const { outgoing, incoming } = (await response.json()) as {
    outgoing: ContactRow[];
    incoming: ContactRow[];
  };
  for (const row of [...outgoing, ...incoming]) {
    const gone = await request.delete(`${API}/contacts/${row.id}`, { headers: auth(file) });
    expect([204, 404]).toContain(gone.status());
  }
}

async function wardenPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: WARDEN_STATE });
  return context.newPage();
}

test.describe("share contacts", () => {
  test.beforeEach(async ({ request }) => {
    await clearContacts(request, STUDENT_STATE);
    await clearContacts(request, WARDEN_STATE);
  });

  test.afterEach(async ({ request }) => {
    await clearContacts(request, STUDENT_STATE);
    await clearContacts(request, WARDEN_STATE);
  });

  test("a student invites someone, who accepts; then the student removes them", async ({
    page,
    browser,
  }) => {
    const errors = watchForErrors(page);
    await page.goto("/share");
    const row = page.getByRole("link", { name: /^Share contacts/ });
    await expect(row).toContainText("Nobody yet");
    await row.click();
    await expect(page).toHaveURL(/\/share\/contacts$/);
    await expect(page.getByRole("heading", { level: 1, name: "Share contacts" })).toBeVisible();
    await expect(
      page.getByText("Nobody yet. Invite someone with their Lumiback email."),
    ).toBeVisible();
    await expect(page.getByText("Nobody has added you yet.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Invites for you" })).toHaveCount(0);

    // A half-typed address is caught before it is sent, and what was typed stays.
    const field = page.getByLabel("Their Lumiback email");
    await field.fill("meera");
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(
      "Enter their full email address.",
    );
    await expect(field).toHaveValue("meera");

    await field.fill(INVITEE_EMAIL);
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByRole("main").getByRole("status")).toHaveText(
      "Invite saved. If they use Lumiback, they'll see it there.",
    );
    await expect(field).toHaveValue("");
    const mine = page.getByRole("region", { name: "People you can share with" });
    await expect(mine.getByText(INVITEE_EMAIL)).toBeVisible();
    await expect(mine.getByText("Invite sent. Waiting for them to accept.")).toBeVisible();
    expect(await axeProblems(page)).toEqual([]);

    // The invitee sees it and accepts.
    const warden = await wardenPage(browser);
    await warden.goto("/share");
    await expect(warden.getByRole("link", { name: /^Share contacts/ })).toContainText(
      "Nobody yet · 1 invite waiting",
    );
    await warden.goto("/share/contacts");
    const invites = warden.getByRole("region", { name: "Invites for you" });
    await expect(invites.getByText(OWNER)).toBeVisible();
    await expect(
      invites.getByText("wants to be able to share their location with you."),
    ).toBeVisible();
    await expect(
      invites.getByText("Accepting does not share your location with them."),
    ).toBeVisible();
    await invites.getByRole("button", { name: `Accept ${OWNER}` }).click();
    await expect(warden.getByRole("heading", { name: "Invites for you" })).toHaveCount(0);
    const theirs = warden.getByRole("region", { name: "People who can share with you" });
    await expect(theirs.getByText(OWNER)).toBeVisible();
    await expect(theirs.getByText("Can share their location with you")).toBeVisible();
    await warden.context().close();

    // The owner sees them accepted, by their own name.
    await page.reload();
    await expect(mine.getByText(INVITEE)).toBeVisible();
    await expect(mine.getByText("Can be picked when you share")).toBeVisible();

    // Remove asks first; Keep puts focus back on the row's button.
    const remove = mine.getByRole("button", { name: `Remove ${INVITEE}` });
    await remove.click();
    await expect(
      mine.getByText(
        `Remove ${INVITEE}? They lose access to any share you are running now. You can invite them again later.`,
      ),
    ).toBeVisible();
    await expect(mine.getByRole("button", { name: "Remove", exact: true })).toBeFocused();
    await mine.getByRole("button", { name: "Keep" }).click();
    await expect(remove).toBeFocused();
    await remove.click();
    await mine.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(mine.getByText(INVITEE)).toHaveCount(0);
    await expect(
      page.getByText("Nobody yet. Invite someone with their Lumiback email."),
    ).toBeVisible();

    await page.getByRole("link", { name: "Share", exact: true }).first().click();
    await expect(page.getByRole("link", { name: /^Share contacts/ })).toContainText("Nobody yet");
    expect(errors).toEqual([]);
  });

  test("an invitee can decline, and a waiting invite is removed without a confirm", async ({
    page,
    browser,
  }) => {
    const invite = async (): Promise<void> => {
      await page.getByLabel("Their Lumiback email").fill(INVITEE_EMAIL);
      await page.getByRole("button", { name: "Send invite" }).click();
      await expect(page.getByRole("main").getByRole("status")).toContainText("Invite saved.");
    };
    await page.goto("/share/contacts");
    await invite();

    const warden = await wardenPage(browser);
    await warden.goto("/share/contacts");
    await warden.getByRole("button", { name: `Decline ${OWNER}` }).click(); // no confirm
    await expect(warden.getByRole("heading", { name: "Invites for you" })).toHaveCount(0);
    await expect(warden.getByText("Nobody has added you yet.")).toBeVisible();
    await warden.context().close();

    // Declining deletes the invite (backend/app/api/contacts.py), so the owner can send another.
    await page.reload();
    const mine = page.getByRole("region", { name: "People you can share with" });
    await expect(
      mine.getByText("Nobody yet. Invite someone with their Lumiback email."),
    ).toBeVisible();
    await invite();
    await expect(mine.getByText("Invite sent. Waiting for them to accept.")).toBeVisible();
    await mine.getByRole("button", { name: `Remove ${INVITEE_EMAIL}` }).click();
    await expect(mine.getByText(INVITEE_EMAIL)).toHaveCount(0);
  });
});
