import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { androidFiles, VARIANTS } from "../../plugins/with-app-icon";
import {
  notificationExtent,
  resolve,
  resolvedPalette,
  ROOT,
  svgSources,
  VARIANT_IDS,
  WEB,
} from "../../scripts/app-icon/build";
import { jobs as renderJobs } from "../../scripts/app-icon/render";

// The launcher icon art (scripts/app-icon): the committed files are what the generator writes,
// at the sizes Android needs, in colours that come from the themes. Art only reaches phones in a
// native build, so a slip here is expensive.
const mobile = join(__dirname, "..", "..");

/** Width, height and colour type from a PNG's IHDR chunk (no image library). */
function pngHeader(file: string): { width: number; height: number; colourType: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  expect(bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colourType: bytes[25]! };
}
const RGBA = 6;

describe("icon files", () => {
  it("are the generator's six variants, in the plugin's order", () => {
    expect(VARIANT_IDS).toEqual(VARIANTS.map((v) => v.id));
  });

  it("match the generator byte for byte (edit build.js, then run it)", () => {
    // Includes the website's favicon, apps/web/src/app/icon.svg.
    for (const [rel, text] of Object.entries(svgSources())) {
      expect([rel, readFileSync(join(ROOT, rel), "utf8")]).toEqual([rel, text]);
    }
  });

  it("never use Expo's own icon names, which its icon mod overwrites and deletes", () => {
    for (const { path } of androidFiles()) {
      expect(path.split("/").pop()).not.toMatch(/^ic_launcher/);
    }
    // Five densities of two layers, and the two legacy icons, per variant; one VectorDrawable.
    expect(androidFiles()).toHaveLength(6 * 5 * 2 + 6 * 2 + 1);
  });

  it("are all rendered, each at its pixel size", () => {
    for (const { path, size } of androidFiles()) {
      const file = join(mobile, "assets/app-icon/android", path);
      expect([path, existsSync(file)]).toEqual([path, true]);
      if (size == null) continue;
      const png = pngHeader(file);
      expect([path, png.width, png.height]).toEqual([path, size, size]);
      if (!path.endsWith("_background.png")) expect([path, png.colourType]).toEqual([path, RGBA]);
    }
    for (const f of ["foreground.png", "background.png", "monochrome.png"]) {
      const png = pngHeader(join(mobile, "assets/app-icon/expo", f));
      expect([f, png.width, png.height]).toEqual([f, 1024, 1024]);
    }
  });

  it("include sign-in's mark, one per theme from its dark foreground, rendered at 160 px", () => {
    // render.js draws it with the icons; a run limited to assets/app-icon would leave it stale.
    for (const theme of ["gate", "led", "dusk"]) {
      const out = join(mobile, `assets/mark/seam-${theme}.png`);
      const j = renderJobs().find((x: { out: string }) => x.out === out);
      expect([theme, j?.src, j?.px, j?.alpha]).toEqual([
        theme,
        `${theme}-dark/foreground.svg`,
        160,
        true,
      ]);
      const png = pngHeader(out);
      expect([theme, png.width, png.height, png.colourType]).toEqual([theme, 160, 160, RGBA]);
    }
  });

  it("draw the notification mark inside the 24 dp grid's 2 dp padding", () => {
    const box = notificationExtent();
    expect(Math.min(box.minX, box.minY)).toBeGreaterThanOrEqual(2);
    expect(Math.max(box.maxX, box.maxY)).toBeLessThanOrEqual(22);
  });
});

describe("icon palette provenance", () => {
  type Ref =
    | { kind: "tok"; theme: string; mode: string; name: string }
    | { kind: "web"; theme: string; mode: string; prop: string }
    | { kind: "mix"; a: Ref; b: Ref; t: number }
    | { kind: "approved"; hex: string; note: string };
  const tokens = JSON.parse(
    readFileSync(join(mobile, "src/ui/theme-tokens.json"), "utf8"),
  ) as Record<string, Record<string, Record<string, string>>>;
  const css = readFileSync(join(ROOT, "apps/web/src/app/globals.css"), "utf8");
  const palette = resolvedPalette() as Record<string, Record<string, { hex: string; ref: Ref }>>;
  const entries = Object.entries(palette).flatMap(([id, colours]) =>
    Object.entries(colours).map(([key, c]) => ({ at: `${id}.${key}`, ...c })),
  );

  const token = (ref: Ref): string => {
    if (ref.kind !== "tok") throw new Error(`a mix of ${ref.kind}, not of two tokens`);
    return tokens[ref.theme]![ref.mode]![ref.name]!;
  };
  const blend = (a: string, b: string, t: number): string => {
    const ch = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [ca, cb] = [ch(a), ch(b)];
    const out = ca.map((c, i) => Math.round(c + (cb[i]! - c) * t));
    return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  };

  it("covers all six variants", () => {
    expect(Object.keys(palette)).toEqual(VARIANTS.map((v) => v.id));
    expect(entries.length).toBeGreaterThan(60);
  });

  it.each(entries.map((e) => [e.at, e] as const))("%s comes from a theme token", (_at, e) => {
    switch (e.ref.kind) {
      case "tok":
        expect(e.hex).toBe(token(e.ref));
        break;
      case "web": {
        // The value must really be one of that custom property's values in the website's CSS.
        expect(e.hex).toBe(WEB[`${e.ref.theme}/${e.ref.mode}/${e.ref.prop}` as keyof typeof WEB]);
        const values = [...css.matchAll(new RegExp(`${e.ref.prop}:\\s*(#[0-9a-fA-F]{6})`, "g"))];
        expect(values.map((m) => m[1]!.toLowerCase())).toContain(e.hex);
        break;
      }
      case "mix":
        expect(e.hex).toBe(blend(token(e.ref.a), token(e.ref.b), e.ref.t));
        break;
      case "approved":
        break;
    }
    expect(resolve(e.ref)).toBe(e.hex);
  });

  it("draws with no colour outside the palette (no hand-typed hex in the art)", () => {
    const own = (id: string) => new Set(Object.values(palette[id]!).map((c) => c.hex));
    const any = new Set(entries.map((e) => e.hex));
    for (const [rel, text] of Object.entries(svgSources())) {
      // The themed and notification layers are flat by Android's rules: only their alpha counts.
      if (/\/(monochrome|notification)\.svg$|\.xml$/.test(rel)) continue;
      const id = VARIANT_IDS.find((v: string) => rel.includes(`/svg/${v}`));
      const allowed = id ? own(id) : any; // the favicon draws two variants
      const hexes: string[] = (text as string).match(/#[0-9a-fA-F]{6}\b/g) ?? [];
      const used = [...new Set(hexes.map((h) => h.toLowerCase()))];
      expect([rel, used.filter((h) => !allowed.has(h))]).toEqual([rel, []]);
    }
  });

  it("has exactly the two approved literals of spec Q13, until the owner decides", () => {
    const approved = entries.filter((e) => e.ref.kind === "approved");
    expect(approved.map((e) => [e.at, e.hex])).toEqual([
      ["led-light.lo1", "#c8440f"],
      ["dusk-light.lo2", "#6a3270"],
    ]);
  });
});
