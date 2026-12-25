import { readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Browser, type Page } from "./fixtures";

import { HEAD_WARDEN_STATE, STUDENT_STATE, WARDEN_STATE } from "../playwright.config";
import {
  allowLocation,
  API,
  axeProblems,
  FIRST_SHARE_TIMEOUT,
  stopSharing,
  stubMapTiles,
  watchForErrors,
} from "./helpers";

// Share contacts: the seeded student (Riya Sharma) invites the seeded warden (Meera Joshi; any
// verified role may be a share contact). The invite, accept, decline and remove rules are
// covered by the backend's tests; here: the pages and the picker.

const OWNER = "Riya Sharma";
const INVITEE = "Meera Joshi";
const INVITEE_EMAIL = "e2e-warden@geu.ac.in";
// A second contact, for the picker: the seeded head warden.
const SECOND = "Vikram Negi";
const SECOND_EMAIL = "e2e-head@geu.ac.in";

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

/** The student invites the warden (or another account) and they accept, through the API. */
async function befriend(
  request: APIRequestContext,
  email = INVITEE_EMAIL,
  state = WARDEN_STATE,
): Promise<void> {
  const invite = await request.post(`${API}/contacts`, {
    headers: auth(STUDENT_STATE),
    data: { email },
  });
  expect(invite.status()).toBe(202);
  const lists = await request.get(`${API}/contacts`, { headers: auth(state) });
  const { incoming } = (await lists.json()) as { incoming: { id: string; status: string }[] };
  const pending = incoming.find((c) => c.status === "pending");
  if (!pending) throw new Error(`${email} never saw the invite`);
  const accept = await request.post(`${API}/contacts/${pending.id}/accept`, {
    headers: auth(state),
  });
  expect(accept.status()).toBe(200);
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
    const confirmText = `Remove ${INVITEE}? They lose access to any share you are running now. You can invite them again later.`;
    await remove.click();
    await expect(mine.getByText(confirmText)).toBeVisible();
    // Focus lands on the confirm button; it names the person and reads the sentence.
    const confirmRemove = mine.getByRole("button", { name: `Remove ${INVITEE}`, exact: true });
    await expect(confirmRemove).toBeFocused();
    await expect(confirmRemove).toHaveAccessibleDescription(confirmText);
    await mine.getByRole("button", { name: `Keep ${INVITEE}`, exact: true }).click();
    await expect(remove).toBeFocused();
    await remove.click();
    await confirmRemove.click();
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

  test("with no share contacts the picker is one line that links to the page", async ({ page }) => {
    await page.goto("/share");
    await stopSharing(page);
    await expect(page.getByText("Only people you choose.")).toBeVisible();
    await expect(page.getByText("No share contacts yet.")).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await page.getByRole("link", { name: "Add one" }).click();
    await expect(page).toHaveURL(/\/share\/contacts$/);
  });

  // These need the API to take viewer ids on a tab share (POST /sessions, source tab_live).
  test.describe("picking when starting a share", () => {
    test.beforeEach(async ({ context }) => {
      await allowLocation(context);
      await stubMapTiles(context);
    });

    test.afterEach(async ({ page }) => {
      await stopSharing(page);
    });

    test("a ticked contact can see the share at once, and loses it when removed", async ({
      page,
      request,
    }) => {
      await befriend(request);
      await page.goto("/share");
      await stopSharing(page);

      const picker = page.getByRole("group", { name: "Share with (optional)" });
      const box = picker.getByRole("checkbox", { name: INVITEE });
      await expect(box).not.toBeChecked(); // nobody is ticked by default
      await expect(
        picker.getByText(
          "They can see you as soon as you start. Anyone else needs a code and your approval.",
        ),
      ).toBeVisible();
      await expect(picker.getByRole("link", { name: "Manage share contacts" })).toBeVisible();
      expect(await axeProblems(page)).toEqual([]);

      await box.check();
      await page.getByRole("button", { name: "Start sharing" }).click();
      await expect(page.getByRole("heading", { name: "You're sharing your location" })).toBeVisible(
        { timeout: FIRST_SHARE_TIMEOUT },
      );
      const seeing = page.getByRole("region", { name: "Who can see you" });
      await expect(seeing.getByText(INVITEE)).toBeVisible();
      await expect(seeing.getByText("can see your location")).toBeVisible();

      // Removing the contact (in-app navigation keeps the tab's share running) revokes them.
      await page.getByRole("link", { name: /^Share contacts/ }).click();
      const mine = page.getByRole("region", { name: "People you can share with" });
      // The row's Remove opens an inline confirm, whose own Remove carries the same name.
      await mine.getByRole("button", { name: `Remove ${INVITEE}` }).click();
      await mine.getByRole("button", { name: `Remove ${INVITEE}`, exact: true }).click();
      await expect(mine.getByText(INVITEE)).toHaveCount(0);
      await page.getByRole("link", { name: "Share", exact: true }).first().click();
      await expect(seeing.getByText(INVITEE)).toHaveCount(0, { timeout: 10_000 });
    });

    test("a contact removed after the picker loaded is refused, and the ticks are cleared", async ({
      page,
      request,
    }) => {
      // Two contacts, so one is still listed after the reload and its tick can be checked.
      await befriend(request);
      await befriend(request, SECOND_EMAIL, HEAD_WARDEN_STATE);
      await page.goto("/share");
      await stopSharing(page);
      await page.getByRole("checkbox", { name: INVITEE }).check();
      await page.getByRole("checkbox", { name: SECOND }).check();

      await clearContacts(request, WARDEN_STATE); // they leave the student's list meanwhile
      await page.getByRole("button", { name: "Start sharing" }).click();
      await expect(page.getByRole("main").getByRole("alert")).toHaveText(
        "You can only share with your accepted contacts",
      );
      await expect(page.getByRole("heading", { name: "Share your way back" })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: INVITEE })).toHaveCount(0); // reloaded
      // Still a contact, but unticked: every tick is cleared, not only the refused one.
      await expect(page.getByRole("checkbox", { name: SECOND })).not.toBeChecked();
    });
  });
});
