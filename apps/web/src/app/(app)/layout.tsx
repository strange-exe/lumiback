import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { AmbientRegion } from "@/components/ui/AmbientRegion";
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
      {viewingAs ? <ViewAsBanner role={viewingAs} /> : null}
      <AmbientRegion>
        <div className="mx-auto flex min-h-dvh max-w-xl flex-col px-5">
          {/* Wraps: a staff account's fourth link (its office) doesn't fit beside the name at 320 px. */}
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-4">
            <Link href="/home" className="font-display text-xl text-accent">
              Lumiback
            </Link>
            <nav aria-label="Main" className="flex flex-wrap items-center text-sm">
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
                  className="flex min-h-11 items-center rounded-control px-3 font-bold text-ink hover:bg-accent-soft"
                >
                  {item.label}
                </StudentNavLink>
              ))}
            </nav>
          </header>
          <main className="flex-1 pb-12 pt-2">{children}</main>
          <footer className="flex flex-col gap-1 border-t border-line py-4 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 truncate">Signed in as {user.name}</span>
            <div className="-mx-3 flex items-center">
              {[
                { href: "/account", label: "Account", tour: "nav-account" },
                { href: "/privacy", label: "Privacy" },
              ].map((item) => (
                <StudentNavLink
                  key={item.href}
                  href={item.href}
                  tour={item.tour}
                  className="flex min-h-11 items-center rounded-control px-3 font-bold text-accent hover:bg-accent-soft"
                >
                  {item.label}
                </StudentNavLink>
              ))}
              <SignOutButton className="min-h-11 rounded-control px-3 font-bold text-accent hover:bg-accent-soft" />
            </div>
          </footer>
        </div>
      </AmbientRegion>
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
