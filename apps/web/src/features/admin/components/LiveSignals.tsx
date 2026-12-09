"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { helpNews, titleWithCount } from "@/features/admin/live";

/**
 * The office tab's own signals, fed by the layout's overview on every page and every refresh:
 * "(n) " before the tab's title while something can't wait, and one spoken note when a student
 * presses Help (the visible counts are on the section tabs and the Register).
 */
export function LiveSignals({ urgent, help }: { urgent: number; help: number | null }): ReactNode {
  const [news, setNews] = useState("");
  const lastHelp = useRef<number | null>(null);

  // Next sets the title from each page's metadata (after navigation, and again on a refresh),
  // so the count is put back whenever the title changes, not only when the count does.
  useEffect(() => {
    const apply = (): void => {
      const next = titleWithCount(document.title, urgent);
      if (next !== document.title) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      document.title = titleWithCount(document.title, 0);
    };
  }, [urgent]);

  useEffect(() => {
    if (help === null) return; // no overview this time: keep the last count
    const said = helpNews(lastHelp.current, help);
    lastHelp.current = help;
    if (said) setNews(said);
  }, [help]);

  // In the page from the start (empty), so screen readers are listening when the note arrives.
  return (
    <p role="status" className="sr-only">
      {news}
    </p>
  );
}
