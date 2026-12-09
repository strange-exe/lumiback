import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHANGED_SINCE,
  CODE_NEEDED,
  PASSWORD_NEEDED,
  SIGN_UP_AGAIN_CODES,
  signInAfterVerify,
  verifyErrorText,
  verifyRequest,
} from "./verify-request.ts";
import { ApiError } from "../../lib/api-error.ts";

const MISMATCH =
  "That password doesn't match this sign-up. Check it, or sign up again to get a new code.";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("sends the email, the code and the password chosen at sign-up", () => {
  const result = verifyRequest(
    form({ email: " Riya@GEU.ac.in ", code: "482 915", password: "harbour-lantern-71" }),
  );
  assert.deepEqual(result, {
    body: { email: "riya@geu.ac.in", code: "482915", password: "harbour-lantern-71" },
  });
});

test("the password is sent exactly as typed, spaces included", () => {
  const result = verifyRequest(form({ email: "a@geu.ac.in", code: "123456", password: " pw x " }));
  assert.ok("body" in result);
  assert.equal(result.body.password, " pw x ");
});

test("a password is required", () => {
  assert.deepEqual(verifyRequest(form({ email: "a@geu.ac.in", code: "123456" })), {
    error: PASSWORD_NEEDED,
  });
  assert.deepEqual(verifyRequest(form({ email: "a@geu.ac.in", code: "123456", password: "" })), {
    error: PASSWORD_NEEDED,
  });
});

test("the code must be six digits, asked about first", () => {
  for (const code of ["", "12345", "1234567", "12a456"]) {
    assert.deepEqual(verifyRequest(form({ email: "a@geu.ac.in", code })), { error: CODE_NEEDED });
  }
});

test("both new refusals offer signing up again, nothing else does", () => {
  assert.ok(SIGN_UP_AGAIN_CODES.has("signup_restart"));
  assert.ok(SIGN_UP_AGAIN_CODES.has("signup_password_mismatch"));
  assert.ok(!SIGN_UP_AGAIN_CODES.has("login_locked"));
  assert.equal(SIGN_UP_AGAIN_CODES.size, 2);
});

test("the step after sign-up doesn't ask to check a password it never showed", () => {
  // It sent the password just typed into the sign-up form; there is no field to check.
  assert.equal(verifyErrorText(MISMATCH, "signup_password_mismatch", true), CHANGED_SINCE);
  assert.doesNotMatch(CHANGED_SINCE, /check/i);
  assert.match(CHANGED_SINCE, /sign up again/i);
});

test("the standalone page keeps the server's words, and other errors stay as they are", () => {
  assert.equal(verifyErrorText(MISMATCH, "signup_password_mismatch", false), MISMATCH);
  assert.equal(verifyErrorText("Restart", "signup_restart", true), "Restart");
  assert.equal(
    verifyErrorText("Invalid or expired code", undefined, true),
    "Invalid or expired code",
  );
  assert.equal(verifyErrorText(null, null, true), null);
});

test("a verified sign-up signs straight in with the same password", async () => {
  const tokens = { access_token: "a", refresh_token: "r" };
  assert.deepEqual(await signInAfterVerify(() => Promise.resolve(tokens)), tokens);
});

test("if that sign-in is refused or the API is busy, it falls back to the sign-in page", async () => {
  for (const status of [429, 403, 503]) {
    const refused = () => Promise.reject(new ApiError(status, "Not now"));
    assert.equal(await signInAfterVerify(refused), null, String(status));
  }
});

test("an unexpected error is not swallowed", async () => {
  const broken = () => Promise.reject(new TypeError("bug"));
  await assert.rejects(signInAfterVerify(broken), TypeError);
});
