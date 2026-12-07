import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { adminApi } from "@/features/admin/api";
import { AutoRefresh } from "@/features/admin/components/AutoRefresh";
import { DateRangePresets } from "@/features/admin/components/DateRangePresets";
import { EscalationCard } from "@/features/admin/components/EscalationCard";
import { HelpCard } from "@/features/admin/components/HelpCard";
import { istToday } from "@/features/admin/format";
import { beforeCursor, olderPage } from "@/features/admin/lists";
import { extrasFrom, filterHref, pageHref, resolveFilters } from "@/lib/filters";
import { rememberedFilters, requireStaff } from "@/lib/session";

export const metadata: Metadata = { title: "Escalations" };

/** The All view shows this many at a time, with "Older escalations" when more follow. */
const ESCALATIONS_PAGE = 50;

interface PageProps {
  searchParams: Promise<{
    state?: string;
    before?: string;
    from?: string;
    to?: string;
    hostel?: string;
  }>;
}

export default async function EscalationsPage({ searchParams }: PageProps): Promise<ReactNode> {
  const { token, user } = await requireStaff();
  const params = await searchParams;
  // The address's filter, or on a bare visit the one chosen last time (lib/filters.ts).
  const { values } = resolveFilters("escalations", params, await rememberedFilters());
  const all = values.state === "all";
  // The All view's dates, hostel and page (address only); the Open view shows every open one.
  const extras = all ? extrasFrom("escalations", params) : {};
  const { from, to } = extras;
  const backwards = Boolean(from && to && to < from);
  const before = all ? beforeCursor(params.before) : undefined;
  // Help requests come first whatever the filter: only the open ones need anyone.
  const [help, mine] = await Promise.all([
    adminApi.help(token, "open"),
    all ? adminApi.myHostels(token) : Promise.resolve([]),
  ]);
  // A hostel that isn't (or is no longer) one of theirs is simply not applied.
  const hostel = mine.some((h) => h.id === extras.hostel) ? extras.hostel : undefined;
  const answer = backwards
    ? []
    : await adminApi.escalations(
        token,
        all ? "all" : "open",
        all ? { before, from, to, hostel, limit: ESCALATIONS_PAGE + 1 } : {},
      );
  const { rows: escalations, older } = all
    ? olderPage(answer, ESCALATIONS_PAGE)
    : { rows: answer, older: null };
  const kept = { state: "all", ...(hostel ? { hostel } : {}) };
  const here = pageHref("escalations", { state: "all" }, { from, to, hostel });
  const olderHref = older ? `${here}&${new URLSearchParams({ before: older }).toString()}` : null;
  const filtered = Boolean(from || to || hostel);
  const today = istToday();
  const control = "min-h-11 rounded-control border border-line bg-surface px-3 text-sm text-ink";

  return (
    <section aria-labelledby="escalations-heading" className="flex flex-col gap-6">
      <AutoRefresh />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 id="escalations-heading" className="font-display text-title text-ink">
            Escalations
          </h1>
          <p className="max-w-[65ch] text-muted">
            Students 30 minutes late get an &ldquo;are you OK?&rdquo; alert: a notification in the
            app, or an email if they only use the website. If they don&apos;t answer within 10
            minutes, they appear here. Call them, their emergency contact, or their hostel&apos;s
            warden.
          </p>
        </div>
        <nav aria-label="Filter" className="flex gap-1 rounded-control bg-accent-soft p-1">
          {[
            { href: filterHref("escalations", {}), label: "Open", current: !all },
            { href: filterHref("escalations", { state: "all" }), label: "All", current: all },
          ].map((tab) => (
            // A plain link (no prefetch): following it remembers the choice.
            <a
              key={tab.href}
              href={tab.href}
              aria-current={tab.current ? "page" : undefined}
              className={`flex min-h-10 items-center rounded-[10px] px-3 text-sm font-bold ${
                tab.current ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
              }`}
            >
              {tab.label}
            </a>
          ))}
        </nav>
      </div>
      <section aria-labelledby="help-heading" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="help-heading" className="font-display text-xl text-ink">
            Asked for help
          </h2>
          <p className="max-w-[65ch] text-sm text-muted">
            Students who pressed Help while out. Their phone sent one location with it; Lumiback
            doesn&apos;t track them.
          </p>
        </div>
        {help.length === 0 ? (
          <p className="rounded-sheet border border-dashed border-line px-5 py-6 text-center text-muted">
            Nobody has asked for help.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {help.map((h) => (
              <HelpCard key={h.id} help={h} />
            ))}
          </div>
        )}
      </section>
      {all && (
        <div className="flex flex-col gap-3">
          <DateRangePresets path="/admin/escalations" params={kept} from={from} to={to} />
          {/* The page itself, with these dates and hostel: nothing here is remembered. Keyed
              by the dates, so a quick range shows in the inputs after a client navigation. */}
          <form
            key={`${from ?? ""}/${to ?? ""}`}
            method="get"
            action="/admin/escalations"
            aria-label="Filter escalations"
            className="flex flex-wrap items-end gap-3"
          >
            <input type="hidden" name="state" value="all" />
            <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
              From
              <input
                type="date"
                name="from"
                defaultValue={from}
                min="2000-01-01"
                max={today}
                className={`${control} font-normal`}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
              To
              <input
                type="date"
                name="to"
                defaultValue={to}
                min="2000-01-01"
                max={today}
                className={`${control} font-normal`}
              />
            </label>
            {mine.length > 1 && (
              <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
                Hostel
                <select name="hostel" defaultValue={hostel ?? ""} className={control}>
                  <option value="">All hostels</option>
                  {mine.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="submit"
              className="min-h-11 rounded-control bg-ink px-4 text-sm font-bold text-page hover:opacity-90"
            >
              Filter
            </button>
            {filtered && (
              <Link
                href="/admin/escalations?state=all"
                prefetch={false}
                className="flex min-h-11 items-center text-sm font-bold text-link underline-offset-4 hover:underline"
              >
                Clear
              </Link>
            )}
          </form>
          {backwards && (
            <p role="alert" className="text-sm font-bold text-danger">
              The end date is before the start date.
            </p>
          )}
        </div>
      )}
      {before && (
        <p className="text-sm text-muted">
          Showing older escalations.{" "}
          <Link
            href={here}
            prefetch={false}
            className="font-bold text-link underline-offset-4 hover:underline"
          >
            Back to the newest
          </Link>
        </p>
      )}
      {escalations.length === 0 ? (
        <p className="rounded-sheet border border-dashed border-line px-5 py-10 text-center text-muted">
          {!all
            ? "Nothing to follow up. Everyone late has answered."
            : before
              ? "No older escalations."
              : filtered
                ? "No escalations match these dates and hostel."
                : "No escalations yet."}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {escalations.map((e) => (
            <EscalationCard key={e.id} escalation={e} role={user.role} />
          ))}
        </div>
      )}
      {olderHref && (
        <Link
          href={olderHref}
          prefetch={false}
          className="flex min-h-11 items-center self-center font-bold text-link underline-offset-4 hover:underline"
        >
          Older escalations
        </Link>
      )}
    </section>
  );
}
