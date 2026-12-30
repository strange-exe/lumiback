"use client";

import { useActionState, type ReactNode } from "react";

import { SubmitButton } from "@/components/ui/SubmitButton";
import { Contact } from "@/features/admin/components/Contact";
import { formatHours, formatWhen } from "@/features/admin/format";
import { decideRequest } from "@/features/admin/rules-actions";
import type { AdminRequest, FormState } from "@/lib/types";

const EMPTY: FormState = { error: null };

const STATUS: Record<AdminRequest["status"], { label: string; className: string }> = {
  pending: { label: "Waiting for you", className: "bg-accent-soft text-accent" },
  approved: { label: "Approved", className: "bg-good-soft text-good" },
  declined: { label: "Declined", className: "bg-danger-soft text-danger" },
  cancelled: { label: "Cancelled by student", className: "bg-line text-muted" },
};

/**
 * One outing request (a day that needs approval): who, why, for how long, whom to call; and a
 * decision. `past`: an earlier day's request, shown as a record (its day is over, so no decision).
 */
export function RequestCard({
  request,
  past = false,
}: {
  request: AdminRequest;
  past?: boolean;
}): ReactNode {
  const [state, action] = useActionState(decideRequest, EMPTY);
  const status =
    past && request.status === "pending"
      ? { label: "Never decided", className: "bg-line text-muted" }
      : STATUS[request.status];
  const minutes = request.requested_minutes ?? request.max_minutes;
  return (
    <article
      aria-labelledby={`request-${request.id}`}
      className="flex flex-col gap-4 rounded-sheet border border-line bg-surface p-4 sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={`request-${request.id}`} className="font-display text-subtitle text-ink">
            {request.name}
          </h2>
          <p className="truncate text-small text-muted">
            {[request.roll_no, request.hostel ?? "No hostel chosen", request.email]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <span className="flex flex-wrap gap-2">
          {request.again ? (
            <span className="rounded-full border border-line px-2 py-1 text-small font-bold text-ink">
              Another outing today
            </span>
          ) : null}
          <span className={`rounded-full px-2 py-1 text-small font-bold ${status.className}`}>
            {status.label}
            {request.used ? " · used" : ""}
          </span>
        </span>
      </header>

      <div className="flex flex-col gap-1">
        <p className="text-ink">{request.purpose}</p>
        <p className="text-small text-muted">
          {minutes ? `For ${formatHours(minutes)}` : "For the day's limit"}
          {request.requested_minutes && request.max_minutes
            ? ` (allowed up to ${formatHours(request.max_minutes)})`
            : ""}
          {" · asked "}
          {formatWhen(request.created_at)}
        </p>
      </div>

      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <Contact label="Student" phone={request.phone} />
        <Contact
          label={`Emergency contact (${request.emergency_relation})`}
          name={request.emergency_name}
          phone={request.emergency_phone}
        />
      </dl>

      {request.status === "pending" && !past ? (
        <form action={action} className="flex flex-col gap-4 border-t border-line pt-4">
          <input type="hidden" name="request_id" value={request.id} />
          <label className="flex flex-col gap-2 text-small font-bold text-ink">
            Note to the student
            <span className="font-normal text-muted">Needed when declining.</span>
            <input
              name="note"
              maxLength={200}
              defaultValue={state.fields?.note}
              className="min-h-12 rounded-control border border-line bg-page px-4 font-normal text-ink focus:border-focus focus:outline-none"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton name="decision" value="approve" pendingLabel="Saving…">
              Approve
            </SubmitButton>
            <SubmitButton
              name="decision"
              value="decline"
              variant="secondary"
              pendingLabel="Saving…"
            >
              Decline
            </SubmitButton>
            <p role="alert" className="text-small font-bold text-danger">
              {state.error ?? ""}
            </p>
          </div>
        </form>
      ) : request.decided_by ? (
        <p className="border-t border-line pt-4 text-small text-muted">
          {request.status === "approved" ? "Approved" : "Declined"} by {request.decided_by}
          {request.decided_at ? `, ${formatWhen(request.decided_at)}` : ""}
          {request.note ? `: “${request.note}”` : ""}
        </p>
      ) : null}
    </article>
  );
}
