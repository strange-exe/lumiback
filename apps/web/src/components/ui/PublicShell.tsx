import Link from "next/link";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/ui/SiteFooter";

/**
 * Frame for the public reading pages (privacy, what's new, download): the wordmark, a 2xl column
 * with 16/24 px gutters, and the footer. Ambient light sits at the top of the page only (its
 * ::before is at most 45rem tall); long-form text stays on L0, with no panes (redesign.md
 * section 3), so nothing here may be a form control or good, warn or danger text.
 */
export function PublicShell({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="ambient">
      <div className="mx-auto flex min-h-dvh max-w-2xl flex-col px-4 sm:px-6">
        <header className="flex h-16 items-center">
          <Link
            href="/"
            className="flex min-h-12 items-center font-display text-headline text-accent"
          >
            Lumiback
          </Link>
        </header>
        <main id="content" tabIndex={-1} className="flex flex-1 flex-col gap-12 pb-16 pt-6">
          {children}
        </main>
        <SiteFooter />
      </div>
    </div>
  );
}
