import assert from "node:assert/strict";
import { test } from "node:test";

import { leaveSwitch } from "./leave-switch.ts";

test("sends the switch only when this page changed it", () => {
  assert.equal(leaveSwitch({ shown: true, on: true, was: "0" }), true);
  assert.equal(leaveSwitch({ shown: true, on: false, was: "1" }), false);
});

test("an unchanged box sends nothing, so a stale page can't undo another admin's switch", () => {
  // Loaded while off, someone turned it on since, this page saves other settings.
  assert.equal(leaveSwitch({ shown: true, on: false, was: "0" }), undefined);
  assert.equal(leaveSwitch({ shown: true, on: true, was: "1" }), undefined);
});

test("a page without the box sends nothing", () => {
  assert.equal(leaveSwitch({ shown: false, on: false, was: "" }), undefined);
});

test("a page from before this change (no was field) still sends what it shows", () => {
  assert.equal(leaveSwitch({ shown: true, on: true, was: "" }), true);
  assert.equal(leaveSwitch({ shown: true, on: false, was: "" }), false);
});
