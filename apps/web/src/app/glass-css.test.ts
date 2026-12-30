import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * Ambient light, layered glass and their fallbacks as globals.css writes them
 * (.claude/specs/redesign.md 2.4 to 2.6). The browser-side checks are e2e/glass.spec.ts; this one
 * pins the rules that a browser in a given mode would never show the test.
 */
const CSS = readFileSync(new URL("./globals.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

interface Rule {
  /** Every enclosing at-rule prelude, outermost first. */
  at: string[];
  selectors: string[];
  body: string;
}

function rules(css: string): Rule[] {
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of css) {
    if (ch === "{") {
      stack.push((buf.split(";").pop() ?? "").trim());
      buf = "";
    } else if (ch === "}") {
      const prelude = stack.pop() ?? "";
      if (!prelude.startsWith("@")) {
        out.push({
          at: stack.filter((s) => s.startsWith("@")),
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

const ALL = rules(CSS);
const LAYERS = [".glass-pane", ".glass-bar", ".glass-sheet"];

/** The rules for `selector` whose at-rules all match `at` (a list of substrings). */
function find(selector: string, ...at: string[]): Rule[] {
  return ALL.filter(
    (r) => r.selectors.includes(selector) && at.every((a) => r.at.some((s) => s.includes(a))),
  );
}

test("ambient light is two static fields on the wrapper's ::before, behind content", () => {
  const [base] = find(".ambient::before").filter((r) => r.at.length === 0);
  assert.ok(base, ".ambient::before");
  assert.match(base.body, /radial-gradient\(90% 65% at 15% 0%, var\(--ambient-a\), transparent\)/);
  // Field B fades out at the box's bottom edge or above it (40% + 55%), so it shows no cut.
  assert.match(base.body, /radial-gradient\(75% 55% at 95% 40%, var\(--ambient-b\), transparent\)/);
  // The first background layer is drawn on top. B must be over A, the order the token test
  // (theme-css.test.ts) composites and the app draws.
  assert.ok(
    base.body.indexOf("var(--ambient-b)") < base.body.indexOf("var(--ambient-a)"),
    "field B is listed first, so it paints over field A",
  );
  assert.match(base.body, /pointer-events:\s*none/);
  assert.match(base.body, /height:\s*min\(100%, 45rem\)/);
  assert.match(base.body, /position:\s*absolute/, "not fixed: scrolling repaints nothing");
  assert.doesNotMatch(base.body, /animation/, "static (Q4)");
  // Never on the LED stage's pseudo-element: theme.spec.ts expects `none` there outside LED.
  assert.ok(
    !ALL.some(
      (r) => r.body.includes("--ambient-") && r.selectors.some((s) => s.includes("led-stage")),
    ),
  );
});

test("every backdrop-filter has its -webkit- twin, and no pane is blurred", () => {
  for (const r of ALL.filter((r) => /(^|[^-])backdrop-filter:/.test(r.body))) {
    const plain = /(?:^|[^-])backdrop-filter:\s*([^;]+)/.exec(r.body)![1].trim();
    const webkit = /-webkit-backdrop-filter:\s*([^;]+)/.exec(r.body)?.[1].trim();
    assert.equal(webkit, plain, `${r.selectors.join(", ")}: -webkit-backdrop-filter`);
  }
  for (const r of find(".glass-pane")) assert.doesNotMatch(r.body, /blur\(/, "L1 has no blur");
});

test("the L3 backdrop blurs everything but the Tour's clear spotlight", () => {
  const blurred = ALL.filter(
    (r) => r.selectors.some((s) => s.endsWith("::backdrop")) && /blur\(4px\)/.test(r.body),
  );
  assert.ok(blurred.length > 0, "dialogs on student and auth surfaces blur what is behind them");
  for (const r of blurred) {
    for (const s of r.selectors) assert.match(s, /:not\(\.tour-dialog\)::backdrop$/, s);
  }
});

test("a card that is a link or button fills with --accent-soft on hover, outranking the fallbacks", () => {
  // rules() splits selectors on commas, including the ones inside :is().
  const [hover] = ALL.filter(
    (r) => r.selectors.join(",").replace(/\s/g, "") === ".glass-pane:is(a,button,summary):hover",
  );
  assert.ok(hover, "the hover rule exists");
  assert.equal(hover.at.length, 0, "in every mode");
  assert.match(hover.body, /background-color:\s*var\(--accent-soft\)/);
  // It beats `[data-solid] .glass-pane` (0,2,0) by specificity, so an opaque fill must win
  // there: --accent-soft has no alpha in any theme block.
  for (const m of CSS.matchAll(/--accent-soft:\s*([^;]+);/g)) {
    assert.match(m[1].trim(), /^#[0-9a-f]{6}$/i, `--accent-soft ${m[1]} is opaque`);
  }
});

test("no backdrop-filter support: bars and sheets turn opaque", () => {
  const rows = ALL.filter((r) => r.at.some((a) => /@supports not .*backdrop-filter/.test(a)));
  for (const layer of [".glass-bar", ".glass-sheet"]) {
    const row = rows.find((r) => r.selectors.includes(layer));
    assert.ok(row, layer);
    assert.match(row.body, /background-color:\s*var\(--surface\)/);
  }
});

for (const [name, at] of [
  ["reduced transparency", "prefers-reduced-transparency: reduce"],
  ["more contrast", "prefers-contrast: more"],
] as const) {
  test(`${name}: every glass layer is solid --surface with no blur`, () => {
    for (const layer of LAYERS) {
      const row = find(layer, at).find((r) => /background-color:\s*var\(--surface\)/.test(r.body));
      assert.ok(row, `${layer} under ${at}`);
    }
    const blur = ALL.filter(
      (r) => r.at.some((a) => a.includes(at)) && /backdrop-filter:\s*none/.test(r.body),
    ).flatMap((r) => r.selectors);
    assert.ok(blur.includes(".glass-bar"), "the bar stops blurring");
    assert.ok(
      blur.some((s) => s.endsWith("::backdrop")),
      "the sheet's backdrop stops blurring",
    );
  });
}

test("Solid surfaces ([data-solid]) applies the reduced-transparency row", () => {
  for (const layer of LAYERS) {
    const row = ALL.find(
      (r) =>
        r.selectors.includes(`[data-solid] ${layer}`) &&
        /background-color:\s*var\(--surface\)/.test(r.body),
    );
    assert.ok(row, `[data-solid] ${layer}`);
  }
  assert.ok(
    ALL.some(
      (r) =>
        r.selectors.includes("[data-solid] .glass-bar") && /backdrop-filter:\s*none/.test(r.body),
    ),
  );
  // Ambient light stays: it is light, not a see-through layer.
  assert.ok(!ALL.some((r) => r.selectors.some((s) => s.startsWith("[data-solid] .ambient"))));
});

test("more contrast and forced colours turn ambient light off and draw real borders", () => {
  for (const at of ["prefers-contrast: more", "forced-colors: active"]) {
    const off = find(".ambient::before", at);
    assert.ok(
      off.some((r) => /content:\s*none/.test(r.body)),
      `ambient off under ${at}`,
    );
  }
  for (const layer of LAYERS) {
    assert.ok(
      find(layer, "prefers-contrast: more").some((r) =>
        /border-color:\s*var\(--field\)/.test(r.body),
      ),
      `${layer} border is --field under more contrast`,
    );
    assert.ok(
      find(layer, "forced-colors: active").some(
        (r) => /background:\s*Canvas/.test(r.body) && /border:\s*1px solid CanvasText/.test(r.body),
      ),
      `${layer} is Canvas with a CanvasText border under forced colours`,
    );
  }
});

test("the landing header sticks only with scroll timelines and motion allowed", () => {
  const sticky = ALL.filter((r) => /position:\s*sticky/.test(r.body));
  assert.ok(sticky.length > 0, "the header sticks where it can");
  for (const r of sticky) {
    assert.ok(
      r.at.some((a) => a.includes("@supports (animation-timeline: scroll())")),
      r.selectors.join(),
    );
    assert.ok(
      r.at.some((a) => a.includes("prefers-reduced-motion: no-preference")),
      r.selectors.join(),
    );
  }
  for (const r of ALL.filter((r) => /scroll-padding-top/.test(r.body))) {
    assert.ok(
      r.at.some((a) => a.includes("prefers-reduced-motion: no-preference")),
      r.selectors.join(),
    );
  }
  for (const prop of ["--hdr-fg", "--hdr-link", "--hdr-focus", "--hdr-hover"]) {
    assert.match(
      CSS,
      new RegExp(`@property ${prop} \\{[^}]*syntax: "<color>";[^}]*inherits: true`),
    );
  }
});

test("the office's phone tab row shows it scrolls, with or without transparency", () => {
  // Before any script: the far end already fades, and the row snaps tabs centred.
  const [base] = find(".tab-strip", "width < 40rem").filter((r) => r.at.length === 1);
  assert.ok(base, ".tab-strip on a phone");
  assert.match(base.body, /--fade-start:\s*0px/);
  assert.match(base.body, /--fade-end:\s*2rem/);
  assert.match(base.body, /mask-image:\s*linear-gradient\(/);
  assert.match(base.body, /scroll-snap-type:\s*x proximity/);
  const [snap] = find(".tab-strip > li", "width < 40rem");
  assert.match(snap?.body ?? "", /scroll-snap-align:\s*center/);
  // No fade where the system asks for less transparency or more contrast, under Solid surfaces
  // or forced colours: a solid rule at each end that hides tabs takes its place, in a colour
  // that reads as a cue (--field, 3:1 on --page: theme-css.test.ts), not the --line divider.
  const plain = [
    ...find(".tab-strip", "prefers-reduced-transparency: reduce"),
    ...find(".tab-strip", "prefers-contrast: more"),
    ...ALL.filter((r) => r.selectors.includes("[data-solid] .tab-strip")),
  ];
  const forced = find(".tab-strip", "forced-colors: active");
  assert.equal(plain.length, 3);
  assert.equal(forced.length, 1);
  for (const r of [...plain, ...forced]) {
    assert.match(r.body, /mask-image:\s*none/, r.at.join() || r.selectors.join());
    assert.match(
      r.body,
      /border-inline-width:\s*min\(var\(--fade-start\), 2px\) min\(var\(--fade-end\), 2px\)/,
    );
  }
  for (const r of plain) {
    assert.match(
      r.body,
      /border-inline:\s*solid var\(--field\)/,
      r.at.join() || r.selectors.join(),
    );
  }
  assert.match(forced[0]!.body, /border-inline:\s*solid CanvasText/);
});

test("the office's section tabs are 48 px targets and use the tab row's fade", () => {
  const nav = readFileSync(
    new URL("../features/admin/components/AdminNav.tsx", import.meta.url),
    "utf8",
  );
  assert.match(nav, /className=\{`tab-strip /);
  assert.match(nav, /const FADE = "32px";/);
  assert.match(nav, /className=\{`flex min-h-12 items-center gap-2 whitespace-nowrap/);
  assert.doesNotMatch(nav, /min-h-11/);
  // A keyboard reveal centres the tab, a snap point: in Chromium a reveal that stopped just
  // 48 px clear snapped back and left a tab under the far fade (static copy, 2026-12-29).
  assert.match(
    nav,
    /ul\.scrollLeft = Math\.max\(0, link\.offsetLeft - \(ul\.clientWidth - link\.offsetWidth\) \/ 2\)/,
  );
});

test("fallbacks come before the print block, which stays last", () => {
  const print = CSS.lastIndexOf("@media print");
  for (const at of ["prefers-reduced-transparency", "prefers-contrast: more", "forced-colors"]) {
    const i = CSS.indexOf(at);
    assert.ok(i > 0 && i < print, `${at} before print`);
  }
  assert.equal(CSS.slice(print).match(/@media/g)?.length, 1, "nothing after the print block");
});
