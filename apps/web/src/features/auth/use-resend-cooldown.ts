"use client";

import { useEffect, useState } from "react";

import { secondsLeft } from "./resend-cooldown";

/**
 * Seconds left before another resend, counted from each new answer to the resend form
 * (`result` changes identity each time the action finishes; `initial` is the form's start state).
 */
export function useResendCooldown<T>(result: T, initial: T): number {
  const [clock, setClock] = useState<{ sentAt: number | null; now: number }>({
    sentAt: null,
    now: 0,
  });
  useEffect(() => {
    if (result === initial) return;
    const sentAt = Date.now();
    const tick = (): void => setClock({ sentAt, now: Date.now() });
    const first = setTimeout(tick, 0);
    const timer = setInterval(() => {
      tick();
      if (secondsLeft(sentAt, Date.now()) === 0) clearInterval(timer);
    }, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [result, initial]);
  return secondsLeft(clock.sentAt, clock.now);
}
