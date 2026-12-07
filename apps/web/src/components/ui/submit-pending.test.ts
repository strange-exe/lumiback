import assert from "node:assert/strict";
import { test } from "node:test";

import { isOwnSubmit } from "./submit-pending.ts";

const verify = (): void => undefined;
const resend = (): void => undefined;

test("a form's only button is busy whenever the form is", () => {
  assert.equal(isOwnSubmit({ pending: true, action: verify }, undefined), true);
  assert.equal(isOwnSubmit({ pending: false, action: null }, undefined), false);
});

test("with two actions in one form, only the button that was pressed says it is busy", () => {
  // The /verify page: "Verify email" and "Send a new code" share the form that holds the email.
  const sending = { pending: true, action: resend };
  assert.equal(isOwnSubmit(sending, resend), true);
  assert.equal(isOwnSubmit(sending, verify), false);
  assert.equal(isOwnSubmit({ pending: false, action: null }, resend), false);
});
