import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { SignOutButton } from "@/features/auth/components/SignOutButton";
import { ViewAsBanner } from "@/features/developer/components/ViewAsBanner";
import { StudentNavLink } from "@/features/nav/components/StudentNavLink";
import type { TargetId } from "@/features/tour/steps";
import { Tour } from "@/features/tour/Tour";
import { CURRENT } from "@/lib/changelog";
import { requireUser } from "@/lib/session";
import { ROLE_LABEL } from "@/lib/types";

const NAV: readonly { href: string; label: string; tour?: TargetId }[] = [
  { href: "/home", label: "Today" },
  { href: "/history", label: "History", tour: "nav-history" },
  { href: "/share", label: "Share", tour: "nav-share" },
];

/** A student's own pages: never in search results (signed out, they only redirect anyway). */
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AppLayout({ children }: { children: ReactNode }): Promise<ReactNode> {
  const { user, viewingAs } = await requireUser();

  return (
    <>
      {viewingAs ? <ViewAsBanner role={viewingAs} glass /> : null}
      {/* Ambient light behind every student page (redesign.md section 3); headings and muted
          lines sit on it, forms and good, warn or danger text on a Card (the L0 rule, 2.4). */}
      <div className="ambient">
        <div className="mx-auto flex min-h-dvh max-w-xl flex-col px-4 sm:px-6">
          {/* Wraps: a staff account's fourth link (its office) doesn't fit beside the name at 320 px. */}
          <header className="flex flex-wrap items-center justify-between gap-x-4 py-2">
            <Link
              href="/home"
              className="flex min-h-12 items-center font-display text-headline text-accent"
            >
              Lumiback
            </Link>
            <nav
              aria-label="Main"
              className="-mr-2 flex flex-wrap items-center text-small sm:-mr-4"
            >
              {[
                ...NAV,
                ...(user.role !== "student"
                  ? [{ href: "/admin", label: ROLE_LABEL[user.role] }]
                  : []),
              ].map((item) => (
                <StudentNavLink
                  key={item.href}
                  href={item.href}
                  tour={item.tour}
                  className="flex min-h-12 items-center rounded-control px-2 font-bold text-ink hover:bg-accent-soft sm:px-4"
                >
                  {item.label}
                </StudentNavLink>
              ))}
            </nav>
          </header>
          <main id="content" tabIndex={-1} className="flex-1 pb-12 pt-2">
            {children}
          </main>
          <footer className="flex flex-col gap-1 border-t border-line py-4 text-small text-muted sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 truncate">Signed in as {user.name}</span>
            <div className="-mx-4 flex flex-wrap items-center">
              {[
                { href: "/account", label: "Account", tour: "nav-account" },
                { href: "/privacy", label: "Privacy" },
              ].map((item) => (
                <StudentNavLink
                  key={item.href}
                  href={item.href}
                  tour={item.tour}
                  className="flex min-h-12 items-center rounded-control px-4 font-bold text-accent hover:bg-accent-soft"
                >
                  {item.label}
                </StudentNavLink>
              ))}
              <SignOutButton className="min-h-12 rounded-control px-4 font-bold text-accent hover:bg-accent-soft" />
            </div>
          </footer>
        </div>
      </div>
      {/* The student tour; the hostel office has its own in /admin (and none while viewing as). */}
      <Tour
        userId={user.id}
        audience="student"
        current={CURRENT.version}
        enabled={!viewingAs && user.role === "student"}
      />
    </>
  );
}
