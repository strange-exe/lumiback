import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { Lantern } from "@/components/illustrations/Lantern";
import { outingsApi } from "@/features/outings/api";
import { HistoryLedger } from "@/features/outings/components/HistoryLedger";
import { historyPager } from "@/features/outings/history-pager";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "History" };

interface PageProps {
  /** fix: the outing whose "Something wrong?" starts open (Today's "Forgot to tap in?"). */
  searchParams: Promise<{ before?: string; fix?: string }>;
}

/**
 * The student's outings. The title and the three counts sit on the ambient light; the ledger,
 * with its on time and late words and its correction forms, is an L1 card (redesign.md 2.4).
 */
export default async function HistoryPage({ searchParams }: PageProps): Promise<ReactNode> {
  const { token } = await requireUser();
  const { before, fix } = await searchParams;
  const [page, summary] = await Promise.all([
    outingsApi.history(token, before),
    outingsApi.summary(token),
  ]);

  if (summary.total === 0) {
    return (
      <section className="flex flex-col items-center gap-4 py-10 text-center">
        <Lantern lit={false} className="h-24 w-20" />
        <h1 className="font-display text-title text-ink">No outings yet</h1>
        <p className="max-w-xs text-body text-muted">
          Your trips will appear here once you check out.
        </p>
        <Link
          href="/home"
          className="flex min-h-12 items-center font-bold text-accent underline-offset-4 hover:underline"
        >
          Go to Today
        </Link>
      </section>
    );
  }

  const onTime =
    summary.on_time_rate === null ? "None yet" : `${Math.round(summary.on_time_rate * 100)}%`;
  const pager = historyPager(before, page.next_before);

  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-6">
      <h1 id="history-heading" className="font-display text-title text-ink">
        Your outings
      </h1>
      <dl className="grid grid-cols-3 divide-x divide-line">
        {[
          { label: "Outings", value: String(summary.total) },
          { label: "Back on time", value: onTime },
          { label: "Late returns", value: String(summary.returned_late) },
        ].map((stat) => (
          <div key={stat.label} className="flex flex-col-reverse gap-1 px-4 first:pl-0">
            <dt className="text-small text-muted">{stat.label}</dt>
            <dd className="font-display text-title tabular-nums text-ink">{stat.value}</dd>
          </div>
        ))}
      </dl>
      {/* Rendered per request: the server's clock decides what can still be asked about. */}
      <HistoryLedger items={page.items} nowIso={new Date().toISOString()} openId={fix} />
      {pager.length > 0 && (
        <nav aria-label="More outings" className="flex flex-wrap justify-center gap-x-6">
          {pager.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="flex min-h-12 items-center font-bold text-accent underline-offset-4 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </nav>
      )}
    </section>
  );
}
