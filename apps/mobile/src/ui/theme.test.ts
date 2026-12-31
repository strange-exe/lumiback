import { readFileSync } from "fs";
import { join } from "path";
import { createElement } from "react";
import * as RN from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { setPrefs } from "@/lib/prefs";
import {
  appearanceSummary,
  avatarColours,
  DEFAULT_THEME,
  dock,
  fonts,
  layout,
  palettes,
  space,
  themes,
  type,
  useColors,
  useGlow,
  type Colors,
} from "@/ui/theme";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));

/** WCAG relative luminance of #rrggbb (any alpha byte is ignored: these are opaque pairs). */
function lum(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

type Key = keyof Colors;
/**
 * The pairs the token contract checks (.claude/tasks/theme-tokens.json), each with the WCAG
 * minimum it needs: 4.5 for text, 3 for icons, input borders, focus rings and Scan's edge.
 */
const PAIRS: [Key, Key, number][] = [
  ["ink", "page", 4.5],
  ["ink", "surface", 4.5],
  ["muted", "surface", 4.5],
  ["muted", "page", 4.5],
  ["link", "surface", 4.5],
  ["link", "page", 4.5],
  ["onAccent", "accent", 4.5],
  ["onBoard", "board", 4.5],
  ["boardMuted", "board", 4.5],
  ["led", "board", 4.5],
  ["ledDanger", "board", 4.5],
  ["ledGood", "board", 4.5],
  ["outText", "outSoft", 4.5],
  ["outText", "surface", 4.5],
  ["good", "goodSoft", 4.5],
  ["danger", "dangerSoft", 4.5],
  ["warn", "warnSoft", 4.5],
  ["danger", "surface", 4.5],
  ["onDock", "dock", 4.5],
  ["dockMuted", "dock", 4.5],
  ["onHero", "hero", 4.5],
  ["heroAccent", "hero", 4.5],
  ["onScan", "scan", 3],
  ["field", "surface", 3],
  ["scan", "page", 3],
  ["focus", "page", 3],
  ["focus", "surface", 3],
];

const NAMES = ["gate", "led", "dusk"] as const;

/** #rrggbb or #rrggbbaa as [r, g, b, alpha 0..1]. */
function rgba(hex: string): [number, number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const a = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
  return [r!, g!, b!, a];
}

/** A translucent colour laid over an opaque one (source-over in sRGB), as opaque #rrggbb. */
function over(fg: string, bg: string): string {
  const [fr, fgG, fb, a] = rgba(fg);
  const [br, bgG, bb] = rgba(bg);
  const mix = (f: number, b: number): string =>
    Math.round(f * a + b * (1 - a))
      .toString(16)
      .padStart(2, "0");
  return `#${mix(fr, br)}${mix(fgG, bgG)}${mix(fb, bb)}`;
}

/**
 * A backdrop under the ambient fields at their peak: A alone, B alone, and both (B over A). Each
 * counts: in dark, field B is a deep tint that, laid over A, hides how far A alone lifts the page.
 */
const LIT = {
  A: (p: Colors, backdrop: string): string => over(p.ambientA, backdrop),
  B: (p: Colors, backdrop: string): string => over(p.ambientB, backdrop),
  "A+B": (p: Colors, backdrop: string): string => over(p.ambientB, over(p.ambientA, backdrop)),
};

const TEXT: Key[] = ["ink", "muted", "link", "accentText", "outText"];
const STATUS: Key[] = ["good", "warn", "danger"];

/** [what, foreground, its backdrop, minimum] for one palette, per layer (spec section 6, test 1). */
function layerPairs(p: Colors): [string, string, string, number][] {
  const pairs: [string, string, string, number][] = Object.entries(LIT).flatMap(
    ([f, lit]): [string, string, string, number][] => {
      const L0 = lit(p, p.page);
      const L1 = over(p.glassPane, lit(p, p.dot));
      return [
        // L0, the page with ambient light: only plain text and the focus ring may sit on it.
        ...TEXT.map((k): [string, string, string, number] => [`${k} on L0 (${f})`, p[k], L0, 4.5]),
        [`focus on L0 (${f})`, p.focus, L0, 3],
        // L1, a pane over the lit dot grid: controls and status words sit here.
        ...[...TEXT, ...STATUS].map((k): [string, string, string, number] => [
          `${k} on L1 (${f})`,
          p[k],
          L1,
          4.5,
        ]),
        [`field on L1 (${f})`, p.field, L1, 3],
        [`focus on L1 (${f})`, p.focus, L1, 3],
      ];
    },
  );
  pairs.push(
    // The sign-in band: hero with its ambient light.
    ["onHero on hero ambient", p.onHero, over(p.heroAmbient, p.hero), 4.5],
    ["heroAccent on hero ambient", p.heroAccent, over(p.heroAmbient, p.hero), 3],
  );
  // L2 bars and L3 sheets, over anything: pure black and pure white bound it.
  for (const [name, backdrop] of [
    ["black", "#000000"],
    ["white", "#ffffff"],
  ] as const) {
    const bar = over(p.glassBar, backdrop);
    for (const k of [...TEXT, ...STATUS]) pairs.push([`${k} on L2 over ${name}`, p[k], bar, 4.5]);
    pairs.push([`field on L2 over ${name}`, p.field, bar, 3]);
    pairs.push([`focus on L2 over ${name}`, p.focus, bar, 3]);
    const dockFill = over(p.dockGlass, backdrop);
    pairs.push([`onDock on the dock over ${name}`, p.onDock, dockFill, 4.5]);
    pairs.push([`dockMuted on the dock over ${name}`, p.dockMuted, dockFill, 4.5]);
  }
  return pairs;
}

/**
 * The website's --accent-glow per palette (apps/web/src/app/globals.css): field A's source. The
 * app has no accent-glow token of its own, so the test pins it here and checks the web file.
 */
const ACCENT_GLOW: Record<keyof typeof palettes, string> = {
  "gate/light": "#5fe0cf",
  "led/light": "#ffb08a",
  "dusk/light": "#ca94d6",
  "gate/dark": "#4fe3cf",
  "led/dark": "#ff9a6b",
  "dusk/dark": "#ca94d6",
};

describe("colour themes", () => {
  it("are Gate glass (the default), LED night and Dusk; only LED night glows", () => {
    expect(Object.keys(themes)).toEqual([...NAMES]);
    expect(DEFAULT_THEME).toBe("gate");
    expect(themes.gate.name).toBe("Gate glass");
    expect(themes.led.name).toBe("LED night");
    expect(themes.dusk.name).toBe("Dusk");
    expect(NAMES.filter((n) => themes[n].glow)).toEqual(["led"]);
  });

  it("give tests all six palettes, each with every token", () => {
    expect(Object.keys(palettes).sort()).toEqual(
      NAMES.flatMap((n) => [`${n}/dark`, `${n}/light`]).sort(),
    );
    const keys = Object.keys(palettes["gate/light"]).sort();
    for (const name of [
      "focus",
      "link",
      "outText",
      "outSoft",
      "scanShadow",
      "ambientA",
      "ambientB",
      "heroAmbient",
      "glassPane",
      "glassBar",
      "glassEdge",
    ]) {
      expect(keys).toContain(name);
    }
    for (const p of Object.values(palettes)) {
      expect(Object.keys(p).sort()).toEqual(keys);
      for (const [key, value] of Object.entries(p)) {
        if (key === "shadow" || key === "scanShadow")
          expect(value).toMatch(/^0 \d+px \d+px rgba\(/);
        else if (key === "scrim") expect(value).toMatch(/^rgba\(\d+, \d+, \d+, 0\.\d+\)$/);
        else expect(value).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
      }
    }
  });

  it("match the owner-approved token contract exactly: every token of all six palettes", () => {
    // theme-tokens.json is the contract's themes (.claude/tasks/theme-tokens.json, which isn't
    // in the repo), checked in so a token can't drift while still passing its contrast minimum.
    const contract = JSON.parse(
      readFileSync(join(__dirname, "theme-tokens.json"), "utf8"),
    ) as Record<string, { name: string; glow: boolean; light: Colors; dark: Colors }>;
    expect(Object.keys(contract)).toEqual([...NAMES]);
    for (const name of NAMES) {
      const { light, dark, ...meta } = contract[name]!;
      expect({ name: themes[name].name, glow: themes[name].glow }).toEqual(meta);
      expect(palettes[`${name}/light`]).toEqual(light);
      expect(palettes[`${name}/dark`]).toEqual(dark);
    }
  });

  it("use the contract's values (spot checks)", () => {
    expect(palettes["gate/light"]).toMatchObject({
      page: "#f3f0e8",
      accent: "#15252c",
      led: "#056068",
      link: "#141c22",
      outText: "#08626b",
    });
    expect(palettes["gate/dark"]).toMatchObject({ accent: "#e3ebe7", scan: "#3fd2c0" });
    expect(palettes["led/light"]).toMatchObject({ accent: "#e8501a", ledGhost: "#1111130f" });
    expect(palettes["dusk/light"]).toMatchObject({ accent: "#94539a", outText: "#333881" });
    expect(palettes["dusk/dark"]).toMatchObject({ scan: "#b478c2", onScan: "#16161f" });
  });

  for (const [theme, p] of Object.entries(palettes)) {
    it(`${theme}: every contract pair meets its contrast minimum`, () => {
      const failing = PAIRS.filter(([fg, bg, min]) => ratio(p[fg], p[bg]) < min).map(
        ([fg, bg, min]) => `${fg} on ${bg}: ${ratio(p[fg], p[bg]).toFixed(2)} < ${min}`,
      );
      expect(failing).toEqual([]);
    });

    it(`${theme}: text on ambient light and on each glass layer meets its minimum`, () => {
      const failing = layerPairs(p)
        .filter(([, fg, bg, min]) => ratio(fg, bg) < min)
        .map(([what, fg, bg, min]) => `${what}: ${ratio(fg, bg).toFixed(2)} < ${min}`);
      expect(failing).toEqual([]);
    });
  }
});

describe("Profile's avatar", () => {
  it("stands out from the page in every palette, its initials readable on it", () => {
    for (const [name, c] of Object.entries(palettes)) {
      const { fill, ink } = avatarColours(c, name.endsWith("/dark"));
      expect([name, ratio(fill, c.page) >= 3]).toEqual([name, true]);
      expect([name, ratio(ink, fill) >= 4.5]).toEqual([name, true]);
    }
  });

  it("keeps the light themes' dark disc exactly as it was", () => {
    for (const [name, c] of Object.entries(palettes)) {
      if (name.endsWith("/light"))
        expect(avatarColours(c, false)).toEqual({ fill: c.hero, ink: c.onHero });
    }
  });
});

describe("ambient light and glass tokens", () => {
  const dark = (key: string): boolean => key.endsWith("/dark");

  it("are their source token plus a fixed alpha byte, so the hex can't drift", () => {
    for (const [key, p] of Object.entries(palettes) as [keyof typeof palettes, Colors][]) {
      const night = dark(key);
      expect({ key, ambientA: p.ambientA }).toEqual({
        key,
        // Stronger ambient light (owner, 2026-12-30): 0.32 light (LED light 0.28), 0.20 dark.
        ambientA: ACCENT_GLOW[key] + (night ? "33" : key === "led/light" ? "47" : "52"),
      });
      expect({ key, ambientB: p.ambientB }).toEqual({
        key,
        // outSoft at 0.60 light, 0.72 dark (a deep tint in dark).
        ambientB: `${p.outSoft}${night ? "b8" : "99"}`,
      });
      expect({ key, heroAmbient: p.heroAmbient }).toEqual({
        key,
        heroAmbient: `${p.heroAccent}3d`,
      });
      expect({ key, glassPane: p.glassPane }).toEqual({ key, glassPane: `${p.surface}b8` });
      // 0.92 in light, not the spec's 0.90: at 0.90 Dusk light's warn is 4.39 over black.
      expect({ key, glassBar: p.glassBar }).toEqual({
        key,
        glassBar: `${p.surface}${night ? "f5" : "eb"}`,
      });
      expect({ key, glassEdge: p.glassEdge }).toEqual({
        key,
        glassEdge: night ? "#ffffff14" : "#ffffff8c",
      });
      expect({ key, dockGlass: p.dockGlass }).toEqual({ key, dockGlass: `${p.dock}e6` });
    }
  });

  it("take field A from the website's accent glow, palette by palette", () => {
    const css = readFileSync(join(__dirname, "../../../web/src/app/globals.css"), "utf8");
    // The six theme blocks list it in this order: Gate, LED, Dusk light, then the same dark.
    const glows = [...css.matchAll(/--accent-glow:\s*(#[0-9a-f]{6});/g)].map((m) => m[1]);
    expect(glows.slice(0, 6)).toEqual([
      ACCENT_GLOW["gate/light"],
      ACCENT_GLOW["led/light"],
      ACCENT_GLOW["dusk/light"],
      ACCENT_GLOW["gate/dark"],
      ACCENT_GLOW["led/dark"],
      ACCENT_GLOW["dusk/dark"],
    ]);
  });

  it("keep dark mode dark outdoors: the lit page no brighter than Phase 1's brightest", () => {
    // Phase 1 capped the alpha at 0.14; its brightest lit page was Gate night with both fields
    // overlapping, relative luminance 0.0354. Stronger light (2026-12-30) uses a deep field B at
    // a higher alpha, so the cap is now on what the eye gets: luminance, under each field alone
    // and both together.
    for (const [key, p] of Object.entries(palettes)) {
      if (!dark(key)) continue;
      for (const lit of Object.values(LIT)) {
        expect({ key, bright: lum(lit(p, p.page)) <= 0.035 }).toEqual({ key, bright: true });
      }
    }
  });

  it("keep bars and sheets at least 0.88 opaque in light and 0.95 in dark", () => {
    for (const [key, p] of Object.entries(palettes)) {
      expect(rgba(p.glassBar)[3]).toBeGreaterThanOrEqual(dark(key) ? 0.95 : 0.88);
      expect(rgba(p.dockGlass)[3]).toBeGreaterThanOrEqual(0.9);
    }
  });
});

describe("the type scale", () => {
  it("is the Major Third from 16 (small 14 the one step off it), in whole dp", () => {
    expect(
      Object.fromEntries(
        Object.entries(type).map(([step, s]) => [step, [s.fontSize, s.lineHeight]]),
      ),
    ).toEqual({
      caption: [13, 20],
      eyebrow: [13, 20],
      small: [14, 20],
      label: [14, 20],
      body: [16, 24],
      headline: [20, 28],
      subtitle: [25, 32],
      title: [31, 36],
      display: [39, 44],
    });
    // 16 x 1.25^n, rounded: 13, 20, 25, 31, 39.
    for (const [step, n] of [
      ["caption", -1],
      ["headline", 1],
      ["subtitle", 2],
      ["title", 3],
      ["display", 4],
    ] as const) {
      expect(type[step].fontSize).toBe(Math.round(16 * 1.25 ** n));
    }
  });

  it("sets every line on the 4 dp grid, tight tracking on large steps, no weight above 600", () => {
    for (const s of Object.values(type)) {
      expect(s.lineHeight % 4).toBe(0);
      expect(Object.values(fonts)).toContain(s.fontFamily);
    }
    expect(type.display.letterSpacing).toBe(-0.8);
    expect(type.title.letterSpacing).toBe(-0.6);
    expect(type.subtitle.letterSpacing).toBe(-0.4);
    expect(type.headline.letterSpacing).toBe(-0.2);
    expect(type.caption.letterSpacing).toBe(0.13);
    // The eyebrow is the caption at 600: no 12 dp step.
    expect(type.eyebrow).toEqual({ ...type.caption, fontFamily: fonts.semibold });
    expect(type.label).toEqual({ ...type.small, fontFamily: fonts.semibold });
  });
});

describe("the 8 dp grid", () => {
  it("keeps space(n) = 4n and uses the Material compact margin and a 32 dp section gap", () => {
    expect(space(2)).toBe(8);
    expect(layout).toEqual({ gutter: 16, section: 32 });
  });

  it("puts the dock on the grid: a 64 dp pill, 8 dp up, Scan 56 in a 4 dp ring rising 24", () => {
    expect(dock).toEqual({ height: 64, lift: 8, scan: 56, ring: 4, rise: 24 });
  });
});

describe("appearanceSummary", () => {
  it("names the theme, then light or dark, for Profile's Appearance row", () => {
    expect(appearanceSummary("gate", "system")).toBe("Gate glass, match phone");
    expect(appearanceSummary("led", "dark")).toBe("LED night, dark");
    expect(appearanceSummary("dusk", "light")).toBe("Dusk, light");
  });
});

describe("useColors", () => {
  let tree: ReactTestRenderer | undefined;
  let seen: { colors: Colors; glow: boolean } | undefined;
  function Probe(): null {
    seen = { colors: useColors(), glow: useGlow() };
    return null;
  }

  afterEach(async () => {
    act(() => tree?.unmount());
    tree = undefined;
    await act(async () => setPrefs({ theme: "gate" }));
    jest.restoreAllMocks();
  });

  it("follows the chosen theme and the phone's light or dark setting", async () => {
    await act(async () => {
      tree = create(createElement(Probe));
    });
    expect(seen!.colors).toBe(palettes["gate/light"]);
    expect(seen!.glow).toBe(false);

    await act(async () => setPrefs({ theme: "dusk" }));
    expect(seen!.colors).toBe(palettes["dusk/light"]);

    await act(async () => setPrefs({ theme: "led" }));
    expect(seen!.colors).toBe(palettes["led/light"]);
    expect(seen!.glow).toBe(true);

    const scheme = jest.spyOn(RN, "useColorScheme").mockReturnValue("dark");
    try {
      act(() => tree!.update(createElement(Probe)));
      expect(seen!.colors).toBe(palettes["led/dark"]);
    } finally {
      scheme.mockReturnValue("light");
    }
  });
});
