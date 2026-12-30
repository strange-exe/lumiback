import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { contactsApi } from "@/features/contacts/api";
import { pickable, summary } from "@/features/contacts/model";
import { dueLine } from "@/features/outings/running-late";
import { formatTime } from "@/features/outings/time";
import { shareApi } from "@/features/share/api";
import { SharePanel } from "@/features/share/components/SharePanel";
import { ApiError } from "@/lib/backend";
import { requireUser } from "@/lib/session";
import type { Watching } from "@/lib/types";

export const metadata: Metadata = { title: "Share" };

/** Their due-back time while they're out (never the running-late reason). */
function DueBack({ share }: { share: Watching }): ReactNode {
  const line = dueLine(share.due_back_at, share.original_due_at);
  return line ? <span className="tabular-nums text-ink">{line}</span> : null;
}

/**
 * Share: the panel (start, or the live share), a link to share contacts, and who is sharing
 * with you. Headings sit on the ambient light; the panel's forms and the two lists are L1
 * cards (redesign.md section 3).
 */

export default async function SharePage(): Promise<ReactNode> {
  const { token } = await requireUser();
  // A failed contacts load must not break the page: the picker says so and the link row shows
  // no count.
  const [watching, contacts] = await Promise.all([
    shareApi.watching(token),
    contactsApi.list(token).catch((error: unknown) => {
      if (error instanceof ApiError) return null;
      throw error;
    }),
  ]);

  return (
    <div className="flex flex-col gap-10">
      <SharePanel contacts={contacts ? pickable(contacts) : null} />

      <Link
        href="/share/contacts"
        className="glass-pane flex min-h-14 items-center justify-between gap-4 rounded-sheet px-4 py-2 sm:px-6"
      >
        <span className="flex flex-col">
          <span className="font-bold text-accent">Share contacts</span>
          {contacts ? <span className="text-small text-muted">{summary(contacts)}</span> : null}
        </span>
        <CaretRight size={18} weight="bold" aria-hidden="true" className="shrink-0 text-muted" />
      </Link>

      <section aria-labelledby="shared-with-you" className="flex flex-col gap-2">
        <h2 id="shared-with-you" className="font-display text-headline text-ink">
          Shared with you
        </h2>
        {watching.length === 0 ? (
          <p className="text-body text-muted">Nobody is sharing with you right now.</p>
        ) : (
          <ul className="glass-pane rounded-sheet px-4 sm:px-6">
            {watching.map((share) => (
              <li key={share.id} className="border-t border-line first:border-t-0">
                <Link
                  href={`/watch/${share.id}`}
                  className="flex min-h-14 items-center justify-between gap-4 py-2 hover:text-accent"
                >
                  <span className="font-bold text-ink">{share.sharer.name}</span>
                  <span className="flex flex-col items-end text-right text-small text-muted">
                    <span>until {formatTime(share.ends_at)}</span>
                    <DueBack share={share} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link
          href="/join"
          className="flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
        >
          Have a join code?
        </Link>
      </section>
    </div>
  );
}
