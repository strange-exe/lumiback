import type { ReactNode } from "react";

import { FormError } from "@/components/ui/Field";
import { DateRangePresets } from "@/features/admin/components/DateRangePresets";
import { type ExportKind, exportLatestDay } from "@/features/admin/export";
import { istToday } from "@/features/admin/format";

/**
 * A CSV download for a range of dates (the Register's, the Leave page's). A failed download
 * comes back to `path` (its export route) with a fixed problem key and its dates, shown here.
 */
export function ExportForm({
  action,
  path,
  params,
  heading,
  blurb,
  error,
  from,
  to,
  hostel,
  kind = "register",
}: {
  /** The download route the form sends to, e.g. "/admin/export". */
  action: string;
  /** The page the quick dates link to. */
  path: string;
  /** The page's other address values, kept by the quick dates. */
  params: Readonly<Record<string, string | undefined>>;
  heading: string;
  blurb: ReactNode;
  error: string | null;
  from?: string;
  to?: string;
  /** The hostel chosen on the page: the download is narrowed to it too. */
  hostel?: string;
  /** Which download: the leave register's dates may run into the booking window. */
  kind?: ExportKind;
}): ReactNode {
  const today = istToday();
  const latest = exportLatestDay(today, kind);
  const monthStart = `${today.slice(0, 8)}01`;
  const input = "min-h-12 rounded-control border border-line bg-page px-4 font-normal text-ink";
  return (
    <section
      aria-labelledby="export-heading"
      className="flex flex-col gap-4 rounded-sheet border border-line bg-surface p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="export-heading" className="font-display text-subtitle text-ink">
          {heading}
        </h2>
        <p className="text-small text-muted">{blurb}</p>
      </div>
      {/* Fills the dates below (the page again, with them, keeping the hostel chosen above);
          nothing downloads until Download. */}
      <DateRangePresets
        path={path}
        params={params}
        from={from ?? monthStart}
        to={to ?? today}
        hash="export-heading"
      />
      {/* Keyed by the dates: a quick range re-renders the inputs with it (defaultValue alone
          would keep the old dates on a client-side navigation). */}
      <form
        key={`${from ?? ""}/${to ?? ""}`}
        action={action}
        method="get"
        className="flex flex-wrap items-end gap-4"
      >
        {hostel && <input type="hidden" name="hostel" value={hostel} />}
        <label className="flex flex-col gap-2 text-small font-bold text-ink">
          From
          <input
            type="date"
            name="from"
            defaultValue={from ?? monthStart}
            max={latest}
            required
            className={input}
          />
        </label>
        <label className="flex flex-col gap-2 text-small font-bold text-ink">
          To
          <input
            type="date"
            name="to"
            defaultValue={to ?? today}
            max={latest}
            required
            className={input}
          />
        </label>
        <button
          type="submit"
          className="press min-h-12 rounded-control bg-ink px-6 font-bold text-page hover:opacity-90"
        >
          Download CSV
        </button>
      </form>
      <FormError message={error} />
    </section>
  );
}
