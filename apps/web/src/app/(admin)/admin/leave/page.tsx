import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { FormError } from "@/components/ui/Field";
import { adminApi } from "@/features/admin/api";
import { CorrectionDialog } from "@/features/admin/components/CorrectionForms";
import { DateRangePresets } from "@/features/admin/components/DateRangePresets";
import { ExportForm } from "@/features/admin/components/ExportForm";
import { LeaveCard } from "@/features/admin/components/LeaveCard";
import { Via } from "@/features/admin/components/Via";
import { exportDate, exportMessage } from "@/features/admin/export";
import { formatWhen, istToday } from "@/features/admin/format";
import { recordHref } from "@/features/admin/record";
import {
  datesText,
  dayText,
  LEAVE_VIEWS,
  leaveCutNotice,
  leavePhaseLabel,
  leaveView,
} from "@/features/home-leave/limits";
import { inViaLabel } from "@/features/outings/corrections";
import { formatMinutes } from "@/features/outings/time";
import { ApiError } from "@/lib/api-error";
import { requireStaff } from "@/lib/session";
import type { AdminLeave, LeavePage as LeavePastPage, LeaveView } from "@/lib/types";

export const metadata: Metadata = { title: "Home leave" };

type Param = string | string[] | undefined;

interface PageProps {
  searchParams: Promise<{
    view?: Param;
    hostel?: Param;
    from?: Param;
    to?: Param;
    before?: Param;
    export_error?: Param;
  }>;
}

const EMPTY: Record<Exclude<LeaveView, "past">, string> = {
  waiting: "No leave waiting for a decision. Students' bookings appear here as they send them.",
  booked: "No approved leave that hasn't started yet.",
  away: "Nobody is away on home leave.",
};

const INTRO: Record<LeaveView, string> = {
  waiting: "Oldest first. Approve or decline; the student is told straight away.",
  booked: "Approved and not started. They scan out at the gate when they leave.",
  away: "Overdue first. They scan in at the gate when they're back, or you record the return.",
  past: "Newest first: back, declined, cancelled or expired.",
};

function one(value: Param): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The address for a view, keeping the hostel chosen (and, for Past, its dates). */
function leaveHref(view: LeaveView, keep: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  if (view !== "waiting") query.set("view", view);
  for (const [key, value] of Object.entries(keep)) if (value) query.set(key, value);
  const search = query.toString();
  return `/admin/leave${search ? `?${search}` : ""}`;
}

/**
 * The office's home leave and its register (only while overview.leave_enabled: leave is
 * switched on, or this office's hostels have any leave on record; a 404 otherwise): waiting for
 * a decision, booked, away, and past as a table with its own download, one view at a time.
 */
export default async function LeavePage({ searchParams }: PageProps): Promise<ReactNode> {
  const { token } = await requireStaff();
  const params = await searchParams;
  const view = leaveView(params.view);
  const [overview, mine] = await Promise.all([
    adminApi.overview(token).catch(() => null),
    adminApi.myHostels(token),
  ]);
  if (overview && !overview.leave_enabled) notFound();
  // A hostel that isn't (or is no longer) one of theirs is simply not applied.
  const hostel = mine.find((h) => h.id === one(params.hostel));
  const waiting = overview?.pending_leave ?? 0;
  const from = exportDate(one(params.from));
  const to = exportDate(one(params.to));

  return (
    <section aria-labelledby="leave-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 id="leave-heading" className="font-display text-title text-ink">
          Home leave
        </h1>
        <p className="max-w-[65ch] text-muted">
          Students book 1 to 15 nights home, up to 30 days ahead, and say a parent or guardian
          knows. The wardens of their hostel decide; head wardens can decide any. To change a return
          day, use Change return day once the student has phoned you. This is the register for home
          leave: it is not in the main Register unless a student is late.
        </p>
      </div>

      <nav aria-label="Leave" className="self-start">
        <ul className="flex flex-wrap gap-1 rounded-control bg-accent-soft p-1">
          {LEAVE_VIEWS.map((v) => {
            const count = v.value === "waiting" ? waiting : 0;
            return (
              <li key={v.value}>
                <Link
                  href={leaveHref(v.value, { hostel: hostel?.id })}
                  prefetch={false}
                  aria-current={v.value === view ? "page" : undefined}
                  aria-label={count ? `${v.label}, ${count} waiting` : undefined}
                  className={`flex min-h-11 items-center gap-1.5 rounded-[10px] px-3 text-sm font-bold ${
                    v.value === view ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                  }`}
                >
                  {v.label}
                  {count ? (
                    <span
                      aria-hidden="true"
                      className="rounded-full bg-accent px-1.5 text-xs leading-5 text-on-accent tabular-nums"
                    >
                      {count}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {mine.length > 1 && (
        <nav aria-label="Hostel">
          <ul className="flex flex-wrap gap-1">
            {[undefined, ...mine].map((h) => (
              <li key={h?.id ?? "all"}>
                <Link
                  href={leaveHref(view, {
                    hostel: h?.id,
                    ...(view === "past" ? { from, to } : {}),
                  })}
                  prefetch={false}
                  aria-current={hostel?.id === h?.id ? "page" : undefined}
                  className={`flex min-h-11 items-center rounded-control px-3 text-sm font-bold ${
                    hostel?.id === h?.id
                      ? "bg-accent-soft text-ink ring-1 ring-accent"
                      : "text-muted ring-1 ring-line hover:text-ink"
                  }`}
                >
                  {h ? h.name : "All hostels"}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <p className="text-sm text-muted">{INTRO[view]}</p>

      {view === "past" ? (
        <Past
          token={token}
          hostel={hostel}
          from={from}
          to={to}
          before={one(params.before)}
          exportError={exportMessage(one(params.export_error), "leave")}
        />
      ) : (
        <Current
          token={token}
          view={view}
          hostel={hostel?.id}
          narrowable={!hostel && mine.length > 1}
        />
      )}
    </section>
  );
}

/** Waiting, Booked or Away: cards, at most LEAVE_LISTED. */
async function Current({
  token,
  view,
  hostel,
  narrowable,
}: {
  token: string;
  view: Exclude<LeaveView, "past">;
  hostel: string | undefined;
  narrowable: boolean;
}): Promise<ReactNode> {
  let leaves: AdminLeave[];
  try {
    leaves = await adminApi.leave(token, view, { hostel });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const today = istToday();
  const nowIso = new Date().toISOString(); // rendered per request: the server's clock
  const cutNotice = leaveCutNotice(view, leaves.length, narrowable); // null: the whole view
  return (
    <>
      {cutNotice ? <p className="text-sm text-muted">{cutNotice}</p> : null}
      {leaves.length === 0 ? (
        <p className="rounded-sheet border border-dashed border-line px-5 py-10 text-center text-muted">
          {EMPTY[view]}
        </p>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {leaves.map((leave) => (
            <LeaveCard key={leave.id} leave={leave} today={today} nowIso={nowIso} />
          ))}
        </div>
      )}
    </>
  );
}

/** Past: the leave register, newest closed first, 50 a page, with its download below. */
async function Past({
  token,
  hostel,
  from,
  to,
  before,
  exportError,
}: {
  token: string;
  hostel: { id: string; name: string } | undefined;
  from: string | undefined;
  to: string | undefined;
  before: string | undefined;
  exportError: string | null;
}): Promise<ReactNode> {
  let page: LeavePastPage = { items: [], next_before: null };
  let badDates = false;
  try {
    page = await adminApi.leavePast(token, { hostel: hostel?.id, from, to, before });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 422) badDates = true;
    else if (error.status === 404) notFound();
    else throw error;
  }
  const filtered = Boolean(hostel || from || to);
  const nowIso = new Date().toISOString(); // rendered per request: the server's clock
  const keep = { hostel: hostel?.id, from, to };
  const input = "min-h-12 rounded-control border border-line bg-page px-3 font-normal text-ink";
  return (
    <>
      <div className="flex flex-col gap-3">
        <DateRangePresets
          path="/admin/leave"
          params={{ view: "past", hostel: hostel?.id }}
          from={from}
          to={to}
        />
        <form
          key={`${from ?? ""}/${to ?? ""}`}
          method="get"
          action="/admin/leave"
          aria-label="Choose the dates"
          className="flex flex-col gap-1.5"
        >
          <input type="hidden" name="view" value="past" />
          {hostel && <input type="hidden" name="hostel" value={hostel.id} />}
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
              From
              <input type="date" name="from" defaultValue={from} className={input} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-bold text-ink">
              To
              <input type="date" name="to" defaultValue={to} className={input} />
            </label>
            <button
              type="submit"
              className="press min-h-12 rounded-control bg-ink px-5 font-bold text-page hover:opacity-90"
            >
              Show
            </button>
            {from || to ? (
              <Link
                href={leaveHref("past", { hostel: hostel?.id })}
                prefetch={false}
                className="flex min-h-12 items-center px-1 text-sm font-bold text-link underline-offset-4 hover:underline"
              >
                All dates
              </Link>
            ) : null}
          </div>
          <p className="text-sm text-muted">Leave that starts between these dates.</p>
          <FormError message={badDates ? "Choose a real start and end date." : null} />
        </form>
      </div>

      {page.items.length === 0 ? (
        <p className="rounded-sheet border border-dashed border-line px-5 py-10 text-center text-muted">
          {filtered ? "No past leave for these filters." : "No past leave yet."}
        </p>
      ) : (
        <PastTable leaves={page.items} nowIso={nowIso} />
      )}

      {page.next_before ? (
        <Link
          href={leaveHref("past", { ...keep, before: page.next_before })}
          prefetch={false}
          className="flex min-h-11 items-center self-center font-bold text-link underline-offset-4 hover:underline"
        >
          Older leave
        </Link>
      ) : null}

      <ExportForm
        action="/admin/leave/export"
        path="/admin/leave"
        params={{ view: "past", hostel: hostel?.id }}
        heading="Download the leave register"
        blurb={`Every home leave that starts between these dates (IST)${hostel ? ` in ${hostel.name}` : ""}, as a spreadsheet, with its status, who decided it, and when the student left and came back. Up to 92 days at a time.`}
        error={exportError}
        from={from}
        to={to}
        hostel={hostel?.id}
        kind="leave"
      />
    </>
  );
}

function PastTable({ leaves, nowIso }: { leaves: AdminLeave[]; nowIso: string }): ReactNode {
  const th = "px-3 py-3 font-normal";
  return (
    <div
      role="region"
      aria-label="Past home leave"
      tabIndex={0}
      className="overflow-x-auto rounded-sheet border border-line bg-surface"
    >
      <table className="w-full min-w-[60rem] text-left text-sm">
        <thead className="border-b border-line text-muted">
          <tr>
            <th scope="col" className={`${th} pl-4`}>
              Student
            </th>
            <th scope="col" className={th}>
              Dates
            </th>
            <th scope="col" className={th}>
              Left
            </th>
            <th scope="col" className={th}>
              Back
            </th>
            <th scope="col" className={th}>
              Status
            </th>
            <th scope="col" className={th}>
              Decided by
            </th>
            <th scope="col" className={`${th} pr-4`}>
              <span className="sr-only">Correct</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {leaves.map((leave) => (
            <PastRow key={leave.id} leave={leave} nowIso={nowIso} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PastRow({ leave, nowIso }: { leave: AdminLeave; nowIso: string }): ReactNode {
  const outing = leave.outing ?? null;
  const cell = "px-3 py-3 align-top";
  const lateBack = outing?.returned_at && outing.late_minutes > 0;
  return (
    <tr>
      <th scope="row" className={`${cell} pl-4 font-normal`}>
        <p className="font-bold text-ink">
          {leave.student_id ? (
            <Link
              href={recordHref(leave.student_id, "leave")}
              prefetch={false}
              className="underline decoration-line underline-offset-4 hover:decoration-ink"
            >
              {leave.name}
            </Link>
          ) : (
            leave.name
          )}
        </p>
        <p className="text-muted">
          {[leave.roll_no, leave.hostel ?? "No hostel"].filter(Boolean).join(" · ")}
        </p>
      </th>
      <td className={`${cell} text-ink`}>
        <p>{datesText(leave)}</p>
        <p className="break-words text-muted">to {leave.destination}</p>
        {leave.original_end_day ? (
          <p className="text-muted">Return day moved from {dayText(leave.original_end_day)}</p>
        ) : null}
      </td>
      <td className={`${cell} text-ink`}>
        {outing ? (
          <>
            <p className="tabular-nums">{formatWhen(outing.left_at)}</p>
            <Via via={outing.out_via} gate={outing.out_gate} />
          </>
        ) : (
          <p className="text-muted">Did not start</p>
        )}
      </td>
      <td className={`${cell} text-ink`}>
        {outing?.returned_at ? (
          <p className="tabular-nums">{formatWhen(outing.returned_at)}</p>
        ) : null}
        {outing && inViaLabel(outing.in_via) ? (
          <p className="text-muted">{inViaLabel(outing.in_via)}</p>
        ) : null}
      </td>
      <td className={cell}>
        <span className="flex flex-wrap gap-1.5 font-bold">
          <span className="rounded-full bg-line px-2.5 py-0.5 text-ink">
            {leavePhaseLabel(leave)}
          </span>
          {lateBack ? (
            <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-accent">
              {formatMinutes(outing.late_minutes)} late
            </span>
          ) : null}
        </span>
      </td>
      <td className={`${cell} text-muted`}>
        <DecidedBy leave={leave} />
      </td>
      <td className={`${cell} pr-4`}>
        {outing?.returned_at ? (
          <span className="flex flex-wrap justify-end gap-2">
            <CorrectionDialog outing={outing} kind="return_time" nowIso={nowIso} />
            <CorrectionDialog outing={outing} kind="cancel" nowIso={nowIso} />
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/** Who decided it and when, or why nobody did (as LeaveCard says it). */
function DecidedBy({ leave }: { leave: AdminLeave }): ReactNode {
  if (leave.decided_by || leave.decided_at) {
    return (
      <>
        {leave.decided_by ? <p className="text-ink">{leave.decided_by}</p> : null}
        {leave.decided_at ? <p className="tabular-nums">{formatWhen(leave.decided_at)}</p> : null}
      </>
    );
  }
  if (leave.status === "cancelled") return <p>Cancelled by the student.</p>;
  if (leave.status === "expired") return <p>Nobody decided it before its dates.</p>;
  return null;
}
