"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { istToday } from "@/features/admin/format";
import { holdRefresh, isLiveQueue, refreshScheduler } from "@/features/admin/refresh-guard";

/**
 * Re-render the live queues' server data every `seconds` while the tab is visible. Once a minute
 * by default (owner, 2026-11-27; was 30 s): every refresh is several API calls from the
 * website's one address, which the hosting's inbound limit counts for every open office tab at
 * once. Mounted once, in the office layout, but it only refreshes the Register, today's
 * Requests, Escalations and Corrections (isLiveQueue); the tabs' counts update with them.
 *
 * A refresh waits while a dialog is open or focus is in a form with typed changes: it could
 * drop the row the form sits in, and what was typed with it. The missed refresh runs once, as
 * soon as the dialog closes or focus leaves the form.
 */
export function AutoRefresh({ seconds = 60 }: { seconds?: number }): ReactNode {
  const router = useRouter();
  useEffect(() => {
    const { tick, settle } = refreshScheduler({
      visible: () => document.visibilityState === "visible",
      // Read at each tick: the layout stays mounted while staff move between office pages.
      live: () => isLiveQueue(window.location.pathname, window.location.search, istToday()),
      held: () => holdRefresh(document),
      refresh: () => router.refresh(),
      defer: (run) => window.setTimeout(run, 0),
    });
    const timer = window.setInterval(tick, seconds * 1000);
    document.addEventListener("visibilitychange", tick);
    // A dialog's close event doesn't bubble: listen in the capture phase.
    document.addEventListener("close", settle, true);
    document.addEventListener("focusout", settle);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      document.removeEventListener("close", settle, true);
      document.removeEventListener("focusout", settle);
    };
  }, [router, seconds]);
  return null;
}
