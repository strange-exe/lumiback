import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  JOIN_OPEN_GRAPH,
  OPEN_GRAPH_BASE,
  PUBLIC_PAGES,
  robotsFor,
  siteOrigin,
  sitemapFor,
} from "./site.ts";

test("the site's address is the deployed origin unless WEB_URL says otherwise", () => {
  assert.equal(siteOrigin(undefined), "https://lumiback.abhinesh.codes");
  assert.equal(siteOrigin(""), "https://lumiback.abhinesh.codes");
  assert.equal(siteOrigin("http://localhost:3000/"), "http://localhost:3000");
  assert.equal(siteOrigin("https://example.test/some/path"), "https://example.test");
});

test("a WEB_URL that isn't an http(s) address fails loudly", () => {
  assert.throws(() => siteOrigin("javascript:alert(1)"), /WEB_URL/);
  assert.throws(() => siteOrigin("not a url"), /WEB_URL/);
});

test("robots.txt lets crawlers read every page, so they see each private page's noindex", () => {
  // A Disallow would hide the noindex tag, and Google can then list the bare URL anyway.
  const robots = robotsFor("https://lumiback.abhinesh.codes");
  assert.deepEqual(robots.rules, { userAgent: "*", allow: "/", disallow: ["/api/"] });
  assert.equal(robots.sitemap, "https://lumiback.abhinesh.codes/sitemap.xml");
});

test("the sitemap lists exactly the public pages, as full addresses", () => {
  assert.deepEqual(
    sitemapFor("https://lumiback.abhinesh.codes").map((entry) => entry.url),
    PUBLIC_PAGES.map((path) => `https://lumiback.abhinesh.codes${path === "/" ? "" : path}`),
  );
  assert.deepEqual([...PUBLIC_PAGES], ["/", "/privacy", "/download", "/whats-new", "/join"]);
});

const app = (file: string): string =>
  readFileSync(new URL(`../app/${file}`, import.meta.url), "utf8");
const NOINDEX = /robots:\s*\{\s*index:\s*false/;

test("signed-in pages, share links and one-time links are kept out of search results", () => {
  for (const file of [
    "(app)/layout.tsx", // a student's own pages
    "(admin)/admin/layout.tsx", // the hostel office
    "watch/[id]/page.tsx", // a live share link
    "g/[code]/page.tsx", // a gate's QR code
    "kiosk/page.tsx",
    "set-password/page.tsx", // one-time link
    "verify/page.tsx", // carries the email address in its URL
  ]) {
    assert.match(app(file), NOINDEX, file);
  }
});

test("the public pages stay indexable", () => {
  for (const file of [
    "layout.tsx",
    "page.tsx",
    "privacy/page.tsx",
    "download/page.tsx",
    "whats-new/page.tsx",
    "join/page.tsx",
    "sign-in/page.tsx",
  ]) {
    assert.doesNotMatch(app(file), NOINDEX, file);
  }
});

test("every link preview carries the 1200x630 card, which exists and stays small", () => {
  assert.deepEqual(OPEN_GRAPH_BASE.images, [
    { url: "/og.png", width: 1200, height: 630, alt: "Lumiback: head out, get back safe" },
  ]);
  const png = readFileSync(new URL("../../public/og.png", import.meta.url));
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length < 300_000, `${png.length} bytes`);
});

test("a shared /join link previews as an invitation, not as the gate copy", () => {
  // The page's openGraph replaces the layout's whole, so it must keep the card image itself.
  assert.deepEqual(JOIN_OPEN_GRAPH.images, OPEN_GRAPH_BASE.images);
  assert.equal(JOIN_OPEN_GRAPH.siteName, "Lumiback");
  assert.equal(JOIN_OPEN_GRAPH.title, "Follow someone home on Lumiback");
  assert.equal(JOIN_OPEN_GRAPH.url, "/join");
  assert.match(JOIN_OPEN_GRAPH.description, /approve/);
  assert.doesNotMatch(JOIN_OPEN_GRAPH.description, /gate/i);
  // And the page really uses it, for both the preview and its own description.
  const join = app("join/page.tsx");
  assert.match(join, /openGraph: JOIN_OPEN_GRAPH/);
  assert.match(join, /description: JOIN_OPEN_GRAPH\.description/);
});
