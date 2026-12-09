import assert from "node:assert/strict";
import { test } from "node:test";

import { cooldownText, RESEND_COOLDOWN_S, secondsLeft } from "./resend-cooldown.ts";

const SENT = 1_000_000;

test("nothing sent yet: no wait", () => {
  assert.equal(secondsLeft(null, SENT), 0);
});

test("counts down whole seconds from the last send, then stops at zero", () => {
  assert.equal(RESEND_COOLDOWN_S, 30);
  assert.equal(secondsLeft(SENT, SENT), 30);
  assert.equal(secondsLeft(SENT, SENT + 100), 30); // rounded up: never "0" while still waiting
  assert.equal(secondsLeft(SENT, SENT + 29_001), 1);
  assert.equal(secondsLeft(SENT, SENT + 30_000), 0);
  assert.equal(secondsLeft(SENT, SENT + 90_000), 0);
});

test("a clock moved back never makes the wait longer than the cooldown", () => {
  assert.equal(secondsLeft(SENT, SENT - 60_000), 30);
});

test("the wait in plain words", () => {
  assert.equal(cooldownText(0), "");
  assert.equal(cooldownText(1), "You can ask again in 1 second.");
  assert.equal(cooldownText(25), "You can ask again in 25 seconds.");
});
