import assert from "node:assert/strict";
import { test } from "node:test";

import { isOwnSubmit } from "./submit-pending.ts";

const verify = (): void => undefined;
const resend = (): void => undefined;

test("a form's only button is busy whenever the form is", () => {
  assert.equal(isOwnSubmit({ pending: true, action: verify }, undefined), true);
  assert.equal(isOwnSubmit({ pending: false, action: null }, undefined), false);
});

test("with one action and named buttons, only the button that was pressed says it is busy", () => {
  // The /verify page: one action (so its answer also shows without scripts), and the button
  // pressed travels in the form data as intent=verify or intent=resend.
  const pressed = (value: string): FormData => {
    const data = new FormData();
    data.set("intent", value);
    return data;
  };
  const sending = { pending: true, action: verify, data: pressed("resend") };
  assert.equal(isOwnSubmit(sending, undefined, { name: "intent", value: "resend" }), true);
  assert.equal(isOwnSubmit(sending, undefined, { name: "intent", value: "verify" }), false);
  const idle = { pending: false, action: null, data: null };
  assert.equal(isOwnSubmit(idle, undefined, { name: "intent", value: "resend" }), false);
});

test("with two actions in one form, only the button that was pressed says it is busy", () => {
  // The /verify page: "Verify email" and "Send a new code" share the form that holds the email.
  const sending = { pending: true, action: resend };
  assert.equal(isOwnSubmit(sending, resend), true);
  assert.equal(isOwnSubmit(sending, verify), false);
  assert.equal(isOwnSubmit({ pending: false, action: null }, resend), false);
});
