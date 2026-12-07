import assert from "node:assert/strict";
import { test } from "node:test";

import { requestPath, safeNext, signInPath } from "./safe-next.ts";

test("a same-site path is kept, with its query", () => {
  assert.equal(safeNext("/admin/escalations"), "/admin/escalations");
  assert.equal(safeNext("/admin/people/3f9a?tab=outings"), "/admin/people/3f9a?tab=outings");
  assert.equal(safeNext("/share"), "/share");
});

test("the path handed back is the folded one, the same path the browser would go to", () => {
  assert.equal(safeNext("/admin/./escalations"), "/admin/escalations");
  assert.equal(safeNext("/x/../admin?tab=1#top"), "/admin?tab=1#top");
});

test("open-redirect payloads fall back (null)", () => {
  for (const payload of [
    "//evil.com",
    "//evil.com/admin",
    "/\\evil.com",
    "\\\\evil.com",
    "/admin\\..\\..\\evil",
    "https://evil.com",
    "http:/evil.com",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,hi",
    "evil.com",
    "%2F%2Fevil.com",
    // Dot segments a URL parser folds away, leaving "//evil.com" behind.
    "/..//evil.com",
    "/.//evil.com",
    "/a/..//evil.com",
    "/%2e%2e//evil.com",
    "/a/%2E%2E//evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "/ /evil.com",
    "",
    " /home",
  ]) {
    assert.equal(safeNext(payload), null, payload);
  }
});

test("anything that isn't one string falls back", () => {
  assert.equal(safeNext(undefined), null);
  assert.equal(safeNext(null), null);
  assert.equal(safeNext(["/admin", "//evil.com"]), null);
  assert.equal(safeNext(42), null);
});

test("sign-in itself and over-long paths fall back", () => {
  assert.equal(safeNext("/sign-in"), null);
  assert.equal(safeNext("/sign-in?next=%2Fadmin"), null);
  assert.equal(safeNext("/sign-in/"), null);
  assert.equal(safeNext("/a/../sign-in"), null);
  assert.equal(safeNext(`/${"a".repeat(600)}`), null);
});

test("the sign-in link carries the path, encoded, or nothing", () => {
  assert.equal(signInPath("/admin/escalations"), "/sign-in?next=%2Fadmin%2Fescalations");
  assert.equal(
    signInPath("/admin/requests?status=open"),
    "/sign-in?next=%2Fadmin%2Frequests%3Fstatus%3Dopen",
  );
  assert.equal(signInPath(null), "/sign-in");
  assert.equal(signInPath("//evil.com"), "/sign-in");
  // Landing on Today after sign-in is the default anyway.
  assert.equal(signInPath("/home"), "/sign-in");
});

test("the request's path keeps its query but drops Next's internal _rsc marker", () => {
  assert.equal(
    requestPath(new URL("http://localhost:3000/admin/escalations")),
    "/admin/escalations",
  );
  assert.equal(
    requestPath(new URL("http://localhost:3000/admin/requests?status=open&_rsc=abc12")),
    "/admin/requests?status=open",
  );
  assert.equal(requestPath(new URL("http://localhost:3000/share?_rsc=1")), "/share");
});
