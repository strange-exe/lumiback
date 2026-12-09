import assert from "node:assert/strict";
import { test } from "node:test";

import { historyPager } from "./history-pager.ts";

test("the first page offers only older outings", () => {
  assert.deepEqual(historyPager(undefined, "2026-11-01T10:00:00Z"), [
    { href: "/history?before=2026-11-01T10%3A00%3A00Z", label: "Older outings" },
  ]);
});

test("an older page leads back to the latest as well as further back", () => {
  assert.deepEqual(historyPager("2026-11-01T10:00:00Z", "2026-10-01T10:00:00Z"), [
    { href: "/history", label: "Latest outings" },
    { href: "/history?before=2026-10-01T10%3A00%3A00Z", label: "Older outings" },
  ]);
});

test("the oldest page leads back to the latest only", () => {
  assert.deepEqual(historyPager("2026-10-01T10:00:00Z", null), [
    { href: "/history", label: "Latest outings" },
  ]);
});

test("a single page needs no links", () => {
  assert.deepEqual(historyPager(undefined, null), []);
  assert.deepEqual(historyPager("", null), []); // ?before= with nothing is the first page
});
