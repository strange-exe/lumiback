import assert from "node:assert/strict";
import { test } from "node:test";

import { isSending, senderState, STALE_MS } from "./sender-status.ts";

const NOW = 1_800_000_000_000;
const healthy = {
  sendingHere: true,
  problem: null,
  sentAt: NOW - 5_000,
  sendFailed: false,
  now: NOW,
};

test("a tab that is not sending says so, whatever else is set", () => {
  assert.equal(senderState({ ...healthy, sendingHere: false }), "elsewhere");
  assert.equal(
    senderState({
      sendingHere: false,
      problem: "Location is blocked",
      sentAt: NOW - 10 * STALE_MS,
      sendFailed: true,
      now: NOW,
    }),
    "elsewhere",
  );
});

test("a location the browser can't give wins over a failed upload", () => {
  assert.equal(
    senderState({ ...healthy, problem: "Location is blocked", sendFailed: true }),
    "no-location",
  );
});

test("before the first accepted fix it is finding, or stalled once an upload has failed", () => {
  assert.equal(senderState({ ...healthy, sentAt: null }), "finding");
  assert.equal(senderState({ ...healthy, sentAt: null, sendFailed: true }), "stalled");
  // Nothing has reached the server, so the clock does not matter: also before the first tick.
  assert.equal(senderState({ ...healthy, sentAt: null, sendFailed: true, now: 0 }), "stalled");
});

test("one failed upload within the minute is still live: the next fix retries", () => {
  assert.equal(senderState({ ...healthy, sentAt: NOW - 59_000, sendFailed: true }), "live");
  assert.equal(senderState({ ...healthy, sentAt: NOW - STALE_MS }), "live"); // the viewer's rule: over, not at
});

test("no accepted fix for over a minute is stalled, with or without a recorded failure", () => {
  assert.equal(senderState({ ...healthy, sentAt: NOW - 61_000 }), "stalled");
  assert.equal(senderState({ ...healthy, sentAt: NOW - 61_000, sendFailed: true }), "stalled");
});

test("before the first clock tick, age never reads as stalled", () => {
  assert.equal(senderState({ ...healthy, sentAt: NOW - 10 * STALE_MS, now: 0 }), "live");
});

test("the dot is lit only while live or finding", () => {
  assert.equal(isSending("live"), true);
  assert.equal(isSending("finding"), true);
  assert.equal(isSending("stalled"), false);
  assert.equal(isSending("no-location"), false);
  assert.equal(isSending("elsewhere"), false);
});
