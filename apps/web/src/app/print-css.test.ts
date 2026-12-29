import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The office's print layout (globals.css @media print): it hides the office's own top bar, not
 * every <header> (an outing's or an escalation's card keeps its heading and status in one), and
 * a repeated table header only on tables that are tables at every width.
 */
const CSS = readFileSync(new URL("./globals.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** The selectors of every rule inside `@media print`, with their declarations. */
function printRules(): { selectors: string[]; body: string }[] {
  const start = CSS.indexOf("@media print");
  assert.ok(start >= 0, "globals.css has a print block");
  const open = CSS.indexOf("{", start);
  let depth = 1;
  let i = open + 1;
  for (; i < CSS.length && depth > 0; i++) {
    if (CSS[i] === "{") depth++;
    else if (CSS[i] === "}") depth--;
  }
  const block = CSS.slice(open + 1, i - 1);
  const out: { selectors: string[]; body: string }[] = [];
  for (const match of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({
      selectors: match[1]!.split(",").map((s) => s.trim()),
      body: match[2]!,
    });
  }
  return out;
}

const hidden = printRules()
  .filter((r) => /display:\s*none/.test(r.body))
  .flatMap((r) => r.selectors);

test("a printout hides the office's top bar, never a card's header", () => {
  assert.ok(hidden.includes(".office-header"), "the office top bar is hidden");
  assert.ok(!hidden.includes("header"), "a bare header selector would hide every card's heading");
  const layout = readFileSync(new URL("./(admin)/admin/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<header className="office-header /);
});

test("paper gets no ambient light and solid surfaces for every glass layer", () => {
  assert.ok(hidden.includes(".ambient::before"), "the ambient fields are hidden on paper");
  const solid = printRules().filter((r) => /background(-color)?:\s*var\(--surface\)/.test(r.body));
  const selectors = solid.flatMap((r) => r.selectors);
  for (const layer of [".glass-pane", ".glass-bar", ".glass-sheet"]) {
    assert.ok(selectors.includes(layer), `${layer} prints on --surface`);
  }
  const pane = solid.find((r) => r.selectors.includes(".glass-pane"))!;
  assert.match(pane.body, /box-shadow:\s*none/, "no shadow on paper");
});

test("table headers repeat only on tables that stay tables on paper", () => {
  const repeat = printRules().filter((r) => /display:\s*table-header-group/.test(r.body));
  assert.ok(repeat.length > 0, "real tables repeat their header row on every page");
  for (const rule of repeat) {
    // The register's table is a list of cards below md (`block ... md:table`); A4 portrait is
    // narrower than md, so its hidden header row must stay hidden there.
    assert.ok(!rule.selectors.includes("thead"), "a bare thead beats the register's `hidden`");
    for (const selector of rule.selectors) assert.match(selector, /table:not\(\.block\)/);
  }
});
