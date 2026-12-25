import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { adminApi } from "@/features/admin/api";
import { LeaveCard } from "@/features/admin/components/LeaveCard";
import { istToday } from "@/features/admin/format";
import { LEAVE_VIEWS, leaveCutNotice, leaveView } from "@/features/home-leave/limits";
import { ApiError } from "@/lib/api-error";
import { requireStaff } from "@/lib/session";
import type { AdminOuting, LeaveView } from "@/lib/types";

export const metadata: Metadata = { title: "Home leave" };

interface PageProps {
  searchParams: Promise<{ view?: string | string[] }>;
}

const EMPTY: Record<LeaveView, string> = {
  waiting: "No leave waiting for a decision. Students' bookings appear here as they send them.",
  booked: "No approved leave that hasn't started yet.",
  away: "Nobody is away on home leave.",
  past: "No past leave yet.",
};

const INTRO: Record<LeaveView, string> = {
  waiting: "Oldest first. Approve or decline; the student is told straight away.",
  booked: "Approved and not started. They scan out at the gate when they leave.",
  away: "Overdue first. They scan in at the gate when they're back, or you record the return.",
  past: "Newest first: back, declined, cancelled or expired.",
};

/**
 * The office's home leave (only while overview.leave_enabled: leave is switched on, or this
 * office's hostels have any leave on record; a 404 otherwise): waiting for a decision, booked,
 * away and past, one view at a time.
 */
export default async function LeavePage({ searchParams }: PageProps): Promise<ReactNode> {
  const { token } = await requireStaff();
  const view = leaveView((await searchParams).view);
  const overview = await adminApi.overview(token).catch(() => null);
  if (overview && !overview.leave_enabled) notFound();
  let leaves;
  try {
    leaves = await adminApi.leave(token, view);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  // Away: each leave's outing as the Register lists it, for its "Record return" dialog.
  const outings = new Map<string, AdminOuting>();
  if (view === "away" && leaves.length > 0) {
    for (const o of await adminApi.outings(token, "leave").catch(() => [])) outings.set(o.id, o);
  }
  const today = istToday();
  const nowIso = new Date().toISOString(); // rendered per request: the server's clock
  const waiting = overview?.pending_leave ?? 0;
  const cutNotice = leaveCutNotice(view, leaves.length); // null: the whole view is here

  return (
    <section aria-labelledby="leave-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 id="leave-heading" className="font-display text-title text-ink">
          Home leave
        </h1>
        <p className="max-w-[65ch] text-muted">
          Students book 1 to 15 nights home, up to 30 days ahead, and say a parent or guardian
          knows. The wardens of their hostel decide; head wardens can decide any. To change a return
          day, use Change return day once the student has phoned you.
        </p>
      </div>

      <nav aria-label="Leave" className="self-start">
        <ul className="flex flex-wrap gap-1 rounded-control bg-accent-soft p-1">
          {LEAVE_VIEWS.map((v) => {
            const count = v.value === "waiting" ? waiting : 0;
            return (
              <li key={v.value}>
                <Link
                  href={v.value === "waiting" ? "/admin/leave" : `/admin/leave?view=${v.value}`}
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

      <p className="text-sm text-muted">{INTRO[view]}</p>
      {cutNotice ? <p className="text-sm text-muted">{cutNotice}</p> : null}

      {leaves.length === 0 ? (
        <p className="rounded-sheet border border-dashed border-line px-5 py-10 text-center text-muted">
          {EMPTY[view]}
        </p>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {leaves.map((leave) => (
            <LeaveCard
              key={leave.id}
              leave={leave}
              outing={leave.outing_id ? (outings.get(leave.outing_id) ?? null) : null}
              today={today}
              nowIso={nowIso}
            />
          ))}
        </div>
      )}
    </section>
  );
}
