"use client";

import { CaretRight } from "@phosphor-icons/react";
import Link from "next/link";
import { useActionState, type ReactNode } from "react";

import { FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { formatPhone } from "@/features/admin/format";
import { cancelLeave, startLeave } from "@/features/home-leave/actions";
import { LeaveForm } from "@/features/home-leave/components/LeaveForm";
import { canStartNow, datesText, dayText, leavePanelView } from "@/features/home-leave/limits";
import type { FormState, LeaveList, LeaveOut, Profile } from "@/lib/types";

const INITIAL: FormState = { error: null };
const ACCOUNT = "/account#outing-details-heading";
const ELLIPSIS = String.fromCodePoint(0x2026);

/** End the office's text with one full stop, whatever punctuation they typed. */
function sentence(text: string): string {
  return `${text.trim().replace(/[.!?]$/, "")}.`;
}

/**
 * Home leave on Today (shown while campus.leave_enabled: leave is switched on, or the student
 * has an open leave): the open leave's state (waiting, or approved with "I've left for home" on
 * its days), or, only while `booking`, the booking form with the latest decline or expiry while
 * its dates are still to come. A leave under way shows as the outing itself (OutView), not here.
 * `out`: the student is out on an ordinary outing, so only a waiting or approved leave shows, to
 * read and to cancel: no booking, and no starting it until they are back in (as the Android
 * app's Leave card does).
 */
export function LeavePanel({
  leave,
  profile,
  today,
  booking,
  out = false,
}: {
  leave: LeaveList;
  profile: Profile | null;
  /** The server's IST date (YYYY-MM-DD), so the choices match on server and browser. */
  today: string;
  /** New bookings are taken (campus.leave_booking). */
  booking: boolean;
  out?: boolean;
}): ReactNode {
  const view = leavePanelView(leave, booking, out);
  const open = leave.open;
  if (view === "waiting" && open) return <Waiting leave={open} />;
  if (view === "booked" && open) return <Booked leave={open} today={today} out={out} />;
  if (view !== "book") return null; // under way (Today shows the outing), or booking is closed
  const latest = leave.past[0];
  const news =
    latest &&
    (latest.status === "declined" || latest.status === "expired") &&
    latest.end_day >= today
      ? latest
      : null;
  return <Book profile={profile} today={today} news={news} />;
}

function CancelForm({ leave, label }: { leave: LeaveOut; label: string }): ReactNode {
  const [state, action] = useActionState(cancelLeave, INITIAL);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="leave_id" value={leave.id} />
      <SubmitButton
        variant="quiet"
        pendingLabel={`Cancelling${ELLIPSIS}`}
        className="min-h-12 text-small"
      >
        {label}
      </SubmitButton>
      <FormError message={state.error} />
    </form>
  );
}

function Waiting({ leave }: { leave: LeaveOut }): ReactNode {
  return (
    <section
      aria-labelledby="leave-heading"
      className="flex flex-col gap-2 rounded-control bg-accent-soft p-4"
    >
      <h2 id="leave-heading" className="font-bold text-accent">
        Home leave: waiting for approval
      </h2>
      <p className="text-ink">
        {datesText(leave)} to {leave.destination}. Your hostel&apos;s wardens will decide; this page
        shows it when they do.
      </p>
      <CancelForm leave={leave} label="Cancel leave request" />
    </section>
  );
}

function Booked({
  leave,
  today,
  out,
}: {
  leave: LeaveOut;
  today: string;
  out: boolean;
}): ReactNode {
  const [state, action] = useActionState(startLeave, INITIAL);
  const onItsDays = canStartNow(leave, today);
  // Out on an outing: the leave can't start until they have tapped in from it.
  const startable = onItsDays && !out;
  let how = `Scan out at the gate when you leave on ${dayText(leave.start_day)}.`;
  if (onItsDays) {
    how = out
      ? "Tap in from this outing first, then scan out at the gate when you leave for home."
      : "Scan out at the gate when you leave, or tell us here if you've already gone.";
  }
  return (
    <section
      aria-labelledby="leave-heading"
      className="flex flex-col gap-4 rounded-control bg-good-soft p-4"
    >
      <h2 id="leave-heading" className="font-bold text-good">
        Home leave approved
      </h2>
      <p className="text-ink">
        {datesText(leave)} to {leave.destination}. {how}
        {leave.original_end_day ? " The hostel office changed your return day." : ""}
      </p>
      {startable ? (
        <form action={action} className="flex flex-col gap-1">
          <input type="hidden" name="leave_id" value={leave.id} />
          <SubmitButton pendingLabel={`Starting${ELLIPSIS}`}>I&apos;ve left for home</SubmitButton>
          <FormError message={state.error} />
        </form>
      ) : null}
      <CancelForm leave={leave} label="Cancel leave" />
    </section>
  );
}

function Book({
  profile,
  today,
  news,
}: {
  profile: Profile | null;
  today: string;
  news: LeaveOut | null;
}): ReactNode {
  const contactMissing = profile !== null && (!profile.emergency_phone || !profile.hostel_id);
  return (
    <details
      className="group rounded-sheet border border-line bg-surface p-4 sm:p-6"
      // Open while there is news to read about the last request.
      open={news !== null || undefined}
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4">
        <span className="font-display text-headline text-ink">Going home for a few nights?</span>
        <CaretRight
          size={20}
          weight="bold"
          aria-hidden="true"
          className="shrink-0 text-accent transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
      </summary>
      <div className="mt-4 flex flex-col gap-4">
        <p className="text-small text-muted">
          Book home leave for your hostel&apos;s wardens to approve. Once approved, scan out at the
          gate when you leave and scan in when you&apos;re back. To change your return day, call the
          hostel office.
        </p>
        {news ? (
          <p role="status" className="text-small font-bold text-danger">
            {news.status === "declined"
              ? `Your leave for ${dayText(news.start_day)} was declined${news.note ? `: ${sentence(news.note)}` : "."}`
              : `Your leave for ${dayText(news.start_day)} wasn't approved in time.`}{" "}
            You can book again.
          </p>
        ) : null}
        <div className="flex flex-col gap-1 rounded-control bg-page p-4 text-small">
          <p className="text-muted">Your emergency contact (the office may call them)</p>
          {profile?.emergency_phone ? (
            <p className="text-ink">
              {profile.emergency_name}
              {profile.emergency_relation ? ` (${profile.emergency_relation})` : ""},{" "}
              <span className="tabular-nums">{formatPhone(profile.emergency_phone)}</span>
            </p>
          ) : (
            <p className="text-ink">Not added yet.</p>
          )}
          {contactMissing ? (
            <p className="font-bold text-danger">
              Add your emergency contact and choose your hostel in Account before you book.
            </p>
          ) : null}
          <Link
            href={ACCOUNT}
            className="flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
          >
            Edit in Account
          </Link>
        </div>
        <LeaveForm today={today} />
      </div>
    </details>
  );
}
