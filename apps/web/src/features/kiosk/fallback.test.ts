import assert from "node:assert/strict";
import { test } from "node:test";

import { SITE, studentFallback } from "./fallback.ts";

test("offline or switched off, the screen tells students how to check out or in instead", () => {
  for (const kind of ["offline", "off"] as const) {
    const line = studentFallback(kind);
    assert.ok(line, kind);
    // The tablet takes returns too: a student coming back needs a next step as well.
    assert.match(line, /Check out or back in/);
    assert.match(line, /Lumiback app/);
    assert.ok(line.includes(SITE), kind);
  }
});

test("set-up, replaced-link and quiet-hours screens keep their own words", () => {
  for (const kind of ["starting", "no-token", "replaced", "quiet", "code"] as const) {
    assert.equal(studentFallback(kind), null, kind);
  }
});
