import Link from "next/link";
import type { ReactNode } from "react";

import { CURRENT } from "@/lib/changelog";
import { SUPPORT_MAILTO } from "@/lib/support";

/** 48 px tall targets (redesign.md 2.1), though the words are small. */
const link =
  "inline-flex min-h-12 items-center font-bold text-accent underline-offset-4 hover:underline";

/** Public pages' footer: who runs it, the version, and where the data promises are written. */
export function SiteFooter({ className = "" }: { className?: string }): ReactNode {
  return (
    <footer
      className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line py-4 text-small text-muted ${className}`}
    >
      <span>&copy; {new Date().getFullYear()} Lumiback</span>
      <span className="flex flex-wrap items-center gap-x-6">
        <Link href="/download" className={link}>
          Get the app
        </Link>
        <Link href="/whats-new" className={link}>
          Version {CURRENT.version}
        </Link>
        <Link href="/privacy" className={link}>
          Privacy
        </Link>
        <a href={SUPPORT_MAILTO} className={link}>
          Contact
        </a>
      </span>
    </footer>
  );
}
