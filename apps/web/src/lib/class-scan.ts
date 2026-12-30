/**
 * Reads Tailwind class names out of component source, for the grid and type checks
 * (grid.test.ts, type-scale.test.ts; .claude/specs/redesign.md 2.1, 2.2 and section 6, new tests
 * 2 and 3). It looks at every string and template literal, so a class built in a constant or a
 * conditional is checked too; words of copy never look like a utility, so they pass through.
 */

import { readdirSync } from "node:fs";

/**
 * Every component file under src/, relative to it with forward slashes, sorted. Phase 2 has moved
 * them all to the 8-point grid and the type scale, so the checks run over every one: a new file
 * is checked the day it lands.
 */
export function componentFiles(): string[] {
  return readdirSync(new URL("../", import.meta.url), { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".tsx"))
    .sort();
}

/** Every class-like token in the file's string and template literals, variants included. */
export function classTokens(source: string): string[] {
  const literals = source.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  return literals.flatMap((literal) =>
    literal
      .slice(1, -1)
      .replace(/\$\{|\}/g, " ")
      .split(/[\s"']+/)
      .filter(Boolean),
  );
}

/** A token without its variants (`md:`, `hover:`, `has-[:checked]:`) and `!`/`-` prefixes. */
export function utility(token: string): string {
  let depth = 0;
  let last = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === ":" && depth === 0) last = i;
  }
  return token
    .slice(last + 1)
    .replace(/^!/, "")
    .replace(/^-/, "");
}
