// The launcher icon "Seam" v2 ("Split disc", picked 2026-12-29): a disc split in two along a
// glowing seam, the halves slid apart along it, rotated -18 deg. Writes the SVG sources for the
// six variants (colour theme x light or dark), the Android 13 themed (monochrome) layer as a
// VectorDrawable, the 24 dp notification icon and the website favicon.
//
// Every colour is a reference, not a hand-typed hex: a mobile theme token
// (src/ui/theme-tokens.json), a web-only token kept here with the CSS file it comes from, a
// channel-wise mix of two tokens, or one of two approved literals that are close to a mix but not
// equal to it (spec Q13). src/lib/app-icon-art.test.ts checks every one of them, and that the
// drawn SVGs use no other colour.
//
// Run: node apps/mobile/scripts/app-icon/build.js, then render.js for the PNGs. The output is
// deterministic (fixed number formatting, no dates); native-config.test.ts fails when the
// committed files drift from this script.
//
// Sizes: adaptive icon layers are 108x108 dp, of which the inner 72x72 dp shows
// (https://developer.android.com/develop/ui/views/launch/icon_design_adaptive). Notification icons
// are 24 dp, white on transparent (https://docs.expo.dev/versions/latest/sdk/notifications/).
/* global __dirname */
const fs = require("fs");
const path = require("path");

const TOKENS = require("../../src/ui/theme-tokens.json");

/** Repo root: the keys of svgSources() are relative to it. */
const ROOT = path.join(__dirname, "../../../..");
const SVG_DIR = "apps/mobile/assets/app-icon/svg";

// Geometry, in the 108 dp canvas: disc radius, half the gap, corner radius, slide, rotation.
const R = 24.5;
const G = 2.3;
const K = 2.8;
const D = 5.6;
const ROT = -18;
const f = (n) => +n.toFixed(3);

/** One half of the disc. sign -1 is the upper half (y < 0), +1 the lower; corners rounded by k. */
function half(sign, r, g, k) {
  const cy = g + k;
  const cx = Math.sqrt((r - k) ** 2 - cy ** 2);
  const s = r / (r - k);
  const y = (v) => f(v * sign);
  const sw = sign < 0 ? 1 : 0;
  return `M${f(-cx)} ${y(g)}A${k} ${k} 0 0 ${sw} ${f(-cx * s)} ${y(cy * s)}A${r} ${r} 0 0 ${sw} ${f(cx * s)} ${y(cy * s)}A${k} ${k} 0 0 ${sw} ${f(cx)} ${y(g)}Z`;
}
const UP = half(-1, R, G, K);
const DN = half(1, R, G, K);
// The slide is along the rotated x axis and symmetric, so (54, 54) stays the centre of mass.
const T = `translate(54 54) rotate(${ROT})`;

/** The highlight arc along the top of the upper half, at radius r. */
function arcUp(r) {
  const cy = G + K;
  const cx = (Math.sqrt((R - K) ** 2 - cy ** 2) * R) / (R - K);
  const yy = (-cy * R) / (R - K);
  const sc = r / R;
  return `M${f(-cx * sc)} ${f(yy * sc)}A${r} ${r} 0 0 1 ${f(cx * sc)} ${f(yy * sc)}`;
}

// Colour references -----------------------------------------------------------------------------

/** A mobile theme token: TOKENS[theme][mode][name]. */
const tok = (theme, mode, name) => ({ kind: "tok", theme, mode, name });

/**
 * Web-only tokens, with the value of the custom property in that theme and mode. The test checks
 * that each value really is one of that property's values in globals.css.
 */
const WEB = {
  // web --accent-glow (apps/web/src/app/globals.css), LED dark block
  "led/dark/--accent-glow": "#ff9a6b",
  // web --accent-glow (apps/web/src/app/globals.css), LED light block
  "led/light/--accent-glow": "#ffb08a",
};
const web = (theme, mode, prop) => ({ kind: "web", theme, mode, prop });

/** Channel-wise blend round(a + (b - a) * t) of two resolved colours. */
const mix = (a, b, t) => ({ kind: "mix", a, b, t });

/** An owner-approved hex that is close to, but not equal to, the mix in its note (spec Q13). */
const approved = (hex, note) => ({ kind: "approved", hex, note });

const hex2 = (n) => n.toString(16).padStart(2, "0");
function channels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** The hex a reference stands for. */
function resolve(ref) {
  switch (ref.kind) {
    case "tok": {
      const value = TOKENS[ref.theme]?.[ref.mode]?.[ref.name];
      if (typeof value !== "string" || !/^#[0-9a-f]{6}$/.test(value)) {
        throw new Error(`build.js: no colour token ${ref.theme}.${ref.mode}.${ref.name}`);
      }
      return value;
    }
    case "web": {
      const value = WEB[`${ref.theme}/${ref.mode}/${ref.prop}`];
      if (!value) throw new Error(`build.js: no web token ${ref.theme} ${ref.mode} ${ref.prop}`);
      return value;
    }
    case "mix": {
      const a = channels(resolve(ref.a));
      const b = channels(resolve(ref.b));
      return `#${a.map((c, i) => hex2(Math.round(c + (b[i] - c) * ref.t))).join("")}`;
    }
    case "approved":
      return ref.hex;
    default:
      throw new Error(`build.js: unknown colour reference ${JSON.stringify(ref)}`);
  }
}

// The six variants (ids as in plugins/with-app-icon.js). Colour keys: bg0/bg1 the tile gradient,
// tint an optional corner glow, bloom the halo, up0/up1 the upper half, rimC its rim, lo0..lo2
// the lower half, seam the seam's core, glow the seam's blur, shine the highlight arc along the
// upper rim (white in every theme: each theme's light "raised" token). The rest are opacities.
const COLOUR_KEYS = [
  "bg0",
  "bg1",
  "tint",
  "bloom",
  "up0",
  "up1",
  "rimC",
  "lo0",
  "lo1",
  "lo2",
  "seam",
  "glow",
  "shine",
];

function variants() {
  const gd = (n) => tok("gate", "dark", n);
  const gl = (n) => tok("gate", "light", n);
  const ld = (n) => tok("led", "dark", n);
  const ll = (n) => tok("led", "light", n);
  const dd = (n) => tok("dusk", "dark", n);
  const dl = (n) => tok("dusk", "light", n);
  const dark = { dark: 1, upO: [0.3, 0.72], rimO: 0.3 };
  const light = { dark: 0, upO: [1, 1], rimO: 1 };
  return {
    "gate-dark": {
      ...dark,
      bloomO: 0.32,
      bg0: gd("hero"),
      bg1: gd("page"),
      bloom: gd("heroAccent"),
      up0: gd("heroAccent"),
      up1: gd("scan"),
      rimC: gd("onHero"),
      lo0: gd("heroAccent"),
      lo1: gd("scan"),
      lo2: gd("accentSoft"),
      seam: gd("onHero"),
      glow: gd("heroAccent"),
      shine: gl("raised"),
    },
    "gate-light": {
      ...light,
      bloomO: 0.28,
      bg0: gl("surface"),
      bg1: gl("board"),
      bloom: gl("heroAccent"),
      up0: gl("heroAccent"),
      up1: mix(gl("heroAccent"), gl("led"), 0.3),
      rimC: mix(gl("heroAccent"), gl("led"), 0.6),
      lo0: gl("scan"),
      lo1: gl("outText"),
      lo2: gl("led"),
      seam: gl("raised"),
      glow: gl("heroAccent"),
      shine: gl("raised"),
    },
    "led-dark": {
      ...dark,
      bloomO: 0.32,
      bg0: ld("hero"),
      bg1: ld("page"),
      bloom: ld("accent"),
      up0: web("led", "dark", "--accent-glow"),
      up1: ld("accentText"),
      rimC: ld("onHero"),
      lo0: web("led", "dark", "--accent-glow"),
      lo1: ld("accent"),
      lo2: ld("accentSoft"),
      seam: ld("onHero"),
      glow: web("led", "dark", "--accent-glow"),
      shine: ll("raised"),
    },
    "led-light": {
      ...light,
      bloomO: 0.45,
      bg0: ll("surface"),
      bg1: ll("page"),
      bloom: web("led", "light", "--accent-glow"),
      up0: web("led", "light", "--accent-glow"),
      up1: ll("heroAccent"),
      rimC: mix(ll("heroAccent"), ll("accentText"), 0.6),
      lo0: ll("accent"),
      lo1: approved("#c8440f", "close to mix(accent, accentText, .5), which is #ce4513; Q13"),
      lo2: ll("accentText"),
      seam: ll("surface"),
      glow: ll("heroAccent"),
      shine: ll("raised"),
    },
    "dusk-dark": {
      ...dark,
      bloomO: 0.3,
      bg0: dd("hero"),
      bg1: dd("page"),
      tint: dd("accentSoft"),
      bloom: dd("heroAccent"),
      up0: dd("heroAccent"),
      up1: dd("accent"),
      rimC: dd("onHero"),
      lo0: dd("heroAccent"),
      lo1: dd("accent"),
      lo2: dd("accentSoft"),
      seam: dd("onHero"),
      glow: dd("focus"),
      shine: dl("raised"),
    },
    "dusk-light": {
      ...light,
      bloomO: 0.3,
      bg0: dl("surface"),
      bg1: dl("board"),
      tint: dl("accentSoft"),
      bloom: dl("heroAccent"),
      up0: dl("heroAccent"),
      up1: mix(dl("heroAccent"), dl("focus"), 0.3),
      rimC: mix(dl("heroAccent"), dl("focus"), 0.6),
      lo0: dl("accent"),
      lo1: dl("focus"),
      lo2: approved("#6a3270", "close to mix(focus, ink, .2), which is #693670; Q13"),
      seam: dl("raised"),
      glow: dl("heroAccent"),
      shine: dl("raised"),
    },
  };
}

/**
 * Every colour of every variant, resolved: { [variant]: { [key]: { hex, ref } } }. Pure: the
 * palette test recomputes each one from its reference.
 */
function resolvedPalette() {
  const out = {};
  const all = variants();
  for (const id of VARIANT_IDS) {
    const v = all[id];
    out[id] = {};
    for (const key of COLOUR_KEYS) {
      if (v[key]) out[id][key] = { hex: resolve(v[key]), ref: v[key] };
    }
  }
  return out;
}

/** A variant with its colours resolved to hex, ready to draw. */
function drawable(id) {
  const v = variants()[id];
  const out = { ...v };
  for (const key of COLOUR_KEYS) if (v[key]) out[key] = resolve(v[key]);
  return out;
}

// Drawing ---------------------------------------------------------------------------------------
// Each layer is { defs, body }, so the favicon can put both variants' defs outside the groups it
// hides with CSS.

function background(v, p) {
  const defs = `<linearGradient id="${p}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${v.bg0}"/><stop offset="1" stop-color="${v.bg1}"/></linearGradient>
${v.tint ? `<radialGradient id="${p}t" cx="0.2" cy="1" r="0.9"><stop offset="0" stop-color="${v.tint}" stop-opacity="${v.dark ? 0.9 : 0.7}"/><stop offset="1" stop-color="${v.tint}" stop-opacity="0"/></radialGradient>` : ""}
<radialGradient id="${p}m" cx="54" cy="54" r="40" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${v.bloom}" stop-opacity="${v.bloomO}"/><stop offset="0.55" stop-color="${v.bloom}" stop-opacity="${f(v.bloomO * 0.35)}"/><stop offset="1" stop-color="${v.bloom}" stop-opacity="0"/></radialGradient>`;
  const body = `<rect width="108" height="108" fill="url(#${p}b)"/>
${v.tint ? `<rect width="108" height="108" fill="url(#${p}t)"/>` : ""}
<rect width="108" height="108" fill="url(#${p}m)"/>`;
  return { defs, body };
}

function foreground(v, p) {
  const seamX = R - D - 1.2;
  const light = !v.dark;
  const defs = `<linearGradient id="${p}g" x1="0" y1="${-R}" x2="0" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${v.up0}" stop-opacity="${v.upO[0]}"/><stop offset="1" stop-color="${v.up1}" stop-opacity="${v.upO[1]}"/></linearGradient>
<linearGradient id="${p}s" x1="0" y1="0" x2="0" y2="${R}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${v.lo0}"/><stop offset="0.5" stop-color="${v.lo1}"/><stop offset="1" stop-color="${v.lo2}"/></linearGradient>
<linearGradient id="${p}h" x1="${-R}" y1="0" x2="${R}" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${v.shine}" stop-opacity="${light ? 0.9 : 0.85}"/><stop offset="0.55" stop-color="${v.shine}" stop-opacity="0.25"/><stop offset="1" stop-color="${v.shine}" stop-opacity="0"/></linearGradient>
<radialGradient id="${p}f" cx="0" cy="0" r="${R}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${v.seam}" stop-opacity="${light ? 0.65 : 0.45}"/><stop offset="1" stop-color="${v.seam}" stop-opacity="0"/></radialGradient>
<filter id="${p}bl" x="-50%" y="-300%" width="200%" height="700%"><feGaussianBlur stdDeviation="2.6"/></filter>
<filter id="${p}bl2" x="-50%" y="-300%" width="200%" height="700%"><feGaussianBlur stdDeviation="0.8"/></filter>
<clipPath id="${p}cu"><path d="${UP}"/></clipPath><clipPath id="${p}cd"><path d="${DN}"/></clipPath>`;
  const body = `<g transform="${T}">
 <g transform="translate(${-D} 0)">
  <path d="${DN}" fill="url(#${p}s)"/>
  <g clip-path="url(#${p}cd)"><ellipse cx="${D}" cy="0" rx="${R}" ry="8" fill="url(#${p}f)"/></g>
 </g>
 <g transform="translate(${D} 0)">
  <path d="${UP}" fill="url(#${p}g)"/>
  <g clip-path="url(#${p}cu)"><ellipse cx="${-D}" cy="0" rx="${R}" ry="9" fill="url(#${p}f)"/>
   <path d="${UP}" fill="none" stroke="${v.rimC}" stroke-opacity="${v.rimO}" stroke-width="${light ? 2.6 : 1.6}"/></g>
  <path d="${arcUp(R - (light ? 2.6 : 1.1))}" fill="none" stroke="url(#${p}h)" stroke-width="1.1" stroke-linecap="round"/>
 </g>
 <path d="M${-seamX} 0H${seamX}" stroke="${v.glow}" stroke-width="5.4" stroke-linecap="round" filter="url(#${p}bl)" opacity="${light ? 0.8 : 1}"/>
 <path d="M${-seamX} 0H${seamX}" stroke="${v.seam}" stroke-width="2.4" stroke-linecap="round" filter="url(#${p}bl2)"/>
</g>`;
  return { defs, body };
}

const layer = ({ defs, body }) => `<defs>\n${defs}\n</defs>\n${body}`;
const svg = (w, inner, vb = "0 0 108 108") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}" viewBox="${vb}">\n${inner}\n</svg>\n`;

/** The themed icon layer: the two halves, flat. Only its alpha is used. */
const MONO = { up: { d: UP, dx: D }, down: { d: DN, dx: -D } };
const monochromeSvg = () =>
  svg(
    108,
    `<g transform="${T}" fill="#000000"><path d="${MONO.up.d}" transform="translate(${MONO.up.dx} 0)"/><path d="${MONO.down.d}" transform="translate(${MONO.down.dx} 0)"/></g>`,
  );

/**
 * The same as a VectorDrawable. A <group> applies scale, then rotation, then translation, which
 * equals the SVG's translate(54 54) rotate(-18) here; the inner group adds the slide.
 * https://developer.android.com/reference/android/graphics/drawable/VectorDrawable
 */
function monochromeVector() {
  const part = ({ d, dx }) =>
    `    <group android:translateX="${dx}">\n      <path android:fillColor="#FFFFFFFF" android:pathData="${d}" />\n    </group>\n`;
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by apps/mobile/scripts/app-icon/build.js: edit that, then run it. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
  <group android:translateX="54" android:translateY="54" android:rotation="${ROT}">
${part(MONO.up)}${part(MONO.down)}  </group>
</vector>
`;
}

// The notification icon is drawn natively on the 24 dp grid (2 dp padding, so a 20x20 live area).
// A 3-unit gap (2 px at 16 px) and a 1.9-unit slide each way keep two visible pieces at status-bar
// size; the rotation keeps the seam neither horizontal (a no-entry sign) nor at 45 deg (a slash).
const N = { r: 8.2, g: 1.5, k: 1.4, d: 1.9 };
const notificationSvg = () =>
  svg(
    24,
    `<g transform="translate(12 12) rotate(${ROT})" fill="#ffffff"><path d="${half(-1, N.r, N.g, N.k)}" transform="translate(${N.d} 0)"/><path d="${half(1, N.r, N.g, N.k)}" transform="translate(${-N.d} 0)"/></g>`,
    "0 0 24 24",
  );

/** Bounding box of the notification mark's outline on the 24 grid (it must stay within 2..22). */
function notificationExtent() {
  const xs = [];
  const ys = [];
  const rot = (ROT * Math.PI) / 180;
  for (let a = 0; a < 360; a += 1) {
    const t = (a * Math.PI) / 180;
    const x = N.r * Math.cos(t);
    const y = N.r * Math.sin(t);
    if (Math.abs(y) < N.g) continue;
    const sx = y < 0 ? x + N.d : x - N.d;
    xs.push(12 + sx * Math.cos(rot) - y * Math.sin(rot));
    ys.push(12 + sx * Math.sin(rot) + y * Math.cos(rot));
  }
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

/**
 * The website favicon (Next serves app/icon.svg as is): Gate light, or Gate dark when the browser
 * prefers dark, cropped to the 72 dp the launcher shows and rounded. Each variant's ids carry its
 * own prefix, and all defs sit outside the groups the media query hides.
 */
function faviconSvg() {
  const parts = [
    ["l", drawable("gate-light")],
    ["d", drawable("gate-dark")],
  ].map(([p, v]) => ({ p, bg: background(v, `${p}b`), fg: foreground(v, `${p}f`) }));
  const defs = parts.map(({ bg, fg }) => `${bg.defs}\n${fg.defs}`).join("\n");
  const groups = parts.map(({ p, bg, fg }) => `<g class="${p}">\n${bg.body}\n${fg.body}\n</g>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72">
<style>.d{display:none}@media (prefers-color-scheme: dark){.l{display:none}.d{display:inline}}</style>
<defs>
<clipPath id="tile"><rect x="18" y="18" width="72" height="72" rx="16"/></clipPath>
${defs}
</defs>
<g clip-path="url(#tile)">
${groups.join("\n")}
</g>
</svg>
`;
}

const VARIANT_IDS = ["gate-light", "gate-dark", "led-light", "led-dark", "dusk-light", "dusk-dark"];

/** Every generated text file: { [path relative to the repo root]: contents }. Pure. */
function svgSources() {
  const out = {};
  for (const id of VARIANT_IDS) {
    const v = drawable(id);
    const bg = background(v, "b");
    const fg = foreground(v, "f");
    out[`${SVG_DIR}/${id}/background.svg`] = svg(108, layer(bg));
    out[`${SVG_DIR}/${id}/foreground.svg`] = svg(108, layer(fg));
    out[`${SVG_DIR}/${id}.svg`] = svg(108, `${layer(bg)}\n${layer(fg)}`);
  }
  out[`${SVG_DIR}/monochrome.svg`] = monochromeSvg();
  out[`${SVG_DIR}/notification.svg`] = notificationSvg();
  out["apps/mobile/assets/app-icon/android/drawable/app_icon_monochrome.xml"] = monochromeVector();
  out["apps/web/src/app/icon.svg"] = faviconSvg();
  return out;
}

module.exports = {
  ROOT,
  VARIANT_IDS,
  WEB,
  resolve,
  resolvedPalette,
  svgSources,
  notificationExtent,
};

if (require.main === module) {
  for (const [rel, text] of Object.entries(svgSources())) {
    const file = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
