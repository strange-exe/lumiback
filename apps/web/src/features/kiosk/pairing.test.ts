import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizePairingCode, PAIRING_PROBLEMS, pairingAnswer } from "./pairing.ts";

test("a typed code is read the way the server reads it", () => {
  assert.equal(normalizePairingCode("ABCD-EFGH"), "ABCDEFGH");
  assert.equal(normalizePairingCode(" abcd efgh "), "ABCDEFGH");
  // Crockford look-alikes: O is 0, I and L are 1.
  assert.equal(normalizePairingCode("o1lI-2345"), "01112345");
});

test("anything that can't be a code is refused before it is sent", () => {
  for (const bad of ["", "ABCD", "ABCD-EFGH-J", "ABCD-EFG!", "ABCD-EFGU"]) {
    assert.equal(normalizePairingCode(bad), null, bad);
  }
});

test("a paired answer hands over the token and the gate", () => {
  assert.deepEqual(pairingAnswer(200, { kiosk_token: "t".repeat(43), gate_name: "Main Gate" }), {
    kind: "paired",
    token: "t".repeat(43),
    gate: "Main Gate",
  });
});

test("a 200 without a token is not a pairing", () => {
  assert.deepEqual(pairingAnswer(200, null), { kind: "error" });
  assert.deepEqual(pairingAnswer(200, { kiosk_token: "", gate_name: "Main Gate" }), {
    kind: "error",
  });
  assert.deepEqual(pairingAnswer(200, { kiosk_token: 5, gate_name: "Main Gate" }), {
    kind: "error",
  });
});

test("a refused code shows the server's reason", () => {
  assert.deepEqual(pairingAnswer(400, { detail: "That code didn't work." }), {
    kind: "refused",
    message: "That code didn't work.",
  });
  assert.deepEqual(pairingAnswer(400, { detail: [{ msg: "x" }] }), {
    kind: "refused",
    message: "That code didn't work. Make a new one on Admin, Gates, and try again.",
  });
  assert.equal(pairingAnswer(422, null).kind, "refused");
});

test("too many tries asks to wait, anything else is a connection problem", () => {
  assert.deepEqual(pairingAnswer(429, { detail: "Too many attempts." }), { kind: "busy" });
  assert.deepEqual(pairingAnswer(502, "<html>"), { kind: "error" });
  assert.deepEqual(pairingAnswer(500, null), { kind: "error" });
});

test("too many tries doesn't blame this tablet, and offers the kiosk link instead", () => {
  // The limit may be the one for every tablet together, so a right code can be refused too.
  const busy = PAIRING_PROBLEMS.busy;
  assert.doesNotMatch(busy, /this tablet/i);
  assert.match(busy, /kiosk link/);
  assert.match(busy, /Admin, Gates/);
  assert.match(PAIRING_PROBLEMS.error, /Wi-Fi/);
});
