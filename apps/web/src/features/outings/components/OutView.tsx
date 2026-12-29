import Link from "next/link";
import type { ReactNode } from "react";

import { LedStage } from "@/components/led/LedBoard";
import { OfficeHelp } from "@/features/outings/components/OfficeHelp";
import { OutBoard } from "@/features/outings/components/OutBoard";
import { LateReply, ReturnButton } from "@/features/outings/components/OutingControls";
import { RunningLate } from "@/features/outings/components/RunningLate";
import { dueLine, lateChoices } from "@/features/outings/running-late";
import { SafeReturnNote, type SafeReturnState } from "@/features/outings/components/SafeReturnNote";
import { formatDay, formatMinutes, formatTime } from "@/features/outings/time";
import type { Outing } from "@/lib/types";

/**
 * Shown while the student is out: where, the status board, when they're due, and "I'm back".
 * On home leave: the return day, and no "I'm back" or running late.
 */
export function OutView({
  outing,
  serverNow,
  safeReturn = "off",
}: {
  outing: Outing;
  serverNow: string;
  safeReturn?: SafeReturnState;
}): ReactNode {
  const overdue = outing.status === "overdue";
  const moved = outing.original_return_at
    ? dueLine(outing.expected_return_at, outing.original_return_at)
    : null;
  // Home leave ends only where someone sees the student back (a gate scan, or the office), and
  // running late isn't offered on it: Help and the office's number stay.
  const leave = outing.home_leave ?? null;
  const lateOptions = leave ? [] : lateChoices(outing.running_late_choices);
  // Days away: each time with its day.
  const when = (iso: string): string =>
    leave ? `${formatDay(iso)}, ${formatTime(iso)}` : formatTime(iso);
  let eyebrow = overdue ? "Still out at" : "You're out at";
  if (leave) eyebrow = overdue ? "Overdue from home leave in" : "On home leave in";
  let via = outing.out_via === "gate" ? "Tapped out at a gate" : "Checked out in the app";
  if (leave) via = outing.out_via === "gate" ? "Started at a gate" : "Started in the app";

  return (
    <section aria-labelledby="out-heading" className="flex flex-col gap-6">
      <div>
        <p className="font-display text-lg text-muted">{eyebrow}</p>
        <h1 id="out-heading" className="font-display text-title text-ink">
          {outing.destination ?? (leave ? "Home" : "Your outing")}
        </h1>
      </div>

      <LedStage tour="status">
        <OutBoard
          dueAt={outing.expected_return_at}
          serverNow={serverNow}
          leftLabel={when(outing.left_at)}
          dueLabel={when(outing.expected_return_at)}
          via={via}
          long={leave !== null}
          ticker={
            safeReturn === "live" ? "Your emergency contact can follow you until you're back" : null
          }
        />
      </LedStage>

      {leave ? (
        <p role="status" className="rounded-control bg-accent-soft px-4 py-3 text-ink">
          <strong>On home leave, back by {when(outing.expected_return_at)}.</strong> Scan in at the
          gate when you&apos;re back. Delayed? Call the hostel office: only they can change your
          return day.
        </p>
      ) : null}

      {/* Always mounted, so the new time is announced when "Running late?" (which unmounts
          once used) moves it. */}
      <div aria-live="polite" className="empty:hidden">
        {moved ? (
          <p className="rounded-control bg-accent-soft px-4 py-3 text-ink">
            <strong>{moved}.</strong> You told the hostel office you&apos;re running late.
          </p>
        ) : null}
      </div>

      {overdue && (
        <p role="status" className="rounded-control bg-danger-soft px-4 py-3 text-danger">
          You&apos;re {formatMinutes(outing.late_minutes)} late.
        </p>
      )}

      {/* Today has ambient light: its forms, errors and notices sit on an L1 pane (2.4 rule). */}
      <div className="glass-pane flex flex-col gap-6 rounded-sheet p-4 sm:p-6">
        {overdue ? (
          outing.late_reply ? (
            <p role="status" className="rounded-control bg-accent-soft px-4 py-3 text-ink">
              Thanks. You said you&apos;re {outing.late_reply === "safe" ? "safe" : "on your way"};
              the hostel office can see your answer.
            </p>
          ) : (
            <LateReply />
          )
        ) : null}
        {lateOptions.length > 0 ? (
          <RunningLate dueAt={outing.expected_return_at} choices={lateOptions} />
        ) : null}
        <SafeReturnNote sessionId={outing.safe_return_session_id ?? null} state={safeReturn} />
        {leave ? null : <ReturnButton />}
        {outing.correction?.status === "pending" ? (
          <p className="text-center text-sm text-muted">
            You asked the hostel office to correct this outing. Waiting for their answer.
          </p>
        ) : (
          <Link
            href={`/history?fix=${encodeURIComponent(outing.id)}#outing-${encodeURIComponent(outing.id)}`}
            className="flex min-h-11 items-center justify-center self-center px-2 text-sm font-bold text-accent underline-offset-4 hover:underline"
          >
            Forgot to tap in?
          </Link>
        )}
        <OfficeHelp office={outing.office} />
      </div>
    </section>
  );
}
