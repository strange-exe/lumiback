import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { themeColor, THEMES, type ThemeName } from "./theme.ts";

/**
 * The colour themes as globals.css defines them: every theme x mode is one complete block of
 * CSS variables (gate on :root, the others under [data-theme]), and every pair the app shows
 * text or a control on passes WCAG 2.2 AA there.
 */
const CSS = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const DARK = "@media (prefers-color-scheme: dark)";
type Mode = "light" | "dark";

interface Rule {
  media: string | null;
  selectors: string[];
  body: string;
}

/** Flat list of rules with the @media they sit in (enough for the token blocks). */
function rules(css: string): Rule[] {
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of css) {
    if (ch === "{") {
      // The selector is what follows the last statement (an @import, a declaration).
      stack.push((buf.split(";").pop() ?? "").trim());
      buf = "";
    } else if (ch === "}") {
      const prelude = stack.pop() ?? "";
      if (!prelude.startsWith("@")) {
        out.push({
          media: stack.find((s) => s.startsWith("@media")) ?? null,
          selectors: prelude.split(",").map((s) => s.trim()),
          body: buf,
        });
      }
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

function palette(theme: ThemeName, mode: Mode): Map<string, string> {
  const selector = `[data-theme="${theme}"]`;
  const found = rules(CSS).filter(
    (r) =>
      r.selectors.includes(selector) &&
      (mode === "dark" ? r.media === DARK : r.media === null) &&
      /--page\s*:/.test(r.body),
  );
  assert.equal(found.length, 1, `one ${theme}/${mode} token block`);
  const vars = new Map<string, string>();
  for (const decl of found[0].body.split(";")) {
    const m = /^\s*(--[\w-]+|color-scheme)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
    if (m) vars.set(m[1], m[2]);
  }
  return vars;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `${hex} is an opaque #rrggbb colour`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** [text or control, background, minimum]: 4.5 for text, 3 for large figures and controls. */
const PAIRS: [string, string, number][] = [
  ["--ink", "--page", 4.5],
  ["--ink", "--surface", 4.5],
  ["--ink", "--raised", 4.5],
  ["--muted", "--surface", 4.5],
  ["--muted", "--page", 4.5],
  ["--link", "--surface", 4.5],
  ["--link", "--page", 4.5],
  ["--on-accent", "--accent", 4.5],
  // Secondary buttons and chips: link-coloured words on the soft accent fill.
  ["--link", "--accent-soft", 4.5],
  ["--ink", "--accent-soft", 4.5],
  ["--on-board", "--board", 4.5],
  ["--board-muted", "--board", 4.5],
  ["--led", "--board", 3],
  ["--led-danger", "--board", 3],
  ["--led-good", "--board", 3],
  ["--out-text", "--out-soft", 4.5],
  ["--out-text", "--surface", 4.5],
  ["--ink", "--out-soft", 4.5],
  ["--good", "--good-soft", 4.5],
  ["--danger", "--danger-soft", 4.5],
  ["--warn", "--warn-soft", 4.5],
  ["--danger", "--surface", 4.5],
  ["--good", "--surface", 4.5],
  ["--field", "--surface", 3],
  // The office tab row's end rule without its fade (globals.css .tab-strip).
  ["--field", "--page", 3],
  ["--focus", "--page", 3],
  ["--focus", "--surface", 3],
  ["--on-hero", "--hero", 4.5],
  ["--hero-accent", "--hero", 3],
];

const MODES: Mode[] = ["light", "dark"];

test("every theme and mode defines the same complete set of tokens", () => {
  const names = (t: ThemeName, m: Mode) => [...palette(t, m).keys()].sort().join(" ");
  const reference = names("gate", "light");
  for (const { id } of THEMES) {
    for (const mode of MODES) assert.equal(names(id, mode), reference, `${id}/${mode}`);
  }
  for (const token of [
    "--link",
    "--focus",
    "--out-text",
    "--out-soft",
    "--led-ghost",
    // Ambient light, layered glass and the hero's states (.claude/specs/redesign.md 2.4 to 2.6).
    "--ambient-a",
    "--ambient-b",
    "--hero-ambient",
    "--hero-focus",
    "--hero-hover",
    "--hero-edge",
    "--glass-pane",
    "--glass-bar",
    "--glass-edge",
  ]) {
    assert.ok(reference.split(" ").includes(token), `${token} is a token`);
  }
});

/** A colour as three sRGB channels (0 to 255) and an alpha (0 to 1), from #rrggbb or #rrggbbaa. */
type Rgba = { rgb: [number, number, number]; alpha: number };

function parse(hex: string): Rgba {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  assert.ok(m, `${hex} is a #rrggbb or #rrggbbaa colour`);
  const rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgba["rgb"];
  return { rgb, alpha: m[2] ? parseInt(m[2], 16) / 255 : 1 };
}

/** Paints `layers` in order over an opaque `base` (source-over, in sRGB, as browsers do). */
function composite(base: string, ...layers: string[]): [number, number, number] {
  const under = parse(base);
  assert.equal(under.alpha, 1, `${base} is opaque`);
  return layers.reduce<[number, number, number]>((acc, hex) => {
    const { rgb, alpha } = parse(hex);
    return acc.map((c, i) => rgb[i] * alpha + c * (1 - alpha)) as [number, number, number];
  }, under.rgb);
}

function lum([r, g, b]: [number, number, number]): number {
  const [lr, lg, lb] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Text and controls on each layer, over that layer's worst-case backdrop (redesign.md 2.4, 2.5
 * and section 6, new test 1). L0 is the page with both ambient fields at their peak; only these
 * may sit on it. Field borders and status-tone text need L1 or an opaque surface (e2e/glass.spec.ts
 * enforces where they sit).
 */
const L0_TEXT = ["--ink", "--muted", "--link", "--accent-text", "--out-text"];
const L1_TEXT = [...L0_TEXT, "--good", "--warn", "--danger"];
const L1_CONTROLS = ["--field", "--focus"];

for (const { id } of THEMES) {
  for (const mode of MODES) {
    test(`${id}/${mode}: every layer's text and controls pass AA over its worst backdrop`, () => {
      const p = palette(id, mode);
      const v = (name: string): string => {
        const value = p.get(name);
        assert.ok(value, `${id}/${mode} defines ${name}`);
        return value;
      };
      const fg = (name: string) => composite(v(name));
      const failures: string[] = [];
      const check = (label: string, f: [number, number, number], bg: number[], min: number) => {
        const r = contrast(f, bg as [number, number, number]);
        if (r < min) failures.push(`${label}: ${r.toFixed(2)} < ${min}`);
      };

      // L0: the page under each ambient field at its peak, alone and both together (the dot is
      // decorative texture). Alone counts too: in dark, field B is a deep tint that, laid over
      // A, hides how far A alone lifts the page under muted text. "A+B" is B painted over A,
      // which is what `.ambient::before` draws (B is its first, so top, layer; glass-css.test
      // pins that order).
      const fields = [
        ["A", [v("--ambient-a")]],
        ["B", [v("--ambient-b")]],
        ["A+B", [v("--ambient-a"), v("--ambient-b")]],
      ] as const;
      for (const [f, lit] of fields) {
        const l0 = composite(v("--page"), ...lit);
        for (const t of L0_TEXT) check(`L0 (${f}) ${t}`, fg(t), l0, 4.5);
        check(`L0 (${f}) --focus`, fg("--focus"), l0, 3);
      }

      // L1: the pane over the dot plus the fields (the strictest point of the page).
      for (const [f, lit] of fields) {
        const l1 = composite(v("--dot"), ...lit, v("--glass-pane"));
        for (const t of L1_TEXT) check(`L1 (${f}) ${t}`, fg(t), l1, 4.5);
        for (const t of L1_CONTROLS) check(`L1 (${f}) ${t}`, fg(t), l1, 3);
      }

      // L2 and L3: bars and sheets over arbitrary content, so over pure black and pure white.
      // Light bars are 0.92 (eb), the app's glassBar: at 0.90 Dusk light's --warn over pure
      // black was 4.40 (it needs 0.914), so the owner moved the web to the app's value.
      for (const under of ["#000000", "#ffffff"]) {
        const bar = composite(under, v("--glass-bar"));
        for (const t of L1_TEXT) check(`L2 over ${under} ${t}`, fg(t), bar, 4.5);
        for (const t of L1_CONTROLS) check(`L2 over ${under} ${t}`, fg(t), bar, 3);
      }

      // The landing hero: --hero with its ambient fields (no photo: owner, 2026-12-29).
      const hero = composite(v("--hero"), v("--hero-ambient"));
      check("hero --on-hero", fg("--on-hero"), hero, 4.5);
      const hover = composite(v("--hero"), v("--hero-ambient"), v("--hero-hover"));
      check("hero --on-hero on --hero-hover", fg("--on-hero"), hover, 4.5);
      check("hero --hero on --hero-accent (primary label)", fg("--hero"), fg("--hero-accent"), 4.5);
      check("hero --hero-accent (large h1, primary fill)", fg("--hero-accent"), hero, 3);
      check("hero --hero-focus", fg("--hero-focus"), hero, 3);
      const edge = composite(v("--hero"), v("--hero-ambient"), v("--hero-edge"));
      check("hero --hero-edge (secondary border)", edge, hero, 3);

      // The landing header once it sticks: the L2 bar over the light or dark page.
      const header = composite(v("--page"), v("--glass-bar"));
      for (const t of ["--ink", "--link"]) check(`header ${t}`, fg(t), header, 4.5);
      check("header --focus", fg("--focus"), header, 3);

      assert.deepEqual(failures, []);
    });

    test(`${id}/${mode}: ambient, glass and hero-state tokens are their sources plus an alpha`, () => {
      const p = palette(id, mode);
      const src = (name: string): string => {
        const value = p.get(name);
        assert.match(value ?? "", /^#[0-9a-f]{6}$/, `${name} is an opaque #rrggbb source`);
        return value!;
      };
      const dark = mode === "dark";
      const want: Record<string, string> = {
        // Stronger ambient light (owner, 2026-12-30): A 0.32 light (LED light 0.28), 0.20 dark;
        // B is --out-soft at 0.60 light and 0.72 dark.
        "--ambient-a": src("--accent-glow") + (dark ? "33" : id === "led" ? "47" : "52"),
        "--ambient-b": src("--out-soft") + (dark ? "b8" : "99"),
        "--hero-ambient": src("--hero-accent") + "3d",
        "--hero-focus": src("--hero-accent"),
        "--hero-hover": src("--on-hero") + "1f",
        "--hero-edge": src("--on-hero") + "8c",
        "--glass-pane": src("--surface") + "b8",
        "--glass-bar": src("--surface") + (dark ? "f5" : "eb"),
        "--glass-edge": dark ? "#ffffff14" : "#ffffff8c",
      };
      for (const [token, value] of Object.entries(want)) {
        assert.equal(p.get(token), value, `${id}/${mode} ${token}`);
      }
      // LED light's link is the tightest text on L0 (4.65 under field A): A must not get stronger.
      if (id === "led" && !dark) assert.ok(parse(p.get("--ambient-a")!).alpha <= 0x47 / 255);
    });
  }
}

test("Gate glass is also the :root default (no attribute, or an unknown one)", () => {
  for (const media of [null, DARK]) {
    const gate = rules(CSS).filter(
      (r) => r.media === media && r.selectors.includes('[data-theme="gate"]'),
    );
    assert.ok(
      gate.some((r) => r.selectors.includes(":root")),
      `${media ?? "light"}: gate's block is :root`,
    );
  }
});

for (const { id } of THEMES) {
  for (const mode of MODES) {
    test(`${id}/${mode}: text and controls pass AA`, () => {
      const p = palette(id, mode);
      const failures = PAIRS.flatMap(([fg, bg, min]) => {
        const r = ratio(p.get(fg) ?? "", p.get(bg) ?? "");
        return r >= min ? [] : [`${fg} on ${bg}: ${r.toFixed(2)} < ${min}`];
      });
      assert.deepEqual(failures, []);
      assert.equal(p.get("color-scheme"), mode);
    });

    test(`${id}/${mode}: the browser bar colours match the page and the board`, () => {
      const p = palette(id, mode);
      const pick = (which: "page" | "board") =>
        themeColor(id, which).find((c) => c.media.includes(mode))?.color;
      assert.equal(pick("page"), p.get("--page"));
      assert.equal(pick("board"), p.get("--board"));
    });
  }
}

/** Every rule that isn't a theme's token block (those hold --page). */
const OTHER_RULES = rules(CSS).filter((r) => !/--page\s*:/.test(r.body));

/** The three channels of a literal colour, or null when it isn't one we can read. */
function channels(literal: string): number[] | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(literal);
  if (hex) {
    const h = hex[1].length <= 4 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(literal);
  return rgb ? rgb.slice(1, 4).map(Number) : null;
}

test("outside the theme blocks every literal colour is a neutral: hues come from the tokens", () => {
  const hued = OTHER_RULES.flatMap((r) =>
    (r.body.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).flatMap((literal) => {
      const c = channels(literal);
      return c && new Set(c).size > 1 ? [`${r.selectors.join(", ")}: ${literal}`] : [];
    }),
  );
  assert.deepEqual(hued, []);
});

test("LED night's animated glows stay LED's", () => {
  const unscoped = OTHER_RULES.filter(
    (r) =>
      /color-mix\(\s*in srgb,\s*var\(--accent\)/.test(r.body) &&
      !r.selectors.every((s) => s.startsWith('[data-theme="led"]')),
  ).map((r) => r.selectors.join(", "));
  assert.deepEqual(unscoped, []);
  // The stage's breathing glow and scan band: no content (so nothing drawn) in other themes.
  const fx = OTHER_RULES.filter((r) => r.selectors.some((s) => s.includes(".led-stage-fx::")));
  assert.ok(fx.length >= 2, "the glow and the scan band exist");
  for (const r of fx) assert.ok(r.selectors.every((s) => s.startsWith('[data-theme="led"]')));
});

test("no component casts an accent glow inline (a Tailwind value can't be scoped to LED night)", () => {
  const src = new URL("../", import.meta.url);
  const inline = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
    .filter((file) =>
      /color-mix\(\s*in[_\s]srgb,\s*var\(--accent\)/.test(
        readFileSync(new URL(file.replaceAll("\\", "/"), src), "utf8"),
      ),
    );
  assert.deepEqual(inline, []);
  // The landing page's primary button keeps its glow in LED night only, from globals.css.
  assert.ok(
    OTHER_RULES.some((r) => r.selectors.includes('[data-theme="led"] .hero-primary')),
    "LED night's hero-primary glow",
  );
});

test("links use the link role, and the live map's person is the theme's signal colour", () => {
  const accentText = OTHER_RULES.filter((r) => r.body.includes("var(--accent-text)")).map((r) =>
    r.selectors.join(", "),
  );
  assert.deepEqual(accentText, [], "text in the accent colour is --link (or --out-text)");
  const dot = OTHER_RULES.filter((r) =>
    r.selectors.some((s) => s === ".live-dot" || s === ".live-accuracy"),
  );
  assert.equal(dot.length, 2);
  for (const r of dot) {
    // Gate glass's accent is ink (a button fill), not a hue: the dot would read as a black blob.
    assert.doesNotMatch(r.body, /var\(--accent\)/, r.selectors.join(", "));
    assert.match(r.body, /var\(--led\)/, r.selectors.join(", "));
  }
  const halo = /@keyframes live-halo\s*\{([\s\S]*?)\n\}/.exec(CSS);
  assert.ok(halo, "the live dot's halo");
  assert.doesNotMatch(halo[1], /var\(--accent\)/);
});
