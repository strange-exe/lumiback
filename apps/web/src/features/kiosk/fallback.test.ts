import assert from "node:assert/strict";
import { test } from "node:test";

import { SITE, studentFallback } from "./fallback.ts";

test("offline or switched off, the screen tells students how to check out instead", () => {
  for (const kind of ["offline", "off"] as const) {
    const line = studentFallback(kind);
    assert.ok(line, kind);
    assert.match(line, /Lumiback app/);
    assert.ok(line.includes(SITE), kind);
  }
});

test("set-up, replaced-link and quiet-hours screens keep their own words", () => {
  for (const kind of ["starting", "no-token", "replaced", "quiet", "code"] as const) {
    assert.equal(studentFallback(kind), null, kind);
  }
});
