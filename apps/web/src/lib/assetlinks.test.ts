import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { headerRoutes } from "./security-headers.ts";

/**
 * public/.well-known/assetlinks.json: what lets Android open a gate link
 * (https://lumiback.abhinesh.codes/g/...) in the Lumiback app without asking. Android fetches
 * it when the app is installed or updated and compares the app's signing certificate with the
 * list. Format: https://developer.android.com/training/app-links/configure-assetlinks
 */
const text = readFileSync(
  new URL("../../public/.well-known/assetlinks.json", import.meta.url),
  "utf8",
);
const statements = JSON.parse(text) as {
  relation: string[];
  target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
}[];

const mobile = JSON.parse(
  readFileSync(new URL("../../../mobile/app.json", import.meta.url), "utf8"),
) as { expo: { android: { package: string } } };

test("it names the Android app, and only that, as allowed to open the site's links", () => {
  assert.equal(statements.length, 1);
  const [statement] = statements;
  assert.deepEqual(statement?.relation, ["delegate_permission/common.handle_all_urls"]);
  assert.equal(statement?.target.namespace, "android_app");
  assert.equal(statement?.target.package_name, mobile.expo.android.package);
});

test("every signing certificate is a SHA-256 fingerprint in the form Android expects", () => {
  const prints = statements[0]?.target.sha256_cert_fingerprints ?? [];
  assert.ok(prints.length >= 1, "at least one certificate");
  for (const print of prints) assert.match(print, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(new Set(prints).size, prints.length, "no certificate twice");
});

test("the waking Worker answers with the same statements while the site sleeps", () => {
  // infra/web-wake/worker.js serves its own copy, because Android up to 14 checks once, at
  // install, and a sleeping site would fail that check. The Worker's test compares the two
  // copies in full; this one fails here too when only this file changes.
  const worker = readFileSync(
    new URL("../../../../infra/web-wake/worker.js", import.meta.url),
    "utf8",
  );
  assert.ok(worker.includes(`"${statements[0]?.target.package_name}"`), "package name");
  for (const print of statements[0]?.target.sha256_cert_fingerprints ?? []) {
    assert.ok(worker.includes(`"${print}"`), `${print} is missing from worker.js`);
  }
});

test("it is served as a plain file: no header rule of its own, and never a secret", () => {
  // Next serves /public files by extension (application/json here) with no redirect. The only
  // header rule that reaches it is the site-wide one.
  const sources = headerRoutes({ production: true }).map((route) => route.source);
  assert.deepEqual(sources, ["/:path*", "/app/android.json"]);
  assert.doesNotMatch(text, /PRIVATE|password|keystore/i);
});
