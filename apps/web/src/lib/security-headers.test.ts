import assert from "node:assert/strict";
import { test } from "node:test";

import {
  contentSecurityPolicy,
  headerRoutes,
  newNonce,
  SECURITY_HEADERS,
} from "./security-headers.ts";

const header = (key: string): string | undefined =>
  SECURITY_HEADERS.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

/** directive name -> its sources, from a policy string. */
function directives(policy: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    assert.ok(!found.has(name), `${name} appears twice`);
    found.set(name, sources);
  }
  return found;
}

const NONCE = "bm9uY2UtZm9yLXRlc3Rz";
const API = "https://lumiback-api.example.onrender.com";
const production = directives(contentSecurityPolicy(NONCE, { dev: false, apiOrigin: API }));
const development = directives(
  contentSecurityPolicy(NONCE, { dev: true, apiOrigin: "http://127.0.0.1:8000" }),
);

test("scripts run only from this site and with this response's nonce, never inline or eval", () => {
  const scripts = production.get("script-src") ?? [];
  assert.ok(scripts.includes(`'nonce-${NONCE}'`), scripts.join(" "));
  assert.ok(scripts.includes("'strict-dynamic'")); // Next's own chunks load from nonced scripts
  assert.ok(!scripts.includes("'unsafe-inline'"));
  assert.ok(!scripts.includes("'unsafe-eval'"));
  assert.ok(!scripts.some((s) => s === "*" || s === "https:" || s === "data:"));
});

test("only development allows eval (React's dev error stacks need it)", () => {
  assert.ok((development.get("script-src") ?? []).includes("'unsafe-eval'"));
  assert.ok(!(development.get("script-src") ?? []).includes("'unsafe-inline'"));
});

test("no plugins, no <base> hijack, forms post only here, and no other site frames a page", () => {
  assert.deepEqual(production.get("object-src"), ["'none'"]);
  assert.deepEqual(production.get("base-uri"), ["'self'"]);
  assert.deepEqual(production.get("form-action"), ["'self'"]);
  // Clickjacking of sign-out, share and approve buttons.
  assert.deepEqual(production.get("frame-ancestors"), ["'self'"]);
  assert.deepEqual(production.get("default-src"), ["'self'"]);
});

test("the browser talks to this site and the API's own origin; map tiles come from OpenStreetMap", () => {
  // App calls and the live view's stream go through this app's /api routes; the gate kiosk
  // polls the API directly (KioskScreen), so its origin, and nothing wider, is allowed too.
  assert.deepEqual(production.get("connect-src"), ["'self'", API]);
  assert.ok((development.get("connect-src") ?? []).includes("http://127.0.0.1:8000"));
  for (const policy of [production, development]) {
    const connect = policy.get("connect-src") ?? [];
    assert.ok(
      !connect.some((s) => s === "*" || s === "https:" || s === "http:"),
      connect.join(" "),
    );
  }
  const images = production.get("img-src") ?? [];
  assert.ok(images.includes("https://tile.openstreetmap.org"), images.join(" "));
  assert.ok(images.includes("data:")); // Leaflet's own CSS icons
  assert.ok(!images.includes("*") && !images.includes("https:"));
});

test("the policy carries the nonce it was built with, and each nonce is fresh", () => {
  assert.match(contentSecurityPolicy("abc123", { dev: false, apiOrigin: API }), /'nonce-abc123'/);
  const a = newNonce();
  const b = newNonce();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9+/]{16,}={0,2}$/);
});

test("the static headers leave the CSP to the proxy, which adds the per-request nonce", () => {
  // Two places setting Content-Security-Policy would race (next.config headers vs proxy.ts).
  assert.equal(header("Content-Security-Policy"), undefined);
});

test("browsers without frame-ancestors still refuse to frame a page", () => {
  assert.equal(header("X-Frame-Options"), "SAMEORIGIN");
});

test("responses are never MIME-sniffed", () => {
  assert.equal(header("X-Content-Type-Options"), "nosniff");
});

test("a link to another site sends only the origin", () => {
  assert.equal(header("Referrer-Policy"), "strict-origin-when-cross-origin");
});

test("location is for this site only; camera and microphone for nobody", () => {
  const policy = new Map(
    (header("Permissions-Policy") ?? "").split(",").map((p) => {
      const [name, value] = p.trim().split("=");
      return [name, value] as const;
    }),
  );
  assert.equal(policy.get("geolocation"), "(self)"); // sharing, gate check-out, office help
  assert.equal(policy.get("camera"), "()");
  assert.equal(policy.get("microphone"), "()");
  assert.equal(policy.get("payment"), "()");
});

test("the update feed is cached at most 5 minutes; every path keeps the security headers", () => {
  const routes = headerRoutes({ production: false });
  const all = routes.find((r) => r.source === "/:path*");
  assert.deepEqual(all?.headers, SECURITY_HEADERS);
  const feed = routes.filter((r) => r.source === "/app/android.json");
  assert.equal(feed.length, 1);
  // The feed's rule is the same in a production build.
  assert.deepEqual(
    headerRoutes({ production: true }).filter((r) => r.source === "/app/android.json"),
    feed,
  );
  const cache = feed[0].headers.find((h) => h.key === "Cache-Control")?.value ?? "";
  const parts = new Map(
    cache.split(",").map((p) => {
      const [k, v] = p.trim().split("=");
      return [k, v ?? ""] as const;
    }),
  );
  // Browsers revalidate every time; a CDN (Cloudflare, Vercel) may hold it 5 minutes at most,
  // so a new build, a security fix included, reaches phones within minutes.
  assert.equal(parts.get("max-age"), "0");
  assert.ok(parts.has("must-revalidate"));
  assert.ok(Number(parts.get("s-maxage")) > 0 && Number(parts.get("s-maxage")) <= 300, cache);
  // Only the feed gets this rule: no other route sets Cache-Control.
  const others = routes.filter((r) => r.source !== "/app/android.json");
  assert.ok(others.every((r) => !r.headers.some((h) => h.key.toLowerCase() === "cache-control")));
});

const everyPath = (production: boolean): { key: string; value: string }[] =>
  headerRoutes({ production }).find((r) => r.source === "/:path*")?.headers ?? [];
const hsts = (production: boolean): string | undefined =>
  everyPath(production).find((h) => h.key.toLowerCase() === "strict-transport-security")?.value;

test("production tells browsers to use https only, for this host and those under it, without preloading", () => {
  const parts = (hsts(true) ?? "").split(";").map((p) => p.trim().toLowerCase());
  const maxAge = parts.find((p) => p.startsWith("max-age="))?.slice("max-age=".length) ?? "";
  assert.match(maxAge, /^\d+$/);
  assert.ok(Number(maxAge) >= 31_536_000, `max-age ${maxAge} is under a year`);
  assert.ok(parts.includes("includesubdomains"));
  // Preloading is a decision for the whole parent domain and is slow to undo.
  assert.ok(!parts.includes("preload"));
  // The other four headers are still sent.
  for (const expected of SECURITY_HEADERS) assert.ok(everyPath(true).includes(expected));
  assert.equal(everyPath(true).length, SECURITY_HEADERS.length + 1);
});

test("development sends no HSTS (plain http on localhost)", () => {
  assert.equal(hsts(false), undefined);
  // And it is not one of the headers every environment sends.
  assert.equal(header("Strict-Transport-Security"), undefined);
});
