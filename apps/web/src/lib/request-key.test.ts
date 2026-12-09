import assert from "node:assert/strict";
import { test } from "node:test";

import { idempotencyHeaders, requestKeyFrom } from "./request-key.ts";

const KEY = "4b0f6c1e-9a7d-4c2b-8e3f-1a2b3c4d5e6f";

function form(value?: string): FormData {
  const data = new FormData();
  if (value !== undefined) data.set("request_key", value);
  return data;
}

test("a form's request key is passed on only when it is an id", () => {
  assert.equal(requestKeyFrom(form(KEY)), KEY);
  assert.equal(requestKeyFrom(form()), undefined); // no scripts yet: today's behaviour
  assert.equal(requestKeyFrom(form("")), undefined);
  assert.equal(requestKeyFrom(form("x\r\nX-Other: 1")), undefined);
});

test("the backend gets it as the Idempotency-Key header", () => {
  assert.deepEqual(idempotencyHeaders(KEY), { "Idempotency-Key": KEY });
  assert.deepEqual(idempotencyHeaders(undefined), {});
});
