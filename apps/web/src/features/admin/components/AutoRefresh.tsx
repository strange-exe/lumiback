"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { holdRefresh } from "@/features/admin/refresh-guard";

/**
 * Re-render the page's server data every `seconds` while the tab is visible. Once a minute by
 * default (owner, 2026-11-27; was 30 s): every refresh is several API calls from the website's
 * one address, which the hosting's inbound limit counts for every open office tab at once.
 * Mounted once, in the office layout, so every office page (and the queue counts in its tabs)
 * updates through this one path.
 *
 * A refresh waits while a dialog is open or focus is in a form with typed changes: it could
 * drop the row the form sits in, and what was typed with it. The missed refresh runs as soon
 * as the dialog closes or focus leaves the form.
 */
export function AutoRefresh({ seconds = 60 }: { seconds?: number }): ReactNode {
  const router = useRouter();
  useEffect(() => {
    let missed = false;
    const tick = (): void => {
      if (document.visibilityState !== "visible") return;
      if (holdRefresh(document)) {
        missed = true;
        return;
      }
      missed = false;
      router.refresh();
    };
    // After the event, once focus has landed where it is going.
    const settle = (): void => {
      if (missed) window.setTimeout(tick, 0);
    };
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
