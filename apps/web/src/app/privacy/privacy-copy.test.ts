import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The privacy page names every download of personal data as it really is. The People download
 * (GET /admin/students.csv) follows the list's role chips for admins, so it carries staff
 * contact details too; wardens and head wardens get their hostels' students only.
 */
const PAGE = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

test("the People download says admins' copy includes staff, and wardens' doesn't", () => {
  const sentence = PAGE.split('"').find((s) => s.includes("People list"));
  assert.ok(sentence, "the privacy page names the People list download");
  assert.match(sentence, /Admins can also download/);
  assert.match(sentence, /students and staff/);
  assert.match(sentence, /role/);
  assert.match(sentence, /never an emergency contact/);
  assert.match(sentence, /Wardens and head wardens can download only/);
});

test("share contacts: what is kept, who can see a share, and how to remove one", () => {
  const sentences = PAGE.split('"');
  const kept = sentences.find((s) => s.startsWith("Share contacts:"));
  assert.ok(kept, "the privacy page lists share contacts under what we collect");
  assert.match(kept, /gives nobody your location by itself/);
  assert.match(kept, /deleted when either of you removes it/);

  const who = sentences.find((s) => s.startsWith("Nobody sees your location"));
  assert.ok(who);
  assert.match(
    who,
    /a share contact you pick for that share, or someone with a code whom you approve/,
  );

  assert.ok(
    sentences.some((s) => s.includes("share contact invites and “sharing with you” notices")),
  );
  assert.ok(sentences.some((s) => s.includes("remove a share contact at any time")));
});

test("the push token's list names the share contact notices, and who is emailed instead", () => {
  const token = PAGE.split('"').find((s) => s.startsWith("If you allow notifications"));
  assert.ok(token, "the privacy page says what the push token is used for");
  assert.match(token, /share contact invites/);
  assert.match(token, /when someone accepts your share contact invite/);
  assert.match(token, /when someone who picked you for a share starts sharing their location/);
  assert.match(
    token,
    /If you don't use the app, request decisions, the late alert, share contact invites and “sharing with you” notices are emailed/,
  );
});
