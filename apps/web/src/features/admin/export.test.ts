import assert from "node:assert/strict";
import { test } from "node:test";

import {
  exportBackPath,
  exportLatestDay,
  exportMessage,
  exportProblemFor,
  exportRangeProblem,
  exportUpstreamPath,
  MAX_EXPORT_DAYS,
} from "./export.ts";

test("a valid range within the limit has no problem", () => {
  assert.equal(exportRangeProblem("2026-11-01", "2026-11-07"), null);
  assert.equal(exportRangeProblem("2026-11-07", "2026-11-07"), null);
});

test("the backend's limit: 92 days inclusive passes, 93 is refused", () => {
  assert.equal(MAX_EXPORT_DAYS, 92);
  assert.equal(exportRangeProblem("2026-01-01", "2026-04-02"), null); // 92 days inclusive
  assert.equal(exportRangeProblem("2026-01-01", "2026-04-03"), "range");
  assert.equal(exportRangeProblem("2026-01-01", "2026-06-30"), "range");
});

test("missing, malformed or impossible dates are refused", () => {
  assert.equal(exportRangeProblem("", "2026-11-07"), "dates");
  assert.equal(exportRangeProblem("2026-11-01", null), "dates");
  assert.equal(exportRangeProblem("01/11/2026", "2026-11-07"), "dates");
  assert.equal(exportRangeProblem("2026-02-30", "2026-03-01"), "dates");
});

test("an end before the start is refused", () => {
  assert.equal(exportRangeProblem("2026-11-07", "2026-11-01"), "order");
});

test("backend failures map to a fixed problem", () => {
  assert.equal(exportProblemFor(null), "unavailable");
  assert.equal(exportProblemFor(502), "unavailable");
  assert.equal(exportProblemFor(503), "unavailable");
  assert.equal(exportProblemFor(403), "denied");
  assert.equal(exportProblemFor(404), "denied");
  assert.equal(exportProblemFor(422), "dates");
  assert.equal(exportProblemFor(429), "busy");
  assert.equal(exportProblemFor(400), "failed");
});

test("only known problems have a message; anything else shows nothing", () => {
  for (const key of ["dates", "order", "range", "unavailable", "denied", "busy", "failed"]) {
    assert.equal(typeof exportMessage(key), "string", key);
  }
  assert.equal(exportMessage(undefined), null);
  assert.equal(exportMessage("<img src=x onerror=alert(1)>"), null);
  assert.equal(exportMessage("toString"), null);
});

test("the way back keeps valid dates and drops anything else", () => {
  assert.equal(
    exportBackPath("range", "2026-01-01", "2026-06-30"),
    "/admin?export_error=range&from=2026-01-01&to=2026-06-30#export-heading",
  );
  assert.equal(
    exportBackPath("dates", "javascript:alert(1)", "2026-06-30"),
    "/admin?export_error=dates&to=2026-06-30#export-heading",
  );
});

const HOSTEL = "4b0f6c1e-9a7d-4c2b-8e3f-1a2b3c4d5e6f";

test("the backend path carries the dates and, if chosen, one hostel", () => {
  assert.equal(
    exportUpstreamPath("2026-11-01", "2026-11-07", null),
    "/admin/outings.csv?from=2026-11-01&to=2026-11-07",
  );
  assert.equal(
    exportUpstreamPath("2026-11-01", "2026-11-07", HOSTEL),
    `/admin/outings.csv?from=2026-11-01&to=2026-11-07&hostel_id=${HOSTEL}`,
  );
  // Anything but an id is dropped, never passed through.
  assert.equal(
    exportUpstreamPath("2026-11-01", "2026-11-07", "x&to=2027-01-01"),
    "/admin/outings.csv?from=2026-11-01&to=2026-11-07",
  );
});

test("a failed download keeps the chosen hostel", () => {
  assert.equal(
    exportBackPath("busy", "2026-11-01", "2026-11-07", HOSTEL),
    `/admin?export_error=busy&from=2026-11-01&to=2026-11-07&hostel=${HOSTEL}#export-heading`,
  );
  assert.equal(
    exportBackPath("busy", "2026-11-01", "2026-11-07", "<b>"),
    "/admin?export_error=busy&from=2026-11-01&to=2026-11-07#export-heading",
  );
});

test("the leave register downloads from its own route and comes back to Leave, Past", () => {
  assert.equal(
    exportUpstreamPath("2026-11-01", "2026-11-07", null, "leave"),
    "/admin/leave/register.csv?from=2026-11-01&to=2026-11-07",
  );
  assert.equal(
    exportUpstreamPath("2026-11-01", "2026-11-07", HOSTEL, "leave"),
    `/admin/leave/register.csv?from=2026-11-01&to=2026-11-07&hostel_id=${HOSTEL}`,
  );
  assert.equal(
    exportBackPath("range", "2026-01-01", "2026-06-30", HOSTEL, "leave"),
    `/admin/leave?view=past&export_error=range&from=2026-01-01&to=2026-06-30&hostel=${HOSTEL}#export-heading`,
  );
  assert.equal(
    exportBackPath("dates", "javascript:alert(1)", null, null, "leave"),
    "/admin/leave?view=past&export_error=dates#export-heading",
  );
});

test("the leave register says it can't be downloaded in its own words; the rest are shared", () => {
  assert.equal(
    exportMessage("denied", "leave"),
    "The leave register can't be downloaded right now.",
  );
  assert.equal(exportMessage("denied"), "Only admins can download the register.");
  for (const key of ["dates", "order", "range", "unavailable", "busy", "failed"]) {
    assert.equal(exportMessage(key, "leave"), exportMessage(key), key);
  }
  assert.equal(exportMessage("toString", "leave"), null);
});

test("the Register downloads up to today; the leave register up to the booking window", () => {
  assert.equal(exportLatestDay("2026-12-25"), "2026-12-25");
  assert.equal(exportLatestDay("2026-12-25", "register"), "2026-12-25");
  // Waiting and Booked leave can start up to 30 days ahead, and is in the leave register.
  assert.equal(exportLatestDay("2026-12-25", "leave"), "2027-01-24");
});
