"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { startShare, stopShare } from "@/features/share/actions";
import {
  createSendHere,
  shareToStopOnSignOut,
  startTracking,
  syncChoice,
} from "@/features/share/send-here";
import type { ShareSession } from "@/lib/types";

export interface Fix {
  lat: number;
  lng: number;
  accuracy_m: number;
  recorded_at: string;
}

interface ShareContextValue {
  /** The running tab share, or null. */
  session: ShareSession | null;
  starting: boolean;
  fix: Fix | null;
  /** When the server last accepted a fix (ms since epoch). */
  sentAt: number | null;
  /**
   * The last upload of a fix did not reach the server (offline, rate limited, a server error).
   * Cleared by the next one that does. See sender-status.ts for what the screen makes of it.
   */
  sendFailed: boolean;
  /** Why location is not coming through right now, in words a student can act on. */
  problem: string | null;
  /** Why the last share ended, for a one-line notice. */
  endedReason: string | null;
  /** The browser agreed to keep the screen on while sharing (Screen Wake Lock). */
  screenAwake: boolean;
  /** This tab sends the running share's location (chosen here; see send-here.ts). */
  sendingHere: boolean;
  /** Start sending the running share's location from this tab. Only ever from a tap. */
  sendFromHere(): void;
  /**
   * This tab sends for `sessionId` once the layout shows it: for a share this tab's own action
   * just created (a check-out with safe return), before the provider has received it.
   */
  sendFor(sessionId: string): void;
  /** Stop sending from this tab, and stop the tab share it sends. Never throws. */
  beforeSignOut(): Promise<void>;
  /** `viewerIds`: share contacts ticked to see it from the start (account ids). */
  start(minutes: number, viewerIds: string[]): Promise<string | null>;
  stop(): Promise<string | null>;
  /** Replace the session after an approve/remove (the action returns the fresh view). */
  update(session: ShareSession): void;
  /** Ask for location again from a tap (needed after the student blocks, then allows it). */
  retry(): void;
}

const ShareContext = createContext<ShareContextValue | null>(null);

export function useShare(): ShareContextValue {
  const value = useContext(ShareContext);
  if (!value) throw new Error("useShare must be used inside <ShareProvider>");
  return value;
}

const MIN_GAP_MS = 4_000; // backend allows 120/min; one fix every few seconds is plenty
const HEARTBEAT_MS = 20_000; // a fresh fix even when standing still, so the share reads "live"
const POLL_MS = 5_000; // join requests show up within a few seconds
// After "Leave site?": a page still running this long after beforeunload stayed. Longer than a
// closing page lives (the browser tears it down within about half a second), far shorter than
// the backend's grace (30 s).
const STAY_CHECK_MS = 1_000;
const STAY_RETRY_MS = 5_000;
const STAY_TRIES = 6; // the first try and five retries: about the backend's 30 s grace
const WATCH: PositionOptions = { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 };
const HEARTBEAT: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 15_000,
  timeout: 15_000,
};
const FIRST: PositionOptions = { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 };

/** This tab's choice to send location, kept in sessionStorage (read lazily, client only). */
const sendHere = createSendHere(() => window.sessionStorage);
const notChosenOnServer = (): string | null => null;

function explain(error: GeolocationPositionError): string {
  switch (error.code) {
    case error.PERMISSION_DENIED:
      return "Location is blocked for this site. Allow it in your browser's site settings, then try again.";
    case error.POSITION_UNAVAILABLE:
      return "Your device can't find its location right now. Turn on location or GPS and try again.";
    default:
      return "Finding your location is taking a while. Try again, ideally near a window or outside.";
  }
}

function toFix(position: GeolocationPosition): Fix {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy_m: Math.min(Math.round(position.coords.accuracy), 100_000),
    recorded_at: new Date(position.timestamp).toISOString(),
  };
}

function firstPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("This browser can't share location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, FIRST);
  });
}

/**
 * Runs a live tab share for as long as the student stays in the app, whichever page they're on.
 * Lives in the root layout, which stays mounted across in-app navigation.
 *
 * Sending: only from a tab that chose to. The tab that taps Start (or checks out with safe
 * return) sends; any other tab that
 * loads a running share (the outing's safe return, or a share from another tab) only shows it
 * until the student taps "Share location from this browser" there. Until then nothing here
 * calls the Geolocation API.
 *
 * Ending: the Stop button; closing the tab (a "leaving" beacon on `beforeunload`, ended a short
 * grace later unless the tab stays, and a stop beacon on `pagehide`); or, if none arrives, the
 * backend ends the share once this tab stops checking in. Nothing here can extend a share.
 */
export function ShareProvider({
  initial,
  children,
}: {
  initial: ShareSession | null;
  children: ReactNode;
}): ReactNode {
  const [session, setSession] = useState<ShareSession | null>(initial);
  const [starting, setStarting] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // bump to restart location tracking
  const [screenAwake, setScreenAwake] = useState(false);
  const lastSent = useRef(0);
  const sending = useRef(false);

  const sessionId = session?.id ?? null;
  const sendingFor = useSyncExternalStore(sendHere.subscribe, sendHere.get, notChosenOnServer);
  const sendingHere = sessionId !== null && sendingFor === sessionId;
  // The share this tab is running now, for replies that arrive after it changed.
  const current = useRef(sessionId);
  useEffect(() => {
    current.current = sessionId;
  }, [sessionId]);

  // The layout passes the server's view of the share again after sign-out, sign-in or a server
  // action's redirect; useState alone would keep the old one (tracking a signed-out share).
  const [seenInitial, setSeenInitial] = useState(initial?.id ?? null);
  if ((initial?.id ?? null) !== seenInitial) {
    setSeenInitial(initial?.id ?? null);
    setSession(initial);
    if (!initial) {
      setFix(null);
      setSentAt(null);
      setSendFailed(false);
      setProblem(null);
    }
  }

  // No share shown any more (signed out, account deleted): forget this tab's choice, so a later
  // sign-in here never resumes sending without a new tap.
  useEffect(() => syncChoice(sendHere, seenInitial), [seenInitial]);

  const end = useCallback((reason: string) => {
    sendHere.set(null);
    setSession(null);
    setFix(null);
    setSentAt(null);
    setSendFailed(false);
    setProblem(null);
    setEndedReason(reason);
  }, []);

  /** Ends the share `id` here, unless this tab has moved on to another one since. */
  const endIfCurrent = useCallback(
    (id: string, reason: string) => {
      if (current.current === id) end(reason);
    },
    [end],
  );

  const refresh = useCallback(
    async (id: string) => {
      const response = await fetch(`/api/share/${id}`, { cache: "no-store" }).catch(() => null);
      if (!response) return; // offline for a moment; the next poll tries again
      if (response.status === 404) return endIfCurrent(id, "ended");
      if (response.status === 401) return endIfCurrent(id, "ended"); // signed out
      if (!response.ok) return;
      const fresh = (await response.json()) as ShareSession;
      if (fresh.status !== "active") endIfCurrent(id, fresh.ended_reason ?? "ended");
      else setSession((now) => (now?.id === fresh.id ? fresh : now));
    },
    [endIfCurrent],
  );

  const send = useCallback(
    async (id: string, next: Fix, force = false) => {
      if (sending.current || (!force && Date.now() - lastSent.current < MIN_GAP_MS)) return;
      sending.current = true;
      try {
        const response = await fetch(`/api/share/${id}/location`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        if (response.ok) {
          lastSent.current = Date.now();
          setSentAt(lastSent.current);
          setSendFailed(false);
        } else if ([401, 404, 409].includes(response.status)) {
          await refresh(id); // ended elsewhere (time ran out, another tab), or signed out
        } else {
          setSendFailed(true); // rate limited or a server error: retried like a network blip
        }
      } catch {
        // Network blip: the next fix or heartbeat tries again. The screen says it didn't land.
        setSendFailed(true);
      } finally {
        sending.current = false;
      }
    },
    [refresh],
  );

  // Track and report location while a share runs and this tab chose to send it.
  useEffect(() => {
    if (!sessionId) return;
    const onFix = (position: GeolocationPosition): void => {
      const next = toFix(position);
      setFix(next);
      setProblem(null);
      void send(sessionId, next);
    };
    const onError = (error: GeolocationPositionError): void => setProblem(explain(error));
    return startTracking({
      sessionId,
      sendingHere,
      geolocation: "geolocation" in navigator ? navigator.geolocation : null,
      timers: window,
      onFix,
      onError,
      watch: WATCH,
      heartbeat: HEARTBEAT,
      heartbeatMs: HEARTBEAT_MS,
    });
  }, [sessionId, sendingHere, send, attempt]);

  // Pick up join requests, and notice a share that ended elsewhere.
  useEffect(() => {
    if (!sessionId) return;
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(sessionId);
    }, POLL_MS);
    return () => window.clearInterval(poll);
  }, [sessionId, refresh]);

  // Keep the screen on while sharing: a locked phone pauses the page, and with it the share.
  // Browsers drop the lock whenever the tab is hidden, so take it again on return.
  useEffect(() => {
    if (!sessionId || !sendingHere || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async (): Promise<void> => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (cancelled) {
          void next.release();
          return;
        }
        lock = next;
        setScreenAwake(true);
        next.addEventListener("release", () => setScreenAwake(false));
      } catch {
        setScreenAwake(false); // battery saver, or the browser said no
      }
    };
    void acquire();
    const onVisibility = (): void => void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      void lock?.release();
    };
  }, [sessionId, sendingHere]);

  // Closing the tab that sends a share ends it. sendBeacon is delivered even as the page unloads.
  // A safe-return share is the outing's, not this tab's: closing the tab only pauses it (the
  // contact sees "paused"), and it ends when the student is back or taps Stop. Closing a tab
  // that only shows a share (it never sent from here) leaves it running.
  const tabOwned = session?.source !== "outing";
  useEffect(() => {
    if (!sessionId || !tabOwned || !sendingHere) return;
    // A slow device can be torn down before the pagehide stop below runs, so the tab first says
    // it is leaving from beforeunload, which the browser waits for. The backend ends the share a
    // short grace later unless this tab says it stayed (the student cancelled "Leave site?").
    const leaving = `/api/share/${sessionId}/leaving`;
    let stayTimer: number | undefined;
    let disposed = false; // a reply landing after cleanup must not start another retry
    let tries = 0;
    const stay = (): void => {
      tries += 1;
      const retry = (): void => {
        // Past the backend's grace the share has ended either way; stop asking.
        if (disposed || tries >= STAY_TRIES) return;
        stayTimer = window.setTimeout(stay, STAY_RETRY_MS);
      };
      void fetch(leaving, { method: "DELETE" })
        .then((response) => {
          if (response.status >= 500) retry(); // 4xx: the share ended or we're signed out
        })
        .catch(retry);
    };
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      navigator.sendBeacon(leaving);
      // Runs only if this page is still here a moment later: the student stayed.
      window.clearTimeout(stayTimer);
      tries = 0;
      stayTimer = window.setTimeout(stay, STAY_CHECK_MS);
    };
    const onHide = (event: PageTransitionEvent): void => {
      if (event.persisted) return; // kept in the back/forward cache; the tab is still open
      navigator.sendBeacon(`/api/share/${sessionId}/stop`);
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", onHide);
    return () => {
      disposed = true;
      window.clearTimeout(stayTimer);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", onHide);
    };
  }, [sessionId, tabOwned, sendingHere]);

  // A double tap (or a second tap while the browser asks for location) must not start two shares.
  const startingNow = useRef(false);
  const start = useCallback(
    async (minutes: number, viewerIds: string[]): Promise<string | null> => {
      if (startingNow.current) return null;
      startingNow.current = true;
      setStarting(true);
      setEndedReason(null);
      try {
        // Ask for location first: nothing is created if the student can't (or won't) share it.
        let position: GeolocationPosition;
        try {
          position = await firstPosition();
        } catch (error) {
          const message =
            error instanceof GeolocationPositionError ? explain(error) : String(error);
          setProblem(message);
          return message;
        }
        const result = await startShare(minutes, viewerIds);
        if (!result.ok) return result.error;
        const first = toFix(position);
        setProblem(null);
        setFix(first);
        sendHere.set(result.data.id); // started from this tab's tap: this tab sends
        setSession(result.data);
        lastSent.current = 0;
        await send(result.data.id, first, true);
        return null;
      } finally {
        startingNow.current = false;
        setStarting(false);
      }
    },
    [send],
  );

  const stoppingNow = useRef(false);
  const stop = useCallback(async (): Promise<string | null> => {
    if (!sessionId || stoppingNow.current) return null;
    stoppingNow.current = true;
    try {
      const result = await stopShare(sessionId);
      if (!result.ok) return result.error;
      end(result.data.ended_reason ?? "stopped_by_sharer");
      return null;
    } finally {
      stoppingNow.current = false;
    }
  }, [sessionId, end]);

  const update = useCallback(
    (fresh: ShareSession) => {
      if (fresh.status !== "active") end(fresh.ended_reason ?? "ended");
      else setSession(fresh);
    },
    [end],
  );

  const retry = useCallback(() => {
    setProblem(null);
    setAttempt((n) => n + 1);
  }, []);

  const sendFromHere = useCallback(() => {
    if (!sessionId) return;
    setProblem(null);
    // A fresh start for this tab: "finding you" until its first fix lands, never "paused"
    // because of an upload from an earlier spell of sending.
    setSentAt(null);
    setSendFailed(false);
    sendHere.set(sessionId);
  }, [sessionId]);

  const sendFor = useCallback((id: string) => {
    setProblem(null);
    setSentAt(null);
    setSendFailed(false);
    sendHere.set(id);
  }, []);

  const beforeSignOut = useCallback(async (): Promise<void> => {
    const id = shareToStopOnSignOut(session, sendingHere);
    sendHere.set(null); // stop reading location now, whatever happens next
    if (!id) return;
    // Best effort: the server's sign-out stops a running tab share too, so a slow or failed
    // stop here must never keep the student signed in.
    await Promise.race([
      stopShare(id).catch(() => null),
      new Promise((resolve) => window.setTimeout(resolve, 4_000)),
    ]);
  }, [session, sendingHere]);

  const value = useMemo<ShareContextValue>(
    () => ({
      session,
      starting,
      fix,
      sentAt,
      sendFailed,
      problem,
      endedReason,
      screenAwake,
      sendingHere,
      sendFromHere,
      sendFor,
      beforeSignOut,
      start,
      stop,
      update,
      retry,
    }),
    [
      sendFor,
      beforeSignOut,
      session,
      starting,
      fix,
      sentAt,
      sendFailed,
      problem,
      endedReason,
      screenAwake,
      sendingHere,
      sendFromHere,
      start,
      stop,
      update,
      retry,
    ],
  );
  return <ShareContext.Provider value={value}>{children}</ShareContext.Provider>;
}
