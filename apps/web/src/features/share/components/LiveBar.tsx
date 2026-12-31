"use client";

import { CaretRight } from "@phosphor-icons/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { isSending, senderState } from "@/features/share/sender-status";
import { useShare } from "@/features/share/ShareProvider";
import type { ShareSession } from "@/lib/types";
import { useNow } from "@/lib/use-now";

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * While a share runs, a strip across the top of every page says so (like a phone's call-in-
 * progress bar), with who is watching and a way back to stop it. Sharing is never invisible to
 * the person sharing. Hidden on /share itself, which shows all of this in full.
 */
export function LiveBar(): ReactNode {
  const { session } = useShare();
  const path = usePathname();
  if (!session || path === "/share") return null;
  return <Bar session={session} />;
}

/** The strip itself. Apart from the guard above so its clock only runs while a share does. */
function Bar({ session }: { session: ShareSession }): ReactNode {
  const { problem, sentAt, sendFailed, sendingHere } = useShare();
  const now = useNow(5_000);
  const sender = senderState({ sendingHere, problem, sentAt, sendFailed, now });

  const watching = session.viewers.filter((v) => v.status === "granted").length;
  const waiting = session.viewers.filter((v) => v.status === "pending").length;

  return (
    <Link
      href="/share"
      className="block bg-accent text-on-accent transition hover:brightness-110 active:brightness-95"
    >
      {/* Opaque accent, not glass: it is a status (redesign.md section 3). */}
      <span className="mx-auto flex min-h-12 max-w-xl items-center gap-2 px-4 py-2 text-small">
        {/* On the accent strip the dot takes the strip's text colour, which every theme defines
            against the accent. The accent itself (or the LED colour, equal to it in one theme)
            would be invisible here. */}
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${isSending(sender) ? "bg-on-accent" : "bg-on-accent/50"}`}
        />
        <span className="min-w-0 flex-1 truncate">
          <strong>
            {sender === "elsewhere"
              ? "Sharing on, not from this browser"
              : isSending(sender)
                ? "Sharing your location"
                : "Sharing paused"}
          </strong>
          <span className="opacity-85">
            {" "}
            · {plural(watching, "viewer")}
            {waiting > 0 && `, ${plural(waiting, "request")} waiting`}
          </span>
        </span>
        <span className="flex items-center gap-1 font-bold">
          Manage
          <CaretRight size={14} weight="bold" aria-hidden="true" />
        </span>
      </span>
    </Link>
  );
}
