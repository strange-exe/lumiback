import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthCard, AuthShell } from "@/components/ui/AuthShell";
import { JoinForm } from "@/features/watch/components/JoinForm";
import { currentUser } from "@/lib/session";
import { JOIN_OPEN_GRAPH } from "@/lib/site";

/** The link students send to family: its preview reads as the invite (site.ts). */
export const metadata: Metadata = {
  title: "Follow someone home",
  description: JOIN_OPEN_GRAPH.description,
  openGraph: JOIN_OPEN_GRAPH,
};

export default async function JoinPage(): Promise<ReactNode> {
  const user = await currentUser();

  return (
    <AuthShell>
      <div>
        <h1 className="font-display text-title text-ink">Follow someone home</h1>
        <p className="mt-2 text-body text-muted">
          Enter the code a Lumiback student sent you. They&apos;ll approve you before you see their
          location, and it stops when they stop sharing.
        </p>
      </div>
      <AuthCard>
        <JoinForm signedInAs={user ? user.name : null} />
      </AuthCard>
    </AuthShell>
  );
}
