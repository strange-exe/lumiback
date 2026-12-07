import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addDays,
  beforeCursor,
  cutList,
  dateRanges,
  listCount,
  MAX_TRAIL,
  nextTrail,
  olderPage,
  pageNumber,
  parseTrail,
  peopleRange,
  previousPage,
  printStamp,
  rangeHref,
} from "./lists.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

test("a register list asked for one more than it shows knows it was cut", () => {
  assert.deepEqual(cutList([1, 2, 3], 2), { rows: [1, 2], cut: true });
  assert.deepEqual(cutList([1, 2], 2), { rows: [1, 2], cut: false });
  assert.deepEqual(cutList([], 2), { rows: [], cut: false });
});

test("the count line says when the list stopped short", () => {
  assert.equal(listCount(1, false), "1 student.");
  assert.equal(listCount(12, false), "12 students.");
  assert.equal(
    listCount(500, true),
    "Showing the first 500. Narrow by hostel or search to see the rest.",
  );
});

test("the trail keeps only ids, lower case, the newest MAX_TRAIL", () => {
  assert.deepEqual(parseTrail(`${A},nope,${B.toUpperCase()}`), [A, B]);
  assert.deepEqual(parseTrail(undefined), []);
  assert.deepEqual(parseTrail(["x"]), []);
  const long = Array.from({ length: MAX_TRAIL + 5 }, () => A).join(",");
  assert.equal(parseTrail(long).length, MAX_TRAIL);
  assert.deepEqual(parseTrail("x".repeat(10_000)), []);
});

test("pages count from the trail, and Previous walks it back to the first page", () => {
  assert.equal(pageNumber(undefined, []), 1);
  assert.equal(pageNumber(A, []), 2);
  assert.equal(pageNumber(C, [A, B]), 4);
  // Page 1 -> 2 -> 3: each next page's trail gains this page's cursor.
  assert.deepEqual(nextTrail([], undefined), []);
  assert.deepEqual(nextTrail([], A), [A]);
  assert.deepEqual(nextTrail([A], B), [A, B]);
  // And back: 3 -> 2 -> 1, and nothing before 1.
  assert.deepEqual(previousPage(C, [A, B]), { after: B, trail: [A] });
  assert.deepEqual(previousPage(B, [A]), { after: A, trail: [] });
  assert.deepEqual(previousPage(A, []), { after: undefined, trail: [] });
  assert.equal(previousPage(undefined, []), null);
});

test("the range line shows where this page sits in the whole list", () => {
  assert.equal(peopleRange(1, 50, 412, 50), "Showing 1-50 of 412.");
  assert.equal(peopleRange(2, 50, 412, 50), "Showing 51-100 of 412.");
  assert.equal(peopleRange(9, 12, 412, 50), "Showing 401-412 of 412.");
  assert.equal(peopleRange(1, 3, null, 50), "Showing 1-3.");
  assert.equal(peopleRange(2, 1, 51, 50), "Showing 51 of 51.");
  // A total the page has outrun (people added since): no wrong "of".
  assert.equal(peopleRange(2, 50, 60, 50), "Showing 51-100.");
  assert.equal(peopleRange(1, 0, 0, 50), "No one shown.");
});

test("an escalation cursor is a time with its zone, nothing else", () => {
  assert.equal(beforeCursor("2026-12-07T10:15:00.123456Z"), "2026-12-07T10:15:00.123456Z");
  assert.equal(beforeCursor("2026-12-07T10:15:00+05:30"), "2026-12-07T10:15:00+05:30");
  assert.equal(beforeCursor("2026-12-07T10:15:00"), undefined); // no zone
  assert.equal(beforeCursor("2026-13-40T10:15:00Z"), undefined);
  assert.equal(beforeCursor("yesterday"), undefined);
  assert.equal(beforeCursor(["2026-12-07T10:15:00Z"]), undefined);
});

test("an older page follows only when one more came back", () => {
  const rows = [{ created_at: "c" }, { created_at: "b" }, { created_at: "a" }];
  assert.deepEqual(olderPage(rows, 2), { rows: rows.slice(0, 2), older: "b" });
  assert.deepEqual(olderPage(rows, 3), { rows, older: null });
});

test("calendar days move across months and years", () => {
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2024-03-01", -1), "2024-02-29");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("the quick ranges, mid-month", () => {
  assert.deepEqual(dateRanges("2026-12-07"), [
    { label: "Today", from: "2026-12-07", to: "2026-12-07" },
    { label: "Last 7 days", from: "2026-12-01", to: "2026-12-07" },
    { label: "This month", from: "2026-12-01", to: "2026-12-07" },
    { label: "Last month", from: "2026-11-01", to: "2026-11-30" },
  ]);
});

test("the quick ranges on 1 January reach back into last year", () => {
  const [, week, month, last] = dateRanges("2027-01-01");
  assert.deepEqual(week, { label: "Last 7 days", from: "2026-12-26", to: "2027-01-01" });
  assert.deepEqual(month, { label: "This month", from: "2027-01-01", to: "2027-01-01" });
  assert.deepEqual(last, { label: "Last month", from: "2026-12-01", to: "2026-12-31" });
});

test("a printout says who printed it and when, on the campus clock", () => {
  // 20:05 UTC is 01:35 the next day in IST.
  assert.equal(
    printStamp("Office Admin", new Date("2026-12-07T20:05:00Z")),
    "Printed 8 Dec 2026, 1:35 AM IST by Office Admin",
  );
});

test("a range link keeps the page's other filters and starts again from the newest", () => {
  assert.equal(
    rangeHref(
      "/admin/scans",
      { q: "riya", gate: A, before: "120", from: "2026-01-01", to: undefined },
      { from: "2026-12-01", to: "2026-12-07" },
    ),
    `/admin/scans?q=riya&gate=${A}&from=2026-12-01&to=2026-12-07`,
  );
});
