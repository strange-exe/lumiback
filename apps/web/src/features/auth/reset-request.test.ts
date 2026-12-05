import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LINK_RESENT,
  linkSentPath,
  linkSentText,
  NEED_EMAIL,
  resetRequest,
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

test("the sent page keeps the email in the query string, encoded", () => {
  assert.equal(
    linkSentPath("new.student+1@geu.ac.in"),
    "/forgot-password?sent=1&email=new.student%2B1%40geu.ac.in",
  );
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
