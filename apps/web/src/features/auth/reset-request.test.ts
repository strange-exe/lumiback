import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LINK_RESENT,
  linkSent,
  linkSentText,
  NEED_EMAIL,
  RESET_EMAIL_KEY,
  rememberResetEmail,
  resetRequest,
  takeResetEmail,
} from "./reset-request.ts";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("sends only the email, trimmed and lower-cased", () => {
  assert.deepEqual(resetRequest(form({ email: " Riya@GEU.ac.in " })), {
    email: "riya@geu.ac.in",
  });
});

test("never sends a code or a password, even if a stale form posts them", () => {
  const result = resetRequest(
    form({ email: "riya@geu.ac.in", code: "482915", password: "harbour-lantern-71" }),
  );
  assert.deepEqual(result, { email: "riya@geu.ac.in" });
});

test("asks for the email when it is missing or not an email, and keeps what was typed", () => {
  assert.deepEqual(resetRequest(form({})), { error: NEED_EMAIL, fields: { email: "" } });
  assert.deepEqual(resetRequest(form({ email: "riya" })), {
    error: NEED_EMAIL,
    fields: { email: "riya" },
  });
});

test("a sent request answers with the address in the form state, not in a URL", () => {
  assert.deepEqual(linkSent("new.student+1@geu.ac.in"), {
    error: null,
    sentTo: "new.student+1@geu.ac.in",
  });
});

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

test("the sign-in lockout hands its email to the reset page once, in this tab only", () => {
  const storage = memoryStorage();
  rememberResetEmail(storage, " Riya@GEU.ac.in ");
  assert.equal(takeResetEmail(storage), "riya@geu.ac.in");
  assert.equal(takeResetEmail(storage), null); // read once, then gone
  assert.equal(storage.data.size, 0);
});

test("a stored value that isn't an email is ignored and removed", () => {
  const storage = memoryStorage();
  storage.setItem(RESET_EMAIL_KEY, "<img src=x onerror=alert(1)>");
  assert.equal(takeResetEmail(storage), null);
  assert.equal(storage.data.size, 0);
});

test("storage that throws (private mode, blocked) just means no prefill", () => {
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
  rememberResetEmail(broken, "riya@geu.ac.in");
  assert.equal(takeResetEmail(broken), null);
});

test("the sent page says a link (not a code) is coming, for 1 hour, newest only, check junk", () => {
  const text = linkSentText("riya@geu.ac.in");
  assert.match(text, /riya@geu\.ac\.in/);
  assert.match(text, /link/);
  assert.match(text, /1 hour/);
  assert.match(text, /newest/);
  assert.match(text, /Junk/);
  assert.doesNotMatch(text, /code/i);
});

test("a resend says a new link is coming and that older ones stop working", () => {
  assert.match(LINK_RESENT, /new link/);
  assert.match(LINK_RESENT, /older/);
  assert.doesNotMatch(LINK_RESENT, /code/i);
});
