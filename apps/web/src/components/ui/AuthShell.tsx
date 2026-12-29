import Link from "next/link";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/ui/SiteFooter";

/**
 * Frame for register/verify/join: the wordmark keeps students oriented and offers a way back.
 * `ambient`: the redesigned frame (redesign.md section 3), full-width ambient light behind it and
 * 16/24 px gutters. Sign-in has it from Phase 1; the rest of the family moves in Phase 2, then
 * this becomes the only frame.
 */
export function AuthShell({
  children,
  ambient = false,
}: {
  children: ReactNode;
  ambient?: boolean;
}): ReactNode {
  if (!ambient) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-md flex-col px-5">
        <header className="flex h-16 items-center">
          <Link href="/" className="font-display text-xl text-accent">
            Lumiback
          </Link>
        </header>
        <main className="flex flex-1 flex-col justify-center gap-6 pb-10 pt-4">{children}</main>
        <SiteFooter />
      </div>
    );
  }
  return (
    <div className="ambient">
      <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 sm:px-6">
        <header className="flex h-16 items-center">
          <Link href="/" className="font-display text-headline text-accent">
            Lumiback
          </Link>
        </header>
        <main className="flex flex-1 flex-col justify-center gap-6 pb-12 pt-4">{children}</main>
        <SiteFooter />
      </div>
    </div>
  );
}
