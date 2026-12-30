import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { classTokens, componentFiles, utility } from "./class-scan.ts";

/**
 * The type scale (.claude/specs/redesign.md 2.2, section 6 new test 3): text sizes come from the
 * eight steps (caption, small, body, headline, subtitle, title, display, hero), each with its own
 * line height, so component files use no Tailwind default size, no arbitrary numeric size and no
 * `leading-*` override. LED figures size from `clamp()` and are exempt by shape.
 */
const STEPS = ["caption", "small", "body", "headline", "subtitle", "title", "display", "hero"];

/** Why a class is off the type scale, or null. */
export function offScale(token: string): string | null {
  const name = utility(token);
  if (/^text-(xs|sm|base|lg|xl|[2-9]xl)(\/\S+)?$/.test(name)) {
    return `${token}: a Tailwind default size, not a step`;
  }
  if (/^text-\[\d/.test(name)) return `${token}: an arbitrary size, not a step`;
  if (/^leading-/.test(name)) return `${token}: steps carry their own line height`;
  return null;
}

const CSS = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

test("globals.css defines each step with its line height and tracking", () => {
  const want: Record<string, [string, string, string]> = {
    caption: ["0.8125rem", "1.25rem", "0.01em"],
    small: ["0.875rem", "1.25rem", "0"],
    body: ["1rem", "1.5rem", "0"],
    headline: ["1.25rem", "1.75rem", "-0.01em"],
    subtitle: ["1.5625rem", "2rem", "-0.015em"],
    title: ["1.9375rem", "2.25rem", "-0.02em"],
    display: ["2.4375rem", "2.75rem", "-0.02em"],
    hero: ["clamp(2.4375rem, 1.5rem + 3.5vw, 3.8125rem)", "1.05", "-0.022em"],
  };
  for (const step of STEPS) {
    const [size, lineHeight, tracking] = want[step];
    const read = (suffix: string) =>
      new RegExp(`--text-${step}${suffix}:\\s*([^;]+);`).exec(CSS)?.[1].trim();
    assert.equal(read(""), size, `${step} size`);
    assert.equal(read("--line-height"), lineHeight, `${step} line height`);
    assert.equal(read("--letter-spacing"), tracking, `${step} tracking`);
  }
});

test("no colour shares a step's name, so text-<step> is always a size", () => {
  for (const step of STEPS) assert.doesNotMatch(CSS, new RegExp(`--color-${step}:`), step);
});

test("the checker catches sizes off the scale", () => {
  for (const token of ["text-sm", "md:text-2xl", "text-[2.6rem]", "leading-relaxed", "text-lg/7"]) {
    assert.ok(offScale(token), token);
  }
  for (const token of [
    "text-small",
    "md:text-display",
    "text-[clamp(4rem,22vw,6rem)]",
    "text-ink",
  ]) {
    assert.equal(offScale(token), null, token);
  }
});

/** LED figures size from props and are exempt (2.2): the classes handed to a LedFigure. */
const LED_FIGURES: Record<string, string[]> = {
  "app/(admin)/admin/(register)/page.tsx": ["text-[4.5rem]"],
  "features/kiosk/KioskScreen.tsx": ["text-[3rem]"],
};

test("Tailwind's own sizes are switched off, so only the steps generate", () => {
  const theme = /@theme inline \{([\s\S]*?)\n\}/.exec(CSS)?.[1] ?? "";
  const reset = theme.indexOf("--text-*: initial;");
  assert.ok(reset >= 0, "--text-*: initial; in @theme inline");
  assert.ok(reset < theme.indexOf("--text-caption:"), "the reset comes before the steps");
  // The accent text colour shares the prefix but is in Tailwind's --text-color-* namespace, which
  // the reset leaves alone (text-accent still compiles to var(--link)).
  assert.ok(theme.includes("--text-color-accent: var(--link);"));
});

test("every component file uses the type scale only", () => {
  const failures = componentFiles().flatMap((file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    return classTokens(source).flatMap((token) => {
      if (LED_FIGURES[file]?.includes(token)) return [];
      const why = offScale(token);
      return why ? [`${file}: ${why}`] : [];
    });
  });
  assert.deepEqual(failures, []);
});
