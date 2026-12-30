"use client";

import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { printStamp } from "@/features/admin/lists";

/**
 * "Printed 8 Dec 2026, 1:35 AM IST by Office Admin": shown on paper only (print:block), with
 * the time the page was printed, not when it was loaded (the office layout stays mounted
 * across pages, and a register can sit open for hours).
 */
export function PrintStamp({ name }: { name: string }): ReactNode {
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    // Synchronously: the browser lays out the printout as soon as this handler returns.
    const stamp = () => flushSync(() => setAt(new Date()));
    window.addEventListener("beforeprint", stamp);
    return () => window.removeEventListener("beforeprint", stamp);
  }, []);
  // Nothing until the print dialog opens: no clock in the server's HTML to mismatch.
  if (at === null) return null;
  return <p className="hidden pb-4 text-small text-ink print:block">{printStamp(name, at)}</p>;
}
