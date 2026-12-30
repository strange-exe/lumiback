import Link from "next/link";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/ui/SiteFooter";

/**
 * Frame for sign-in, register, verify, join, the password pages, not-found and the error page:
 * the wordmark keeps people oriented and offers a way back. Ambient light runs full width behind
 * it (redesign.md section 3), with 16/24 px gutters. Headings and muted lines sit on the light
 * itself (L0); form controls and good, warn or danger text go on an AuthCard (L1), never on L0.
 */
export function AuthShell({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="ambient">
      <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 sm:px-6">
        <header className="flex h-16 items-center">
          <Link
            href="/"
            className="flex min-h-12 items-center font-display text-headline text-accent"
          >
            Lumiback
          </Link>
        </header>
        <main className="flex flex-1 flex-col justify-center gap-6 pb-12 pt-4">{children}</main>
        <SiteFooter />
      </div>
    </div>
  );
}

/** The L1 pane an auth page's form (or its result) sits on: the glass-pane card recipe. */
export function AuthCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}): ReactNode {
  return <div className={`glass-pane rounded-sheet p-4 sm:p-6 ${className}`}>{children}</div>;
}
