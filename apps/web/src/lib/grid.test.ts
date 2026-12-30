import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { classTokens, componentFiles, utility } from "./class-scan.ts";

/**
 * The 8-point grid (.claude/specs/redesign.md 2.1, section 6 new test 2): spacing, size and
 * position utilities use Tailwind units from the allowed steps only. Unit 1 (the 4 px half step)
 * is for gaps inside a control, label and value stacks, pill padding and a field's hint, so only
 * on gap, py, pt, pb, mt and mb. Unit 14 (56 px, Material's list item and FAB) is a component
 * size, never padding, margin or gap. Not spacing, so exempt: hairlines (`*-px`), icon boxes
 * (`size-4/5/6`), `min-w-0`, and arbitrary `ch`, `calc()`, `min()` and viewport sizes.
 */
const ALLOWED = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32]);
const HALF_STEP = new Set(["gap", "gap-x", "gap-y", "py", "pt", "pb", "mt", "mb"]);
const COMPONENT = new Set(["h", "w", "size", "min-h", "min-w"]);
const PREFIX =
  "p[xytblrse]?|m[xytblrse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|bottom|left|right|start|end|size|min-h|min-w|max-h|max-w|h|w";
const NUMERIC = new RegExp(`^(${PREFIX})-(\\d+(?:\\.\\d+)?)$`);
const ARBITRARY = new RegExp(`^(${PREFIX})-\\[(.+)\\]$`);
const EXEMPT_ARBITRARY = /ch\b|calc\(|min\(|max\(|clamp\(|v[wh]\b|[sd]v[hw]\b|%|var\(/;

/** Why a class is off the grid, or null when it is on it. */
export function offGrid(token: string): string | null {
  const name = utility(token);
  if (/^size-[456]$/.test(name) || name === "min-w-0") return null;
  const numeric = NUMERIC.exec(name);
  if (numeric) {
    const [, prefix, raw] = numeric;
    const unit = Number(raw);
    if (unit === 14 && COMPONENT.has(prefix)) return null;
    if (!ALLOWED.has(unit)) return `${token}: unit ${raw} is off the grid`;
    if (unit === 1 && !HALF_STEP.has(prefix))
      return `${token}: the 4 px half step is not for ${prefix}`;
    return null;
  }
  const arbitrary = ARBITRARY.exec(name);
  if (arbitrary && !EXEMPT_ARBITRARY.test(arbitrary[2]) && /\d(px|rem|em)\b/.test(arbitrary[2])) {
    return `${token}: an arbitrary length is off the grid`;
  }
  return null;
}

test("the checker catches what the grid forbids, and allows what it allows", () => {
  const bad = ["px-5", "md:gap-3", "py-0.5", "p-1", "p-14", "gap-1.5", "-mt-3", "w-[13px]", "h-1"];
  const good = ["px-4", "sm:px-6", "gap-1", "py-1", "mt-1", "h-14", "min-h-12", "size-5"];
  const more = ["min-w-0", "max-w-[65ch]", "w-[min(28rem,calc(100vw-2rem))]", "-mt-2", "gap-px"];
  for (const token of bad) assert.ok(offGrid(token), `${token} is off the grid`);
  for (const token of [...good, ...more]) assert.equal(offGrid(token), null, token);
});

test("the checks see every component file, the office, kiosk and print pages included", () => {
  const files = componentFiles();
  for (const file of [
    "app/page.tsx",
    "app/(admin)/admin/layout.tsx",
    "app/(admin)/admin/people/[id]/page.tsx",
    "features/kiosk/KioskScreen.tsx",
    "features/admin/components/PrintStamp.tsx",
    "components/ui/Field.tsx",
  ]) {
    assert.ok(files.includes(file), file);
  }
  assert.ok(files.length > 150, `only ${files.length} files found`);
  assert.ok(files.every((file) => !file.includes("\\") && file.endsWith(".tsx")));
});

test("every component file keeps to the 8-point grid", () => {
  const failures = componentFiles().flatMap((file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    return classTokens(source).flatMap((token) => {
      const why = offGrid(token);
      return why ? [`${file}: ${why}`] : [];
    });
  });
  assert.deepEqual(failures, []);
});
