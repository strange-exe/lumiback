import type { ReactNode } from "react";

/**
 * First stop for the Tab key on every page: past the header and the section tabs, to the page's
 * <main id="content">. Out of sight until it has focus. Every <main> carries that id with
 * tabIndex={-1}, so following the link moves focus there and the next Tab continues inside.
 */
export function SkipLink(): ReactNode {
  return (
    <a
      href="#content"
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:flex focus:min-h-12 focus:items-center focus:rounded-control focus:bg-surface focus:px-4 focus:font-bold focus:text-ink focus:ring-1 focus:ring-line"
    >
      Skip to content
    </a>
  );
}
