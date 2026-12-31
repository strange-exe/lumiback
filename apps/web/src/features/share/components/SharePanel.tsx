"use client";

import { DeviceMobile } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { Lantern } from "@/components/illustrations/Lantern";
import { Card } from "@/components/ui/Card";
import { LiveMap } from "@/components/map/LiveMap";
import { NOT_CONTACTS, picked, toggle, type Pickable } from "@/features/contacts/model";
import { formatTime } from "@/features/outings/time";
import { InviteCode } from "@/features/share/components/InviteCode";
import { ViewerList } from "@/features/share/components/ViewerList";
import { WhoLooked } from "@/features/share/components/WhoLooked";
import { isSending, senderState } from "@/features/share/sender-status";
import { useShare } from "@/features/share/ShareProvider";
import { ago } from "@/lib/ago";
import { useNow } from "@/lib/use-now";
import { useOnline } from "@/lib/use-online";

const DURATIONS = [
  { minutes: 60, label: "1 h" },
  { minutes: 120, label: "2 h" },
  { minutes: 240, label: "4 h" },
] as const;

const ENDED: Record<string, string> = {
  stopped_by_sharer: "You stopped sharing.",
  tab_closed: "Sharing stopped when the tab closed.",
  expired: "Your share time ran out.",
  returned: "You're back, so sharing with your emergency contact stopped.",
};

const FOCUS_RING =
  "has-[:focus-visible]:outline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus";

const LINK = "font-bold text-accent underline-offset-4 hover:underline";

/** "Share with": accepted share contacts to tick (nobody by default), or why there are none. */
function PickContacts({
  contacts,
  ticked,
  onToggle,
}: {
  contacts: Pickable[] | null;
  ticked: string[];
  onToggle: (id: string) => void;
}): ReactNode {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-small font-bold text-ink">Share with (optional)</legend>
      {contacts === null ? (
        <p className="text-small text-muted">
          Couldn&apos;t load your share contacts. You can still share with a code.
        </p>
      ) : contacts.length === 0 ? (
        <p className="text-small text-muted">
          No share contacts yet.{" "}
          <Link href="/share/contacts" className={LINK}>
            Add one
          </Link>
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            {contacts.map((person) => (
              <label
                key={person.id}
                className={`flex min-h-12 cursor-pointer items-center gap-4 rounded-control border border-line bg-surface px-4 text-ink has-[:checked]:border-accent ${FOCUS_RING}`}
              >
                <input
                  type="checkbox"
                  checked={ticked.includes(person.id)}
                  onChange={() => onToggle(person.id)}
                  className="size-5 shrink-0 accent-accent"
                />
                <span className="min-w-0 break-words font-bold">{person.name}</span>
              </label>
            ))}
          </div>
          <p className="text-small text-muted">
            They can see you as soon as you start. Anyone else needs a code and your approval.
          </p>
          <Link
            href="/share/contacts"
            className={`flex min-h-12 items-center self-start text-small ${LINK}`}
          >
            Manage share contacts
          </Link>
        </>
      )}
    </fieldset>
  );
}

function StartShare({ contacts }: { contacts: Pickable[] | null }): ReactNode {
  const { start, starting, problem, endedReason } = useShare();
  const router = useRouter();
  const [minutes, setMinutes] = useState<number>(60);
  const [ticked, setTicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  return (
    <section aria-labelledby="share-heading" className="flex flex-col gap-6">
      {endedReason && (
        <p role="status" className="rounded-control bg-good-soft p-4 text-ink">
          <strong>{ENDED[endedReason] ?? "Sharing ended."}</strong> Your location was deleted and
          nobody can see it now.
        </p>
      )}
      <div>
        <h1 id="share-heading" className="font-display text-title text-ink">
          Share your way back
        </h1>
        <p className="mt-2 text-body text-muted">
          Let someone follow your location live while this tab is open.
        </p>
      </div>
      <Lantern lit={false} className="mx-auto w-24" />
      <ul className="flex flex-col gap-2 text-body text-ink">
        <li>
          <strong>Only people you choose.</strong> Contacts you tick below, or someone you give a
          one-time code to and then approve.
        </li>
        <li>
          <strong>Only while you&apos;re here.</strong> Closing this tab or tapping Stop ends it.
        </li>
        <li>
          <strong>Nothing kept.</strong> Just your latest position, deleted when sharing ends.
        </li>
      </ul>
      {/* An L1 card: its controls and its error may not sit on the ambient light (2.4). */}
      <form
        className="glass-pane flex flex-col gap-4 rounded-sheet p-4 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          void start(minutes, picked(ticked, contacts ?? [])).then((message) => {
            setError(message);
            // A picked person stopped being a contact since the list loaded: nothing was
            // created. Untick everyone and load the list again.
            if (message === NOT_CONTACTS) {
              setTicked([]);
              router.refresh();
            }
          });
        }}
      >
        <PickContacts
          contacts={contacts}
          ticked={ticked}
          onToggle={(id) => {
            const next = toggle(ticked, id);
            setTicked(next.ids);
            setError(next.error);
          }}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-small font-bold text-ink">Share for at most</legend>
          <div className="grid grid-cols-3 gap-2">
            {DURATIONS.map((option) => (
              <label
                key={option.minutes}
                className="flex min-h-14 cursor-pointer items-center justify-center rounded-control border border-line bg-surface px-2 text-center text-small font-bold text-ink transition has-[:checked]:border-accent has-[:checked]:bg-accent has-[:checked]:text-on-accent has-[:focus-visible]:outline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus"
              >
                <input
                  type="radio"
                  name="minutes"
                  value={option.minutes}
                  checked={minutes === option.minutes}
                  onChange={() => setMinutes(option.minutes)}
                  className="sr-only"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
        <p role="alert" className="text-small font-bold text-danger empty:hidden">
          {error ?? problem ?? ""}
        </p>
        <button
          type="submit"
          aria-disabled={starting}
          className="min-h-12 rounded-control bg-accent px-6 text-body font-bold text-on-accent shadow-[0_2px_0_rgba(0,0,0,0.12)] hover:brightness-110 aria-disabled:cursor-progress aria-disabled:opacity-75"
        >
          {starting ? "Finding your location…" : "Start sharing"}
        </button>
        <p className="text-small text-muted">Your browser will ask to use your location.</p>
      </form>
    </section>
  );
}

function LiveShare(): ReactNode {
  const {
    session,
    fix,
    sentAt,
    sendFailed,
    problem,
    screenAwake,
    sendingHere,
    sendFromHere,
    stop,
    retry,
  } = useShare();
  const now = useNow(5_000);
  const online = useOnline();
  const [stopping, startStop] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (!session) return null;
  const safeReturn = session.source === "outing";

  // The line is two spans. `state` is the live region: its text changes only when the state
  // does, so a screen reader speaks it once. `detail` carries the clock, which ticks every few
  // seconds and is never announced.
  const sender = senderState({ sendingHere, problem, sentAt, sendFailed, now });
  const sending = isSending(sender);
  const state = {
    elsewhere: "Not sending from this browser",
    "no-location": "Paused: we can't get your location",
    // navigator.onLine only picks the wording: it can be true on a network with no internet.
    stalled: online ? "Paused: your location isn't getting through" : "Paused: you're offline",
    finding: "Live · finding you…",
    live: "Live",
  }[sender];
  const detail =
    sentAt === null || !now
      ? ""
      : sender === "live"
        ? ` · updated ${ago(sentAt, now)}`
        : sender === "stalled"
          ? ` · last sent ${ago(sentAt, now)}`
          : "";

  return (
    <section aria-labelledby="live-heading" className="flex flex-col gap-6">
      <div>
        <p className="flex items-center gap-2 text-small font-bold text-accent">
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${sending ? "bg-accent" : "bg-muted"}`}
          />
          <span>
            <span aria-live="polite">{state}</span>
            <span>{detail}</span>
          </span>
        </p>
        <h1 id="live-heading" className="mt-1 font-display text-title text-ink">
          You&apos;re sharing your location
        </h1>
        <p className="mt-1 text-body text-muted">
          {safeReturn
            ? "With your emergency contact, until you're back. It ends when you check back in."
            : `Until ${formatTime(session.ends_at)} at the latest, or until you close the tab that started it.`}
        </p>
      </div>

      {sendingHere ? (
        <p className="flex gap-4 rounded-control bg-accent-soft p-4 text-small text-ink">
          <DeviceMobile size={20} weight="duotone" aria-hidden="true" className="shrink-0" />
          <span>
            {screenAwake
              ? "Your screen will stay on while you share. "
              : "Keep this tab open with your screen on. "}
            {safeReturn
              ? "Locking your phone or closing this tab pauses sharing until you open Lumiback again. The app can keep sharing with the screen off."
              : "Locking your phone or switching apps pauses sharing, and it ends after 5 minutes away."}
          </span>
        </p>
      ) : (
        <div className="flex flex-col gap-4 rounded-control bg-accent-soft p-4">
          <p className="text-small text-ink">
            This browser isn&apos;t sending your location. Your viewers see it only while a device
            sends it, like the Lumiback app or the tab you started sharing from.
          </p>
          <button
            type="button"
            onClick={sendFromHere}
            className="min-h-12 self-start rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-110"
          >
            Share location from this browser
          </button>
          <p className="text-small text-muted">Your browser will ask to use your location.</p>
        </div>
      )}

      {problem && sendingHere && (
        <div role="alert" className="flex flex-col gap-4 rounded-control bg-danger-soft p-4">
          <p className="text-body text-ink">{problem}</p>
          <button
            type="button"
            onClick={retry}
            className="min-h-12 self-start rounded-control bg-surface px-4 font-bold text-accent ring-1 ring-line"
          >
            Try again
          </button>
        </div>
      )}

      {/* No role="alert": the status line's live region already says "Paused", and a flaky
          connection would make an alert fire again and again. No "Try again" either: that
          restarts location finding, which is not what failed. */}
      {sender === "stalled" && (
        <div className="rounded-control bg-danger-soft p-4">
          <p className="text-body text-ink">
            Your location isn&apos;t reaching Lumiback, so the people following you see this share
            as paused. Check your connection. We keep trying while this tab is open.
          </p>
        </div>
      )}

      <LiveMap
        point={fix}
        paused={!sending}
        label={
          fix
            ? `Map of the location you're sharing, accurate to about ${Math.round(fix.accuracy_m)} metres.`
            : "Map. Waiting for your first location."
        }
      />

      <ViewerList viewers={session.viewers} sessionId={session.id} />
      <WhoLooked sessionId={session.id} />
      <InviteCode sessionId={session.id} />

      {/* On an L1 card: its error is danger text (2.4). */}
      <Card className="flex flex-col gap-2">
        <button
          type="button"
          aria-disabled={stopping}
          onClick={() =>
            startStop(async () => {
              setError(await stop());
            })
          }
          className="min-h-12 rounded-control bg-danger px-6 text-body font-bold text-surface hover:brightness-110 aria-disabled:opacity-75"
        >
          {stopping ? "Stopping…" : "Stop sharing"}
        </button>
        <p className="text-center text-small text-muted">
          Everyone loses access at once and your location is deleted.
        </p>
        <p role="alert" className="text-small font-bold text-danger empty:hidden">
          {error ?? ""}
        </p>
      </Card>
    </section>
  );
}

/** `contacts`: accepted share contacts to pick when starting; null when they couldn't load. */
export function SharePanel({ contacts }: { contacts: Pickable[] | null }): ReactNode {
  const { session } = useShare();
  return session ? <LiveShare /> : <StartShare contacts={contacts} />;
}
