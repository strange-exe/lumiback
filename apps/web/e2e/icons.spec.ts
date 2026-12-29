import { expect, test, type APIResponse } from "./fixtures";

/**
 * Browsers fetch icons out of band, so no console error or axe rule catches a missing or broken
 * one: fetch every declared icon and check its bytes (DESIGN.md favicon rule).
 */
test.use({ storageState: { cookies: [], origins: [] } });

/**
 * The email logo (backend/app/email_templates.py): the lantern (owner, 2026-12-01). It was the
 * install icon until Seam (2026-12-29) and stays for the emails.
 */
const EMAIL_LOGO = "/icons/lantern-192.png";
/** Gate glass page colour (a light tab or page the favicon sits on). */
const PAPER = "#f3f0e8";
/**
 * Gate glass tokens the Seam mark is drawn in (apps/mobile/scripts/app-icon/build.js): the light
 * variant's lower half (scan) and the dark variant's tile (hero).
 */
const SCAN = "#0a6f73";
const HERO = "#08171a";
/** Light and dark browser tabs and pages the favicon has to hold on. */
const LIGHT_GROUNDS = ["#ffffff", PAPER];
const DARK_GROUNDS = ["#000000", "#202124"];

type Png = { width: number; height: number; opaque: boolean };

/** Width, height and alpha from a PNG's signature and IHDR chunk; fails on anything else. */
async function readPng(response: APIResponse, label: string): Promise<Png> {
  expect(response.status(), label).toBe(200);
  expect(response.headers()["content-type"], label).toContain("image/png");
  const bytes = await response.body();
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(bytes.subarray(0, 8).equals(signature), `${label}: not a PNG`).toBe(true);
  expect(bytes.subarray(12, 16).toString("latin1"), `${label}: no IHDR`).toBe("IHDR");
  const colourType = bytes[25];
  // 0 grey, 2 RGB: no alpha channel. A palette (3) may carry transparency in tRNS, so it isn't opaque.
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    opaque: colourType === 0 || colourType === 2,
  };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the favicon is Seam and holds on light and dark tabs at 16 px", async ({ page, request }) => {
  await page.goto("/");
  const href = await page.locator('head link[rel="icon"]').first().getAttribute("href");
  expect(href, "no <link rel=icon>").toBeTruthy();
  const response = await request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("image/svg+xml");
  const svg = (await response.body()).toString("latin1");
  expect(svg.startsWith("<svg"), "not an SVG").toBe(true);
  expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(svg), "non-ASCII bytes in the favicon").toBe(true);
  expect(svg).toContain('viewBox="18 18 72 72"');
  expect(svg).toContain("@media (prefers-color-scheme: dark)");
  for (const token of [SCAN, HERO]) expect(svg, `favicon lacks ${token}`).toContain(token);

  // Draw it at 16 px, as a tab does, and read the pixels. The tile is Gate light or Gate dark
  // with the browser's scheme, so on a tab of the same brightness the tile blends in and the mark
  // must carry it: enough of its pixels at 3:1 against the tab. Safari ignores
  // prefers-color-scheme in favicons and shows the light tile on dark tabs too, so that tile
  // must hold on dark grounds.
  const draw = (scheme: "light" | "dark") =>
    page.emulateMedia({ colorScheme: scheme }).then(() =>
      page.evaluate(async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 16;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 16, 16);
        const data = ctx.getImageData(0, 0, 16, 16).data;
        const out: { hex: string; alpha: number }[] = [];
        for (let i = 0; i < data.length; i += 4) {
          const rgb = [data[i]!, data[i + 1]!, data[i + 2]!];
          out.push({
            hex: "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join(""),
            alpha: data[i + 3]!,
          });
        }
        return out;
      }, href!),
    );
  /** Opaque pixels at 3:1 or more against the ground: about 30 of 256 on the light tile. */
  const holding = (pixels: { hex: string; alpha: number }[], ground: string) =>
    pixels.filter((p) => p.alpha === 255 && contrast(p.hex, ground) >= 3).length;
  const MARK = 20;

  const light = await draw("light");
  const at = (x: number, y: number) => light[y * 16 + x]!;
  expect(at(0, 8).alpha, "the tile's edge pixel is see-through").toBe(255);
  for (const ground of LIGHT_GROUNDS) {
    expect(holding(light, ground), `light mark on ${ground}`).toBeGreaterThanOrEqual(MARK);
  }
  for (const ground of DARK_GROUNDS) {
    expect(contrast(at(2, 8).hex, ground), `light tile on ${ground}`).toBeGreaterThanOrEqual(3);
  }
  const dark = await draw("dark");
  for (const ground of DARK_GROUNDS) {
    expect(holding(dark, ground), `dark mark on ${ground}`).toBeGreaterThanOrEqual(MARK);
  }
});

test("the apple-touch icon is an opaque 180 px square", async ({ page, request }) => {
  await page.goto("/");
  const href = await page.locator('head link[rel="apple-touch-icon"]').first().getAttribute("href");
  expect(href, "no apple-touch-icon").toBeTruthy();
  const png = await readPng(await request.get(href!), href!);
  // iOS paints transparent pixels black, so the tile must be opaque.
  expect(png).toEqual({ width: 180, height: 180, opaque: true });
});

test("installable: the manifest's icons are served at their declared sizes", async ({
  request,
}) => {
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  const body = (await manifest.json()) as {
    name: string;
    display: string;
    icons: { src: string; sizes: string; type: string; purpose: string }[];
  };
  expect(body).toMatchObject({ name: "Lumiback", display: "standalone" });
  expect(body.icons.map((i) => i.purpose).sort()).toEqual(["any", "any", "maskable"]);
  expect(body.icons.map((i) => i.sizes).sort()).toEqual(["192x192", "512x512", "512x512"]);
  for (const icon of body.icons) {
    expect(icon.type).toBe("image/png");
    const png = await readPng(await request.get(icon.src), icon.src);
    const [width, height] = icon.sizes.split("x").map(Number);
    expect({ width: png.width, height: png.height }, icon.src).toEqual({ width, height });
    // A maskable icon is cropped to a shape by the platform: it must fill the square.
    if (icon.purpose === "maskable") expect(png.opaque, `${icon.src} has transparency`).toBe(true);
  }
});

test("emails show the lantern, and the retired icons are gone", async ({ request }) => {
  const png = await readPng(await request.get(EMAIL_LOGO), EMAIL_LOGO);
  expect({ width: png.width, height: png.height }).toEqual({ width: 192, height: 192 });
  // The pre-lantern icons (owner, 2026-12-01: nothing should use them any more).
  for (const old of ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png"]) {
    expect((await request.get(old)).status(), old).toBe(404);
  }
});
