"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { isCurrentPage } from "@/features/nav/current";

/**
 * A link in the student layout's header or footer that says when it is the page being shown:
 * aria-current="page" for screen readers, and an underline plus a fill on screen (not colour
 * alone). The layout stays a server component; only these links read the path.
 */
export function StudentNavLink({
  href,
  tour,
  className,
  children,
}: {
  href: string;
  tour?: string;
  className: string;
  children: ReactNode;
}): ReactNode {
  const current = isCurrentPage(usePathname(), href);
  return (
    <Link
      href={href}
      data-tour={tour}
      aria-current={current ? "page" : undefined}
      className={`${className} ${current ? "bg-accent-soft underline decoration-2 underline-offset-4" : ""}`}
    >
      {children}
    </Link>
  );
}
