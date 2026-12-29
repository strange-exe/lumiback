import type { Metadata } from "next";
import type { ReactNode } from "react";

import { LedBoard, LedStage } from "@/components/led/LedBoard";
import { LedFigure } from "@/components/led/LedFigure";
import { studentBoardApi } from "@/features/board/api";
import { HomeBoard } from "@/features/board/components/HomeBoard";
import { istToday } from "@/features/admin/format";
import { leaveApi } from "@/features/home-leave/api";
import { LeavePanel } from "@/features/home-leave/components/LeavePanel";
import { outingsApi } from "@/features/outings/api";
import { CheckOutForm } from "@/features/outings/components/CheckOutForm";
import { OutView } from "@/features/outings/components/OutView";
import type { SafeReturnState } from "@/features/outings/components/SafeReturnNote";
import { RequestPanel } from "@/features/outings/components/RequestPanel";
import { isFreeNow, RulesCard } from "@/features/outings/components/RulesCard";
import { closedAt } from "@/features/outings/rules";
import { formatTime } from "@/features/outings/time";
import { shareApi } from "@/features/share/api";
import { requireUser } from "@/lib/session";
import type { Outing } from "@/lib/types";

export const metadata: Metadata = { title: "Today" };

function Notice({
  children,
  tone = "accent",
}: {
  children: ReactNode;
  tone?: "accent" | "danger";
}): ReactNode {
  return (
    <p
      role="status"
      className={`rounded-control p-4 text-ink ${tone === "danger" ? "bg-danger-soft" : "bg-accent-soft"}`}
    >
      {children}
    </p>
  );
}

/**
 * An L1 glass pane (redesign.md 2.5): Today has ambient light, so forms and status-tone text sit
 * on one of these, never on the page itself.
 */
function Pane({ children }: { children: ReactNode }): ReactNode {
  return <div className="glass-pane rounded-sheet p-4 sm:p-6">{children}</div>;
}

/** Whether the emergency contact is following this outing (see SafeReturnNote). */
async function safeReturnState(
  token: string,
  outing: Outing,
  param: string | undefined,
): Promise<SafeReturnState> {
  const id = outing.safe_return_session_id;
  if (!id) return param === "off" ? "failed" : "off";
  // Unknown (couldn't load): say it's on, which is what the student chose.
  const share = await shareApi.session(token, id).catch(() => null);
  return share && share.status !== "active" ? "stopped" : "live";
}

interface PageProps {
  /** safe_return=off: the student ticked safe return at check-out, but it couldn't start. */
  searchParams: Promise<{ safe_return?: string }>;
}

export default async function HomePage({ searchParams }: PageProps): Promise<ReactNode> {
  const { user, token, viewingAs } = await requireUser();
  // Read alongside the rest; the board is below the main task, so a failure only hides it.
  const boardPosts = studentBoardApi.feed(token).catch(() => null);
  const board = <HomeBoard posts={boardPosts} viewing={viewingAs !== null} />;
  const outing = await outingsApi.current(token);

  if (outing) {
    // Out on an ordinary outing: a leave that is waiting or approved still shows below, to read
    // and to cancel. Read only while campus.leave_enabled (switched on, or this student has an
    // open leave), as on the in view below, so a campus without home leave never hears that it
    // failed to load. Null without it (or when the campus couldn't be read), or when this outing
    // is the leave; undefined: it couldn't be loaded.
    const leaveRead = outing.home_leave
      ? null
      : outingsApi
          .campus(token)
          .then((campus) =>
            campus?.leave_enabled ? leaveApi.mine(token).catch(() => undefined) : null,
          );
    const [safeReturn, leave] = await Promise.all([
      safeReturnState(token, outing, (await searchParams).safe_return),
      leaveRead,
    ]);
    return (
      <div className="flex flex-col gap-10">
        <OutView outing={outing} serverNow={new Date().toISOString()} safeReturn={safeReturn} />
        {leave === undefined ? (
          <Notice tone="danger">Couldn&apos;t load your home leave. Reload to try again.</Notice>
        ) : null}
        {leave ? (
          <LeavePanel leave={leave} profile={null} today={istToday()} booking={false} out />
        ) : null}
        {board}
      </div>
    );
  }

  // Rendered per request, so the server's clock decides what is open right now.
  const now = new Date();
  const campus = await outingsApi.campus(token); // null: couldn't be loaded
  const rules = campus?.today ?? null; // null with campus loaded: no rules set up
  const free = rules ? isFreeNow(rules, now) : false;
  const closed = rules ? closedAt(rules, now.getTime()) : null;
  // A request can be sent before outings open, but not once they're over for today.
  const formNeeded = Boolean(rules?.needs_form) && !free && closed !== "after";
  // undefined: the request couldn't be loaded (null: there is none today).
  // The profile also says whether safe return can be offered at check-out.
  // Home leave only while campus.leave_enabled (switched on, or this student has an open
  // leave); the form only while campus.leave_booking. Undefined: it couldn't be loaded.
  const [request, profile, leave] = await Promise.all([
    formNeeded ? outingsApi.request(token).catch(() => undefined) : null,
    outingsApi.profile(token).catch(() => null),
    campus?.leave_enabled ? leaveApi.mine(token).catch(() => undefined) : null,
  ]);
  const approved = request?.status === "approved" && !request.used;

  let body: ReactNode;
  if (!campus) {
    // The server still applies the rules: checking out stays possible, it just can't be previewed.
    body = (
      <>
        <Notice tone="danger">Couldn&apos;t load today&apos;s rules. Reload to try again.</Notice>
        <Pane>
          <CheckOutForm profile={profile} />
        </Pane>
      </>
    );
  } else if (!rules) {
    body = <Notice>Outing rules aren&apos;t set up yet. Ask the hostel office.</Notice>;
  } else {
    body = (
      <>
        <RulesCard rules={rules} free={free} />
        {closed === "after" ? (
          <Notice>
            <strong>Outings are over for today.</strong> {rules.label} hours were{" "}
            {formatTime(rules.opens_at)}–{formatTime(rules.return_by)}.
          </Notice>
        ) : null}
        {formNeeded && request === undefined ? (
          <Notice tone="danger">
            Couldn&apos;t load your outing request. Reload to try again.
          </Notice>
        ) : null}
        {formNeeded && request !== undefined ? (
          <Pane>
            <RequestPanel rules={rules} request={request} profile={profile} now={now.getTime()} />
          </Pane>
        ) : null}
        {/* On form days, checking out needs the approval first: the panel above comes first. */}
        {closed === "before" && (!formNeeded || approved) ? (
          <Notice>
            <strong>Not open yet.</strong> You can check out from {formatTime(rules.opens_at)}.
            Reload this page then.
          </Notice>
        ) : null}
        {closed === null && (!formNeeded || approved) ? (
          <Pane>
            <CheckOutForm profile={profile} />
          </Pane>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="checkout-heading" className="flex flex-col gap-6">
        <div>
          <p className="font-display text-headline text-muted">Hi {user.name.split(" ")[0]},</p>
          <h1 id="checkout-heading" className="font-display text-title text-ink">
            Heading out?
          </h1>
        </div>
        <LedStage tour="status">
          <LedBoard>
            <p className="text-small text-board-muted">Your status</p>
            <LedFigure
              text="IN"
              state="in"
              label="In: you're not checked out"
              className="py-1 text-[clamp(4.25rem,22vw,6.5rem)]"
            />
            <p className="border-t border-board-line pt-4 text-small text-board-muted">
              Check out before you leave, and tap in when you&apos;re back.
            </p>
          </LedBoard>
        </LedStage>
        {body}
        {leave === undefined ? (
          <Notice tone="danger">Couldn&apos;t load your home leave. Reload to try again.</Notice>
        ) : null}
        {leave ? (
          <LeavePanel
            leave={leave}
            profile={profile}
            today={istToday(now)}
            booking={campus?.leave_booking ?? campus?.leave_enabled ?? false}
          />
        ) : null}
      </section>
      {board}
    </div>
  );
}
