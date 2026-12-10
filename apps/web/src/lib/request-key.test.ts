import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formContent,
  idempotencyHeaders,
  keyFor,
  newRequestKey,
  requestKeyFrom,
} from "./request-key.ts";

// A made-up request key (a version 4 UUID shape), plainly not a secret.
const KEY = "11111111-1111-4111-8111-111111111111";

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

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("a new key is a UUID, even where crypto.randomUUID is missing (plain-http LAN)", () => {
  assert.match(newRequestKey() ?? "", ID);
  const insecure = { getRandomValues: crypto.getRandomValues.bind(crypto) };
  const made = newRequestKey(insecure);
  assert.match(made ?? "", ID);
  assert.notEqual(made, newRequestKey(insecure));
  const throws = {
    randomUUID: (): `${string}-${string}-${string}-${string}-${string}` => {
      throw new Error("insecure");
    },
    getRandomValues: crypto.getRandomValues.bind(crypto),
  };
  assert.match(newRequestKey(throws) ?? "", ID);
  assert.equal(newRequestKey({}), null); // no crypto at all: sent without one, as before
});

function content(fields: Record<string, string>, key?: string): string {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  if (key) data.set("request_key", key);
  return formContent(data);
}

test("a retry with the same content keeps its key; any change gets a new one", () => {
  // The API refuses a key reused with other content: turning on Recall after a lost answer
  // must send a new request, not replay "Sent to 1" for a notice that never asked anyone back.
  let n = 0;
  const make = (): string => `key-${++n}`;
  const first = keyFor(null, content({ message: "Gate at 9" }), make);
  assert.deepEqual(first?.key, "key-1");
  assert.equal(keyFor(first, content({ message: "Gate at 9" }, "key-1"), make), first);
  assert.equal(keyFor(first, content({ message: "Gate at 9", recall: "on" }), make)?.key, "key-2");
  assert.equal(keyFor(first, content({ message: "Gate at 8" }), make)?.key, "key-3");
  const none = keyFor(null, "x", () => null);
  assert.equal(none, null);
});

test("form content is the same string whatever the field order, without the key", () => {
  assert.equal(
    content({ title: "Mess", hostel_ids: "a", body: "Paneer" }, KEY),
    content({ body: "Paneer", title: "Mess", hostel_ids: "a" }),
  );
  const two = new FormData();
  two.append("hostel_ids", "a");
  two.append("hostel_ids", "b");
  const one = new FormData();
  one.append("hostel_ids", "a");
  assert.notEqual(formContent(two), formContent(one));
});
