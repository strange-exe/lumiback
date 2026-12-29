"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The student pages that have moved to ambient light (redesign.md section 7). Phase 1 moves
 * Today only, as the exemplar; Phase 2 adds the rest of the student pages, then this list goes.
 * Read from the path on the client because the layout stays mounted between pages.
 */
export const AMBIENT_PAGES: readonly string[] = ["/home"];

/** A full-width wrapper that paints ambient light behind its page, on the pages listed above. */
export function AmbientRegion({ children }: { children: ReactNode }): ReactNode {
  const ambient = AMBIENT_PAGES.includes(usePathname());
  return <div className={ambient ? "ambient" : undefined}>{children}</div>;
}
