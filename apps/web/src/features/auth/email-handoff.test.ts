import assert from "node:assert/strict";
import { test } from "node:test";

import { handEmail, takeEmail } from "./email-handoff.ts";

function memoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

test("an email handed to the next page is read once, trimmed and lower-cased", () => {
  const storage = memoryStorage();
  handEmail(storage, "verify", " Riya@GEU.ac.in ");
  assert.equal(takeEmail(storage, "verify"), "riya@geu.ac.in");
  assert.equal(takeEmail(storage, "verify"), null);
  assert.equal(storage.data.size, 0);
});

test("each hand-off has its own slot: sign-in, verify and reset don't read each other's", () => {
  const storage = memoryStorage();
  handEmail(storage, "sign-in", "a@geu.ac.in");
  handEmail(storage, "verify", "b@geu.ac.in");
  assert.equal(takeEmail(storage, "reset"), null);
  assert.equal(takeEmail(storage, "verify"), "b@geu.ac.in");
  assert.equal(takeEmail(storage, "sign-in"), "a@geu.ac.in");
});

test("a stored value that isn't an email is ignored and removed", () => {
  const storage = memoryStorage();
  storage.setItem("lumiback.sign-in-email", "<script>x</script>");
  assert.equal(takeEmail(storage, "sign-in"), null);
  assert.equal(storage.data.size, 0);
});

test("blocked storage never throws", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  handEmail(broken, "verify", "riya@geu.ac.in");
  assert.equal(takeEmail(broken, "verify"), null);
});
