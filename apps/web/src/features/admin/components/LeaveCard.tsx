"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { Contact } from "@/features/admin/components/Contact";
import { CorrectionDialog } from "@/features/admin/components/CorrectionForms";
import { formatWhen } from "@/features/admin/format";
import { changeLeaveEnd, decideLeave } from "@/features/admin/leave-actions";
import { recordHref } from "@/features/admin/record";
import { Via } from "@/features/admin/components/Via";
import {
  addDays,
  datesText,
  dayText,
  leavePhaseLabel,
  MAX_NIGHTS,
} from "@/features/home-leave/limits";
import { formatMinutes } from "@/features/outings/time";
import type { AdminLeave, FormState, LeavePhase, LeaveStatus } from "@/lib/types";

const EMPTY: FormState = { error: null };
// Built from code points so the source stays ASCII.
const SAVING = `Saving${String.fromCodePoint(0x2026)}`;
const DOT = ` ${String.fromCodePoint(0xb7)} `;
const OPEN_QUOTE = String.fromCodePoint(0x201c);
const CLOSE_QUOTE = String.fromCodePoint(0x201d);

/** Each state's chip: the word carries it, the colour only backs it up. */
function chipClass(status: LeaveStatus, phase: LeavePhase | null | undefined): string {
  if (status === "pending") return "bg-accent-soft text-accent";
  if (status === "declined") return "bg-danger-soft text-danger";
  if (status !== "approved") return "bg-line text-muted";
  if (phase === "overdue") return "bg-danger-soft text-danger";
  if (phase === "away") return "bg-out-soft text-out";
  if (phase === "back") return "bg-line text-ink";
  return "bg-good-soft text-good";
}

/**
 * One home leave as the hostel office sees it: who, when, where, why, that a parent knows,
 * whom to call, and what can be done now: decide a waiting one (with an optional "called
 * parent" tick), move an approved one's return day, or record the return of one under way
 * (the Register's correction dialog, on its outing, which comes with the leave).
 */
export function LeaveCard({
  leave,
  today,
  nowIso,
}: {
  leave: AdminLeave;
  /** The server's IST date (YYYY-MM-DD). */
  today: string;
  /** The server's request time, for the correction dialog. */
  nowIso: string;
}): ReactNode {
  const headingId = useId();
  const outing = leave.outing ?? null;
  const away = leave.phase === "away" || leave.phase === "overdue";
  const open = leave.status === "approved" && leave.phase !== "back";
  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-sheet border border-line bg-surface p-4 sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={headingId} className="font-display text-subtitle text-ink">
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
          </h2>
          <p className="truncate text-small text-muted">
            {[leave.roll_no, leave.hostel ?? "No hostel", leave.email].filter(Boolean).join(DOT)}
          </p>
        </div>
        <span className="flex flex-wrap gap-2">
          {leave.waiting_on === "head_office" ? (
            <span className="rounded-full border border-line px-2 py-1 text-small font-bold text-ink">
              With the head wardens
            </span>
          ) : null}
          <span
            className={`rounded-full px-2 py-1 text-small font-bold ${chipClass(leave.status, leave.phase)}`}
          >
            {leavePhaseLabel(leave)}
          </span>
          {leave.phase === "overdue" && outing ? (
            <span className="rounded-full bg-danger-soft px-2 py-1 text-small font-bold text-danger">
              {formatMinutes(outing.late_minutes)} late
            </span>
          ) : null}
        </span>
      </header>

      <div className="flex flex-col gap-1">
        <p className="text-ink">
          <strong>{datesText(leave)}</strong> to {leave.destination}
        </p>
        {leave.reason ? <p className="break-words text-ink">{leave.reason}</p> : null}
        <p className="text-small text-muted">
          Parent or guardian knows (declared {formatWhen(leave.parent_knows_at)}). Booked{" "}
          {formatWhen(leave.created_at)}.
        </p>
        {leave.original_end_day ? (
          <p className="text-small text-muted">
            Return day moved from {dayText(leave.original_end_day)}.
          </p>
        ) : null}
        {outing ? (
          <p className="flex flex-wrap gap-x-2 text-small text-ink">
            <span>Left {formatWhen(outing.left_at)}</span>
            <Via via={outing.out_via} gate={outing.out_gate} />
          </p>
        ) : null}
        {away && leave.expected_return_at ? (
          <p
            className={`text-small font-bold ${leave.phase === "overdue" ? "text-danger" : "text-ink"}`}
          >
            Due back {formatWhen(leave.expected_return_at)}
          </p>
        ) : null}
      </div>

      {leave.emergency_phone || leave.emergency_name ? (
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <Contact
            label={
              leave.emergency_relation
                ? `Emergency contact (${leave.emergency_relation})`
                : "Emergency contact"
            }
            name={leave.emergency_name}
            phone={leave.emergency_phone}
          />
        </dl>
      ) : null}

      {leave.status === "pending" ? <Decide leave={leave} /> : <Decided leave={leave} />}

      {open ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <ChangeEndDialog leave={leave} today={today} away={away} />
          {away && outing ? (
            <CorrectionDialog outing={outing} kind="return" nowIso={nowIso} />
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function Decide({ leave }: { leave: AdminLeave }): ReactNode {
  const [state, action] = useActionState(decideLeave, EMPTY);
  const id = useId();
  return (
    <form action={action} className="flex flex-col gap-4 border-t border-line pt-4">
      <input type="hidden" name="leave_id" value={leave.id} />
      <label className="flex min-h-12 cursor-pointer items-center gap-4 text-ink">
        <input
          type="checkbox"
          name="called_parent"
          defaultChecked={state.fields?.called_parent === "on"}
          className="size-5 shrink-0 accent-[var(--accent-text)]"
        />
        I called their parent or guardian (optional)
      </label>
      <label htmlFor={`${id}-note`} className="flex flex-col gap-2 text-small font-bold text-ink">
        Note to the student
        <span className="font-normal text-muted">Needed when declining.</span>
        <input
          id={`${id}-note`}
          name="note"
          maxLength={200}
          defaultValue={state.fields?.note}
          className="min-h-12 rounded-control border border-line bg-page px-4 font-normal text-ink focus:border-focus focus:outline-none"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton name="decision" value="approve" pendingLabel={SAVING}>
          Approve
        </SubmitButton>
        <SubmitButton name="decision" value="decline" variant="secondary" pendingLabel={SAVING}>
          Decline
        </SubmitButton>
        <p role="alert" className="text-small font-bold text-danger">
          {state.error ?? ""}
        </p>
      </div>
    </form>
  );
}

function Decided({ leave }: { leave: AdminLeave }): ReactNode {
  if (!leave.decided_by && !leave.decided_at) {
    if (leave.status === "cancelled") {
      return (
        <p className="border-t border-line pt-4 text-small text-muted">Cancelled by the student.</p>
      );
    }
    if (leave.status === "expired") {
      return (
        <p className="border-t border-line pt-4 text-small text-muted">
          Nobody decided it before its dates.
        </p>
      );
    }
    return null;
  }
  const verb = leave.status === "declined" ? "Declined" : "Approved";
  return (
    <p className="border-t border-line pt-4 text-small text-muted">
      {verb}
      {leave.decided_by ? ` by ${leave.decided_by}` : ""}
      {leave.decided_at ? `, ${formatWhen(leave.decided_at)}` : ""}
      {leave.called_parent ? ", after calling their parent or guardian" : ""}
      {leave.note ? `: ${OPEN_QUOTE}${leave.note}${CLOSE_QUOTE}` : ""}
    </p>
  );
}

/**
 * Moves the return day (the student phoned), in a native modal dialog like the Register's
 * corrections: it keeps focus inside, closes on Escape and gives focus back to its button.
 */
function ChangeEndDialog({
  leave,
  today,
  away,
}: {
  leave: AdminLeave;
  today: string;
  away: boolean;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const fieldId = useId();
  const [state, action] = useActionState(changeLeaveEnd, EMPTY);
  useEffect(() => {
    if (state.notice) dialog.current?.close();
  }, [state]);
  const first = addDays(leave.start_day, 1);
  const min = away && today > first ? today : first;
  const max = addDays(leave.start_day, MAX_NIGHTS);
  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        className="inline-flex min-h-12 items-center rounded-control px-4 text-small font-bold text-accent ring-1 ring-line hover:bg-accent-soft"
      >
        Change return day
        <span className="sr-only">: {leave.name}</span>
      </button>
      <p aria-live="polite" className="text-small text-good empty:hidden">
        {state.notice ?? ""}
      </p>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-sheet border border-line bg-surface p-4 text-left text-ink backdrop:bg-[rgba(var(--tint),0.55)] sm:p-6"
      >
        <form action={action} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 id={titleId} className="font-display text-subtitle text-ink">
              Change return day: {leave.name}
            </h2>
            <p className="text-small text-muted">
              {datesText(leave)}. At most {MAX_NIGHTS} nights from {dayText(leave.start_day)}.
              {away ? " The late alert follows the new return time." : ""} The student is told.
            </p>
          </div>
          <input type="hidden" name="leave_id" value={leave.id} />
          <input type="hidden" name="start_day" value={leave.start_day} />
          <input type="hidden" name="away" value={away ? "1" : ""} />
          <Field
            id={`${fieldId}-end`}
            type="date"
            name="end_day"
            label="New return day"
            min={min}
            max={max}
            required
            defaultValue={state.fields?.end_day ?? leave.end_day}
          />
          <Field
            id={`${fieldId}-note`}
            name="note"
            label="Note (optional)"
            hint="Kept on the record with your name."
            maxLength={200}
            autoComplete="off"
            defaultValue={state.fields?.note}
          />
          <FormError message={state.error} />
          <div className="flex flex-wrap gap-2">
            <SubmitButton pendingLabel={SAVING}>Save return day</SubmitButton>
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              className="min-h-12 rounded-control px-6 font-bold text-accent ring-1 ring-line hover:bg-accent-soft"
            >
              Close
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
