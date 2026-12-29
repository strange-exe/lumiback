import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The install icons the web manifest names, and the favicon. The icons are rendered from the app
 * icon's SVGs (apps/mobile/scripts/app-icon/render.js), so a missing or wrongly sized file would
 * only show up on someone's home screen. manifest.ts imports "@/" paths that node --test can't
 * resolve, so its icon list is read as text.
 */
const MANIFEST = readFileSync(new URL("./manifest.ts", import.meta.url), "utf8");
const PUBLIC = new URL("../../public/", import.meta.url);

function icons(): { src: string; sizes: string }[] {
  return [...MANIFEST.matchAll(/src:\s*"([^"]+)",\s*sizes:\s*"([^"]+)"/g)].map((m) => ({
    src: m[1]!,
    sizes: m[2]!,
  }));
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: URL): string {
  const bytes = readFileSync(file);
  assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG");
  assert.equal(bytes.subarray(12, 16).toString("latin1"), "IHDR");
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

test("the manifest names the Seam icons, with a maskable one", () => {
  assert.deepEqual(
    icons().map((i) => i.src),
    ["/icons/seam-192.png", "/icons/seam-512.png", "/icons/seam-maskable-512.png"],
  );
  assert.match(MANIFEST, /purpose: "maskable"/);
});

test("every manifest icon exists in public/ at its declared size", () => {
  for (const { src, sizes } of icons()) {
    const file = new URL(`.${src}`, PUBLIC);
    assert.ok(existsSync(file), `${src} is missing`);
    assert.equal(pngSize(file), sizes, src);
  }
});

test("the email logo stays", () => {
  // backend/app/email_templates.py still links lantern-192.png.
  assert.ok(existsSync(new URL("./icons/lantern-192.png", PUBLIC)));
});

test("the favicon is Seam, light or dark with the browser", () => {
  const svg = readFileSync(new URL("./icon.svg", import.meta.url), "utf8");
  assert.match(svg, /viewBox="18 18 72 72"/);
  assert.match(svg, /@media \(prefers-color-scheme: dark\)/);
  assert.equal(pngSize(new URL("./apple-icon.png", import.meta.url)), "180x180");
});
