"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";

import { errorCopy, supportHref } from "@/lib/error-copy";
import { fontVariables } from "@/lib/fonts";
import { reportClientError } from "@/lib/report-error";
import { useOnline } from "@/lib/use-online";

import "./globals.css";

/**
 * Last resort: the root layout itself failed, so this replaces the whole document (its own html
 * and body, styles and font).
 *
 * Gate glass on purpose: the root layout that sets data-theme failed, and the theme cookie is
 * httpOnly (set and read on the server only, no inline script), so this client page can't read
 * it. Light or dark still follows the device. A readable mirror cookie isn't worth it for this.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}): ReactNode {
  const copy = errorCopy({ online: useOnline() });
  useEffect(() => {
    reportClientError(error);
  }, [error]);
  return (
    <html lang="en-IN" className={fontVariables}>
      <body className="min-h-dvh">
        <title>{`${copy.title} · Lumiback`}</title>
        {/* Plain and opaque on purpose (redesign.md section 3): no ambient light or glass, so it
            still reads if the tokens failed with the layout. */}
        <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 sm:px-6">
          <header className="flex h-16 items-center">
            <Link
              href="/"
              className="flex min-h-12 items-center font-display text-headline text-accent"
            >
              Lumiback
            </Link>
          </header>
          <main
            aria-labelledby="error-heading"
            data-state="error"
            className="flex flex-1 flex-col justify-center gap-6 pb-12"
          >
            <div className="flex flex-col gap-2">
              <h1 id="error-heading" className="font-display text-title text-ink">
                {copy.title}
              </h1>
              <p className="text-body text-muted">{copy.body}</p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => retry()}
                className="press min-h-12 rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-105"
              >
                Try again
              </button>
              <a
                href={supportHref(error.digest)}
                className="flex min-h-12 items-center rounded-control px-4 font-bold text-accent hover:bg-accent-soft"
              >
                Email us
              </a>
            </div>
            {error.digest ? (
              <p className="text-small text-muted">
                Reference <span className="tabular-nums text-ink">{error.digest}</span>
              </p>
            ) : null}
          </main>
        </div>
      </body>
    </html>
  );
}
