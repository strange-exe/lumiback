import Link from "next/link";
import type { ReactNode } from "react";

import { istToday } from "@/features/admin/format";
import { dateRanges, rangeHref } from "@/features/admin/lists";

/**
 * One-click date ranges beside a from/to form: Today, Last 7 days, This month, Last month (IST).
 * Each is a plain link to the page with that range (its other filters kept), so it works without
 * JavaScript and never downloads anything itself. The range shown now is marked current.
 */
export function DateRangePresets({
  path,
  params,
  from,
  to,
  hash,
}: {
  path: string;
  /** The page's other address values, kept by every link (a page cursor is dropped). */
  params: Readonly<Record<string, string | undefined>>;
  from?: string;
  to?: string;
  /** Where on the page the link lands (an id), e.g. the form it fills. */
  hash?: string;
}): ReactNode {
  return (
    <nav aria-label="Quick dates">
      <ul className="flex flex-wrap gap-1">
        {dateRanges(istToday()).map((range) => {
          const current = range.from === from && range.to === to;
          return (
            <li key={range.label}>
              <Link
                href={`${rangeHref(path, params, range)}${hash ? `#${hash}` : ""}`}
                prefetch={false}
                aria-current={current ? "true" : undefined}
                className={`flex min-h-12 items-center rounded-control px-4 text-small font-bold ${
                  current
                    ? "bg-accent-soft text-ink ring-1 ring-accent"
                    : "text-muted ring-1 ring-line hover:text-ink"
                }`}
              >
                {range.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
