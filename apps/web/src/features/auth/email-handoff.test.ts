import assert from "node:assert/strict";
import { test } from "node:test";

import { clearHandoffs, forgetWhenDone, handEmail, takeEmail } from "./email-handoff.ts";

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
  clearHandoffs(broken);
});

test("signing out clears every slot, and leaves the tab's other storage alone", () => {
  const storage = memoryStorage();
  handEmail(storage, "sign-in", "a@geu.ac.in");
  handEmail(storage, "verify", "b@geu.ac.in");
  handEmail(storage, "reset", "c@geu.ac.in");
  storage.setItem("lumiback.send-here", "1");
  clearHandoffs(storage);
  assert.deepEqual([...storage.data.keys()], ["lumiback.send-here"]);
});

test("a step that succeeds forgets the hand-off; a refusal keeps it for a reload", async () => {
  let forgotten = 0;
  const forget = (): void => void forgotten++;
  const done = (state: { verified?: string; error?: string }): boolean => Boolean(state.verified);

  const refused = await forgetWhenDone(async () => ({ error: "Wrong code" }), done, forget);
  assert.deepEqual(refused, { error: "Wrong code" });
  assert.equal(forgotten, 0);

  await forgetWhenDone(async () => ({ verified: "riya@geu.ac.in" }), done, forget);
  assert.equal(forgotten, 1);

  // Signed in: the Server Action's redirect to Today reaches the client as a rejection.
  const redirect = new Error("NEXT_REDIRECT");
  await assert.rejects(
    forgetWhenDone(
      async () => {
        throw redirect;
      },
      done,
      forget,
    ),
    (error) => error === redirect,
  );
  assert.equal(forgotten, 2);
});
