"use client";

import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

import { LedFigure } from "@/components/led/LedFigure";
import { formatTime } from "@/features/outings/time";
import { SITE, studentFallback } from "@/features/kiosk/fallback";
import {
  normalizePairingCode,
  PAIRING_CODE_LENGTH,
  PAIRING_PROBLEMS,
  pairingAnswer,
  type PairingAnswer,
} from "@/features/kiosk/pairing";
import { QrCode } from "@/features/kiosk/QrCode";
import { quietUntil } from "@/features/kiosk/quiet";
import type { KioskCode } from "@/lib/types";
import { useNow } from "@/lib/use-now";

const STORAGE_KEY = "lumiback.kiosk-token";
/** A code is still accepted for two windows after it stops being current (see gate_codes.py). */
const STILL_VALID_FOR_MS = 40_000;
const PAIRING = `Pairing${String.fromCodePoint(0x2026)}`;

type View =
  | { kind: "starting" }
  | { kind: "no-token" }
  | { kind: "replaced" }
  | { kind: "off"; message: string }
  | { kind: "quiet"; opensAt: string }
  | { kind: "code"; code: KioskCode; offline: boolean; countdownMs: number; nextAt: number }
  | { kind: "offline" };

function readToken(): string | null {
  // The admin's link carries the token in the fragment (never sent to a server). Keep it on this
  // tablet and take it out of the address bar.
  const hash = new URLSearchParams(window.location.hash.slice(1)).get("k");
  try {
    if (hash) {
      localStorage.setItem(STORAGE_KEY, hash);
      history.replaceState(null, "", window.location.pathname);
      return hash;
    }
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return hash; // storage blocked: works until the page is reloaded
  }
}

function keepToken(token: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, token);
  } catch {
    // storage blocked: works until the page is reloaded
  }
}

function forgetToken(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing stored
  }
}

/** Keep the tablet's screen on while the page is visible (re-acquired after it's hidden). */
function useWakeLock(): void {
  useEffect(() => {
    if (!("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    const acquire = async (): Promise<void> => {
      if (document.visibilityState !== "visible") return;
      try {
        lock = await navigator.wakeLock.request("screen");
      } catch {
        // denied (battery saver); the tablet's own settings must keep it on
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, []);
}

/**
 * The gate tablet. Calls the API directly (not through the web app) so a kiosk left running only
 * keeps the API awake. Refreshes as each code expires; rides out short network drops on the
 * last code while it is still accepted.
 */
export function KioskScreen({ apiUrl }: { apiUrl: string }): ReactNode {
  const [view, setView] = useState<View>({ kind: "starting" });
  // A token this tablet just got by pairing with a code: restarts the polling loop with it.
  const [paired, setPaired] = useState<string | null>(null);
  // 0 until mounted: a clock read during server rendering can cross a minute before the page
  // hydrates, and the mismatch makes React throw the server HTML away.
  const now = useNow(5_000);
  useWakeLock();

  useEffect(() => {
    const token = paired ?? readToken();
    // One polling loop: `timer` is set only while a poll waits to run, and `loading` while one
    // runs, so coming back to the tab can't start a second loop beside a request in flight.
    let timer: number | undefined;
    let loading = false;
    let stopped = false;
    let last: KioskCode | null = null;
    // A loop that stops (a new pairing, leaving the page, or React's development re-run of the
    // effect) cancels its request in flight: an answer nobody reads would otherwise stay open.
    const cancel = new AbortController();

    const later = (ms: number): void => {
      window.clearTimeout(timer);
      timer = undefined;
      if (stopped) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void load();
      }, ms);
    };
    // No fresh code (no network, a bad answer, or turned away): the last one stays up only
    // while the server still takes it, marked offline, and gives way to the offline view the
    // moment it expires, not at the next try (review 2026-12-10).
    let expiry: number | undefined;
    const offline = (retryMs = 5_000): void => {
      window.clearTimeout(expiry);
      const shown = last;
      const left = shown ? Date.parse(shown.refresh_at) + STILL_VALID_FOR_MS - Date.now() : 0;
      if (shown && left > 0) {
        setView({ kind: "code", code: shown, offline: true, countdownMs: 0, nextAt: 0 });
        expiry = window.setTimeout(() => {
          if (!stopped && last === shown) setView({ kind: "offline" });
        }, left);
      } else {
        setView({ kind: "offline" });
      }
      later(retryMs);
    };

    async function load(): Promise<void> {
      if (loading || stopped) return;
      loading = true;
      try {
        await poll();
      } finally {
        loading = false;
      }
    }

    async function poll(): Promise<void> {
      if (!token) {
        setView({ kind: "no-token" });
        return;
      }
      let response: Response;
      try {
        response = await fetch(`${apiUrl}/kiosk/qr`, {
          headers: { "X-Kiosk-Token": token },
          cache: "no-store",
          signal: cancel.signal,
        });
      } catch {
        if (stopped) return; // cancelled with the loop, not offline
        offline();
        return;
      }
      if (stopped) return;
      window.clearTimeout(expiry); // an answer came: whatever it shows replaces the old code
      if (response.status === 401) {
        forgetToken();
        setView({ kind: "replaced" });
        return;
      }
      if (response.status === 423) {
        const body: unknown = await response.json().catch(() => null);
        if (stopped) return;
        // Quiet hours: sleep until the kiosks open instead of asking every 30 seconds.
        const quiet = quietUntil(body, Date.now());
        if (quiet) {
          last = null;
          setView({ kind: "quiet", opensAt: quiet.opensAt });
          later(quiet.waitMs);
          return;
        }
        const detail = (body as { detail?: unknown } | null)?.detail;
        setView({
          kind: "off",
          message: typeof detail === "string" ? detail : "This gate is switched off",
        });
        later(30_000);
        return;
      }
      if (!response.ok) {
        // A 429 waits longer, but keeps no code past its life either (audit run-20).
        offline(response.status === 429 ? 15_000 : 5_000);
        return;
      }
      let code: KioskCode;
      try {
        code = (await response.json()) as KioskCode;
      } catch {
        // Not the code (a gateway's error page answered 200): treat as offline and ask again,
        // or the loop ends here and the tablet shows a code that expires while it looks live.
        offline();
        return;
      }
      if (stopped) return;
      last = code;
      // Fetch just after the code rolls over. Clamped, so a tablet with a wrong clock still
      // refreshes at least every 20 s (each code stays valid for ~60 s). An unreadable time
      // would make the wait NaN, which setTimeout runs at once: ask again in 20 s instead.
      const untilNext = Date.parse(last.refresh_at) - Date.now() + 300;
      const wait = Number.isFinite(untilNext)
        ? Math.min(20_000, Math.max(2_000, untilNext))
        : 20_000;
      setView({
        kind: "code",
        code: last,
        offline: false,
        countdownMs: wait,
        nextAt: Date.now() + wait,
      });
      later(wait);
    }

    // With a kiosk link, load() calls the API at once, which wakes it. Without one the page
    // never calls it, so one cheap request wakes a sleeping API for the admin setting it up.
    if (!token) {
      void fetch(`${apiUrl}/health`, { cache: "no-store", signal: cancel.signal })
        .then((r) => r.body?.cancel())
        .catch(() => undefined);
    }
    void load();
    const wake = (): void => {
      // Only a loop that is waiting: none (no link, replaced) has no timer, and one mid-request
      // schedules its own next poll.
      if (document.visibilityState === "visible" && timer !== undefined && !loading) {
        window.clearTimeout(timer);
        timer = undefined;
        void load();
      }
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      cancel.abort();
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [apiUrl, paired]);

  const onPaired = (token: string): void => {
    keepToken(token);
    setView({ kind: "starting" });
    setPaired(token);
  };

  return (
    <main
      id="content"
      tabIndex={-1}
      className="kiosk-board flex min-h-dvh flex-col bg-board text-on-board"
    >
      <header className="flex items-center justify-between gap-4 px-6 pt-6 sm:px-10 sm:pt-8">
        <span className="font-display text-headline">Lumiback</span>
        <span className="font-display text-title tabular-nums" aria-label="Time now">
          {now ? formatTime(new Date(now)) : ""}
        </span>
      </header>
      <Body view={view} pairForm={<PairForm apiUrl={apiUrl} onPaired={onPaired} />} />
    </main>
  );
}

function Body({ view, pairForm }: { view: View; pairForm: ReactNode }): ReactNode {
  switch (view.kind) {
    case "code":
      return (
        <CodeView
          code={view.code}
          offline={view.offline}
          countdownMs={view.countdownMs}
          nextAt={view.nextAt}
        />
      );
    case "starting":
      return <Message title="Starting…" />;
    case "offline":
      return (
        <Message
          title="Reconnecting…"
          student={studentFallback(view.kind)}
          detail="Check the tablet's Wi-Fi or mobile data. This screen retries on its own."
        />
      );
    case "off":
      return (
        <Message
          title={view.message}
          student={studentFallback(view.kind)}
          detail="An admin can switch it back on in Admin → Gates. This screen checks every 30 seconds."
        />
      );
    case "quiet":
      return (
        <Message
          title={`Opens at ${formatTime(view.opensAt)}`}
          detail="Quiet hours: this gate isn't taking scans now. The code comes back on its own, so leave this tablet on."
        />
      );
    case "replaced":
      return (
        <Message
          title="This kiosk link was replaced"
          detail="An admin made a new link or paired another tablet for this gate. Enter a new pairing code to use this tablet again."
        >
          {pairForm}
        </Message>
      );
    case "no-token":
      return (
        <Message
          title="Set up this gate tablet"
          detail="An admin opens Admin, Gates on their own phone or computer and taps Pair a tablet for this gate. Enter the code here once; the tablet remembers it."
        >
          {pairForm}
        </Message>
      );
  }
}

/** Enter the short code an admin made on Admin, Gates; the answer is this gate's kiosk token. */
function PairForm({
  apiUrl,
  onPaired,
}: {
  apiUrl: string;
  onPaired: (token: string) => void;
}): ReactNode {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const typed = normalizePairingCode(code);
    if (!typed) {
      setError(`Enter the ${PAIRING_CODE_LENGTH}-character code from Admin, Gates.`);
      return;
    }
    setBusy(true);
    setError(null);
    let answer: PairingAnswer;
    try {
      const response = await fetch(`${apiUrl}/kiosk/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: typed }),
        cache: "no-store",
      });
      answer = pairingAnswer(response.status, await response.json().catch(() => null));
    } catch {
      answer = { kind: "error" };
    }
    setBusy(false);
    if (answer.kind === "paired") {
      setCode("");
      onPaired(answer.token);
      return;
    }
    setError(answer.kind === "refused" ? answer.message : PAIRING_PROBLEMS[answer.kind]);
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      aria-label="Pair this tablet"
      className="mt-4 flex w-full max-w-sm flex-col gap-2 text-left"
    >
      <label htmlFor="pairing-code" className="font-bold">
        Pairing code
      </label>
      <input
        id="pairing-code"
        name="code"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        placeholder="ABCD-EFGH"
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        maxLength={12}
        aria-invalid={error ? true : undefined}
        aria-describedby="pairing-error"
        className="min-h-14 rounded-control border border-board-muted bg-board px-4 text-center font-display text-title tabular-nums text-on-board placeholder:text-board-muted focus:border-focus focus:outline-none"
      />
      <p id="pairing-error" role="alert" className="min-h-6 font-bold text-led-danger">
        {error ?? ""}
      </p>
      <button
        type="submit"
        disabled={busy}
        className="inline-flex min-h-12 items-center justify-center rounded-control bg-on-board px-6 font-bold text-board hover:opacity-90 disabled:opacity-60"
      >
        {busy ? PAIRING : "Pair this tablet"}
      </button>
    </form>
  );
}

/**
 * The bar under the code and the seconds until the next one. With motion the bar drains by a
 * CSS animation; with reduced motion that animation is off, so the bar is drawn from the seconds
 * left (a step a second, `--kiosk-left` in globals.css) and the seconds show as plain text in
 * place of the LED figure (redesign.md section 3). Offline the bar is empty and has no seconds.
 */
function Countdown({
  qr,
  offline,
  countdownMs,
  nextAt,
}: {
  qr: string;
  offline: boolean;
  countdownMs: number;
  nextAt: number;
}): ReactNode {
  const now = useNow(1_000);
  // Unknown until mounted (no clock on the server): a full bar and no figure.
  const seconds = now && nextAt ? Math.max(0, Math.ceil((nextAt - now) / 1_000)) : null;
  const left =
    offline || !countdownMs
      ? 0
      : seconds === null
        ? 1
        : Math.min(1, (seconds * 1_000) / countdownMs);
  const label =
    seconds === null ? "" : `New code in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  return (
    <div className="flex w-full items-center gap-4">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-board-line">
        <div
          key={qr}
          className="kiosk-countdown h-full origin-left rounded-full bg-led"
          style={{ animationDuration: `${countdownMs}ms`, "--kiosk-left": left } as CSSProperties}
        />
      </div>
      {offline ? null : seconds === null ? (
        <span className="h-12" />
      ) : (
        <>
          {/* A wrapper, as .led-figure's own display would beat the utility. */}
          <span className="motion-reduce:hidden">
            <LedFigure text={String(seconds)} unit="s" label={label} className="text-[3rem]" />
          </span>
          <span
            role="img"
            aria-label={label}
            className="hidden font-display text-title tabular-nums motion-reduce:inline"
            data-testid="kiosk-seconds"
          >
            {seconds} s
          </span>
        </>
      )}
    </div>
  );
}

function CodeView({
  code,
  offline,
  countdownMs,
  nextAt,
}: {
  code: KioskCode;
  offline: boolean;
  countdownMs: number;
  nextAt: number;
}): ReactNode {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 px-6 py-8 sm:px-10 landscape:flex-row landscape:gap-16">
      <div className="flex max-w-md flex-col gap-4 text-center landscape:text-left">
        <h1 className="font-display text-display">{code.gate_name}</h1>
        <p className="text-headline text-board-muted">
          Tap out or tap in: open the Lumiback app, tap{" "}
          <strong className="text-on-board">Scan</strong>, and point your camera here.
        </p>
        <p className="text-board-muted">
          No app? Check out on <strong className="text-on-board">{SITE}</strong> instead.
        </p>
        <p
          aria-live="polite"
          className={offline ? "font-bold text-led-danger" : "text-board-muted"}
        >
          {offline
            ? "Offline: this code still works for a few seconds."
            : "New code every 20 seconds."}
        </p>
      </div>
      <div className="led-board flex flex-col items-center gap-4 p-4 sm:p-6">
        {/* White tile with the code's own quiet zone (qr-path.ts), so phones still scan it. */}
        <div className="rounded-[18px] bg-white p-4">
          <QrCode
            text={code.qr}
            label={`Gate code for ${code.gate_name}`}
            className={`block size-[min(72vw,48vh)] landscape:size-[min(40vw,62vh)] ${offline ? "opacity-60" : ""}`}
          />
        </div>
        <Countdown qr={code.qr} offline={offline} countdownMs={countdownMs} nextAt={nextAt} />
      </div>
    </div>
  );
}

/** `student`: what students at the gate can do instead, read first; `detail` is for the office,
 * smaller, below it. `children` (the pairing form) sits outside the status, so typing in it
 * isn't announced. */
function Message({
  title,
  detail,
  student,
  children,
}: {
  title: string;
  detail?: string;
  student?: string | null;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center">
      <div role="status" className="flex flex-col items-center gap-4">
        <h1 className="font-display text-title sm:text-display">{title}</h1>
        {student && <p className="max-w-lg text-headline text-on-board">{student}</p>}
        {detail && (
          <p className={`max-w-lg text-board-muted ${student ? "text-body" : "text-headline"}`}>
            {detail}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}
