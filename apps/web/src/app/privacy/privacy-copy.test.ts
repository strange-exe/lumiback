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
