import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

// Next reads proxy.ts's `config` statically, so the matcher has to stay a literal there. Read it
// from the source instead of importing proxy.ts (which pulls in server-only modules).
const source = readFileSync(new URL("./proxy.ts", import.meta.url), "utf8");
const literal = /matcher:\s*\[\s*("(?:[^"\\]|\\.)*")\s*,?\s*\]/.exec(source)?.[1];
assert.ok(literal, "proxy.ts config.matcher not found");
const config = { matcher: [JSON.parse(literal) as string] };

// Next's own matcher check (next/experimental/testing/server). Its module wants the global
// AsyncLocalStorage that the Next runtime normally provides.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const testing = createRequire(import.meta.url)("next/experimental/testing/server") as {
  unstable_doesMiddlewareMatch: (args: { config: typeof config; url: string }) => boolean;
};
const runsOn = (url: string): boolean => testing.unstable_doesMiddlewareMatch({ config, url });

test("the proxy skips the update feed, so a session refresh never rides on its cacheable response", () => {
  // security-headers.ts marks /app/android.json `public, s-maxage=300`; refreshed session cookies
  // set on it could be stored by a shared cache and handed to someone else.
  assert.equal(runsOn("/app/android.json"), false);
  assert.equal(runsOn("/app/android.json?v=12"), false);
});

test("the proxy skips .well-known, so Android's App Links check gets the file and nothing else", () => {
  // Android wants assetlinks.json as plain JSON with no redirect; the proxy would add a session
  // refresh (cookies, a wait on the API) and a page's CSP to it.
  assert.equal(runsOn("/.well-known/assetlinks.json"), false);
  // Only that folder: a gate link's own page and look-alike paths still go through the proxy.
  for (const url of ["/g/abc.123.XYZ", "/well-known/assetlinks.json", "/home/.well-known"]) {
    assert.equal(runsOn(url), true, url);
  }
});

test("the proxy still runs on pages, actions and API paths that need the session and the CSP nonce", () => {
  for (const url of [
    "/",
    "/home",
    "/sign-in",
    "/admin/people",
    "/api/outings",
    "/app",
    "/whats-new",
  ]) {
    assert.equal(runsOn(url), true, url);
  }
});

test("the proxy still skips the build's own files", () => {
  for (const url of ["/_next/static/chunks/a.js", "/_next/image?url=%2Fog.png&w=64&q=75"]) {
    assert.equal(runsOn(url), false, url);
  }
});

test("the proxy runs on image and manifest paths, so a missing one's not-found page has the CSP", () => {
  // It never refreshes a session on them (isAssetPath in lib/refresh-policy.ts).
  for (const url of [
    "/icon.svg",
    "/og.png",
    "/app/logo.png",
    "/manifest.webmanifest",
    "/favicon.ico",
    "/no-such-file.png",
  ]) {
    assert.equal(runsOn(url), true, url);
  }
});
