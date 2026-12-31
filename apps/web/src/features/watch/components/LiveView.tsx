"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Lantern } from "@/components/illustrations/Lantern";
import { LiveMap } from "@/components/map/LiveMap";
import { dueLine } from "@/features/outings/running-late";
import { formatTime } from "@/features/outings/time";
import { STALE_MS } from "@/features/share/sender-status";
import type { ClaimResult } from "@/features/watch/access";
import { claimWatchKey } from "@/features/watch/actions";
import { TERMINAL, type WatchEvent } from "@/features/watch/events";
import { ago } from "@/lib/ago";
import { formatDistance, mockState, type Positions } from "@/lib/mock";
import type { Watching } from "@/lib/types";
import { useNow } from "@/lib/use-now";

type Phase = "connecting" | "pending" | "live" | "ended" | "gone" | "offline";

const MAX_SILENT_RETRIES = 5;

function endedText(reason: string, name: string): string {
  switch (reason) {
    case "revoked":
      return `${name} removed you from their share.`;
    case "stopped_by_sharer":
    case "tab_closed":
      return `${name} stopped sharing.`;
    case "returned":
      return `${name === "They" ? "They're" : `${name} is`} back.`;
    default:
      return "This share has ended.";
  }
}

export function LiveView({ sessionId }: { sessionId: string }): ReactNode {
  const [phase, setPhase] = useState<Phase>("connecting");
  const [positions, setPositions] = useState<Positions>({ location: null });
  const [share, setShare] = useState<Watching | null>(null);
  const [reason, setReason] = useState("ended");
  const [connection, setConnection] = useState(0); // bump to reconnect after going offline
  const linkKey = useRef<string | null>(null); // a safe-return key not yet checked by the server
  const now = useNow(5_000);

  const handle = useCallback((event: WatchEvent) => {
    switch (event.type) {
      case "pending":
        setPhase("pending");
        break;
      case "live":
        setPhase("live");
        setPositions({ location: event.location, mocked_location: event.mocked_location });
        if (event.share) setShare(event.share);
        break;
      case "ended":
        setPhase("ended");
        setPositions({ location: null }); // never leave a last position on screen after access ends
        setReason(event.reason);
        break;
      case "gone":
        setPhase("gone");
        setPositions({ location: null });
        break;
    }
  }, []);

  useEffect(() => {
    let source: EventSource | null = null;
    let cancelled = false;
    const connect = (): void => {
      if (cancelled) return;
      const stream = new EventSource(`/api/watch/${sessionId}/stream`);
      source = stream;
      let silentRetries = 0;
      stream.onmessage = (message) => {
        silentRetries = 0;
        const event = JSON.parse(message.data as string) as WatchEvent;
        handle(event);
        if (TERMINAL.has(event.type)) stream.close(); // otherwise EventSource reconnects forever
      };
      stream.onerror = () => {
        silentRetries += 1;
        if (stream.readyState === EventSource.CLOSED || silentRetries > MAX_SILENT_RETRIES) {
          stream.close();
          setPhase((current) => (current === "ended" || current === "gone" ? current : "offline"));
        }
      };
    };
    // A safe-return link carries its key after "#": take it out of the address bar (and
    // history) before anything else happens, and keep it here until the server has checked it,
    // so "Try again" after a failed check still has it.
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("key");
    if (fromLink) {
      window.history.replaceState(null, "", window.location.pathname);
      linkKey.current = fromLink;
    }
    const key = linkKey.current;
    if (key) {
      // The server sets the guest cookie only if the key is real and the signed-in user (if
      // any) can't already see this share; otherwise it sets nothing.
      void claimWatchKey(sessionId, key)
        .catch((): ClaimResult => "unavailable")
        .then((result) => {
          if (cancelled) return;
          if (result === "unavailable") return setPhase("offline");
          linkKey.current = null;
          if (result === "ended") {
            setReason("ended");
            setPhase("ended");
          } else if (result === "invalid") {
            setPhase("gone");
          } else {
            connect(); // "granted" (now a guest) or "own" (already a viewer or the sharer)
          }
        });
    } else {
      connect();
    }
    return () => {
      cancelled = true;
      source?.close();
    };
  }, [sessionId, handle, connection]);

  const { location } = positions;
  const mock = mockState(positions);
  const fake = mock.kind === "now" ? mock.fake : null;
  const name = share?.sharer.name ?? "They";
  const first = share ? (share.sharer.name.split(" ")[0] ?? share.sharer.name) : null;
  const recordedAt = location ? Date.parse(location.recorded_at) : null;
  const paused = recordedAt !== null && now > 0 && now - recordedAt > STALE_MS;
  // Their due-back time while they're out (and the earlier one if they're running late); never
  // the reason, which only the hostel office sees.
  const due = share ? dueLine(share.due_back_at, share.original_due_at) : null;

  if (phase === "connecting") {
    return <p className="text-muted">Connecting…</p>;
  }

  if (phase === "pending") {
    return (
      <section aria-labelledby="watch-heading" className="flex flex-col items-start gap-6">
        <Lantern lit={false} className="w-20" />
        <h1 id="watch-heading" className="font-display text-title text-ink">
          Waiting for approval
        </h1>
        <p className="text-muted">
          We&apos;ve asked them. Keep this page open: it updates by itself the moment they say yes.
        </p>
      </section>
    );
  }

  if (phase === "ended" || phase === "gone") {
    return (
      <section aria-labelledby="watch-heading" className="flex flex-col items-start gap-6">
        <Lantern lit={false} className="w-20" />
        <h1 id="watch-heading" className="font-display text-title text-ink">
          {phase === "ended" ? endedText(reason, name) : "This share isn't available"}
        </h1>
        <p className="text-muted">
          {phase === "ended"
            ? "Their location is no longer visible to you."
            : "It may have ended, or this browser hasn't joined it. Ask them for a new code."}
        </p>
        <Link
          href="/join"
          className="inline-flex min-h-12 items-center font-bold text-accent underline-offset-4 hover:underline"
        >
          Enter a new code
        </Link>
      </section>
    );
  }

  if (phase === "offline") {
    return (
      <section aria-labelledby="watch-heading" className="flex flex-col items-start gap-4">
        <h1 id="watch-heading" className="font-display text-title text-ink">
          Can&apos;t reach Lumiback
        </h1>
        <p className="text-muted">Check your connection, then try again.</p>
        <button
          type="button"
          onClick={() => {
            setPhase("connecting");
            setConnection((n) => n + 1);
          }}
          className="min-h-12 rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-110"
        >
          Try again
        </button>
      </section>
    );
  }

  // The line is two spans. `state` is the live region: its text changes only when the state
  // does, so a screen reader speaks it once. `detail` carries the clock, which ticks every few
  // seconds and is never announced.
  const state = fake
    ? "Location faked by a mock-location app"
    : !location
      ? "Waiting for their first location…"
      : paused
        ? "Paused. Their phone may be locked or offline."
        : "Live";
  const detail =
    fake || !location
      ? ""
      : paused
        ? ` Last update ${ago(recordedAt ?? 0, now)}.`
        : ` · updated ${now ? ago(recordedAt ?? 0, now) : "just now"}`;

  return (
    <section aria-labelledby="watch-heading" className="flex flex-col gap-6">
      <div>
        <p
          className={`flex items-center gap-2 text-small font-bold ${fake ? "text-danger" : "text-accent"}`}
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${fake ? "bg-danger" : location && !paused ? "bg-accent" : "bg-muted"}`}
          />
          <span>
            <span aria-live="polite">{state}</span>
            <span>{detail}</span>
          </span>
        </p>
        <h1 id="watch-heading" className="mt-1 font-display text-title text-ink">
          {share ? `${share.sharer.name}'s way back` : "Live location"}
        </h1>
        {share && (
          <p className="mt-1 text-muted">
            {share.source === "outing"
              ? "Shared with you as their emergency contact until they're back."
              : `Shared with you until ${formatTime(share.ends_at)}.`}
          </p>
        )}
        {due && <p className="mt-1 font-bold tabular-nums text-ink">{due}.</p>}
      </div>
      <LiveMap
        point={location}
        fake={fake}
        paused={paused || fake !== null}
        label={[
          location
            ? `Map of ${name === "They" ? "their" : `${name}'s`} ${fake ? "last real " : ""}location, accurate to about ${Math.round(location.accuracy_m)} metres.`
            : "Map. No real location yet.",
          fake ? "A faked location is shown in red." : "",
        ]
          .filter(Boolean)
          .join(" ")}
      />
      {mock.kind === "now" && (
        <div role="alert" className="flex flex-col gap-1 rounded-control bg-danger-soft p-4">
          <p className="font-bold text-danger">Location is being faked</p>
          <p className="text-small text-ink">
            {mock.real
              ? `${first ? `${first}'s` : "Their"} phone is using an app that fakes its location. Red is the faked position; the other dot is the last real one, from ${now ? ago(Date.parse(mock.real.recorded_at), now) : "earlier"}${mock.apartM === null ? "" : `, ${formatDistance(mock.apartM)} away`}.`
              : `${first ? `${first}'s` : "Their"} phone has used an app that fakes its location since this share began, so there's no real position to show. Red is the faked one.`}
          </p>
        </div>
      )}
      {mock.kind === "earlier" && (
        <p className="text-small text-muted">
          <strong className="text-danger">Heads up:</strong> {first ? `${first}'s` : "Their"} phone
          used a mock-location app at {formatTime(mock.at)}. Positions since then aren&apos;t
          flagged as fake.
        </p>
      )}
      {location && (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
        >
          Open in Google Maps
        </a>
      )}
      <p className="text-small text-muted">
        They can see that you&apos;re following, and can stop it at any time.
      </p>
    </section>
  );
}
