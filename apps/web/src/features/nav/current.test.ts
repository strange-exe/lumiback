import assert from "node:assert/strict";
import { test } from "node:test";

import { isCurrentPage } from "./current.ts";

test("a link is current on its own page", () => {
  assert.equal(isCurrentPage("/home", "/home"), true);
  assert.equal(isCurrentPage("/history", "/history"), true);
  assert.equal(isCurrentPage("/privacy", "/privacy"), true);
});

test("a section's link stays current on the pages under it", () => {
  assert.equal(isCurrentPage("/account/password", "/account"), true); // Change password
  assert.equal(isCurrentPage("/history/anything", "/history"), true);
});

test("a page that only starts with the same letters is not under it", () => {
  assert.equal(isCurrentPage("/accounts", "/account"), false);
  assert.equal(isCurrentPage("/history-old", "/history"), false);
});

test("other pages are not current", () => {
  assert.equal(isCurrentPage("/share", "/home"), false);
  assert.equal(isCurrentPage("/home", "/history"), false);
  assert.equal(isCurrentPage("/", "/home"), false);
  assert.equal(isCurrentPage(null, "/home"), false); // usePathname before it knows
});
