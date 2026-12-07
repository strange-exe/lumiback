import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { JoinForm } from "@/features/watch/components/JoinForm";
import { currentUser } from "@/lib/session";
import { OPEN_GRAPH_BASE } from "@/lib/site";

const DESCRIPTION =
  "A Lumiback student invited you to follow them home. Enter their code; you see their location only after they approve you, and it stops when they stop sharing.";

/** The link students send to family (share/InviteCode.tsx): its preview reads as the invite. */
export const metadata: Metadata = {
  title: "Follow someone home",
  description: DESCRIPTION,
  openGraph: {
    ...OPEN_GRAPH_BASE,
    title: "Follow someone home on Lumiback",
    description: DESCRIPTION,
    url: "/join",
  },
};

export default async function JoinPage(): Promise<ReactNode> {
  const user = await currentUser();

  return (
    <AuthShell>
      <div>
        <h1 className="font-display text-title text-ink">Follow someone home</h1>
        <p className="mt-2 text-muted">
          Enter the code a Lumiback student sent you. They&apos;ll approve you before you see their
          location, and it stops when they stop sharing.
        </p>
      </div>
      <JoinForm signedInAs={user ? user.name : null} />
    </AuthShell>
  );
}
