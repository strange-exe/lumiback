import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { LiveView } from "@/features/watch/components/LiveView";
import { isUuid } from "@/lib/route";

export const metadata: Metadata = {
  title: "Following along",
  // The default referrer policy already sends other sites (map tiles) only our origin, never
  // this page's path with the share id. OSM's tile servers expect that Referer, so keep it.
  robots: { index: false, follow: false },
};

/** Open to signed-in students and code-joined guests alike; the stream decides who sees what. */
export default async function WatchPage({ params }: PageProps<"/watch/[id]">): Promise<ReactNode> {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  return (
    <main
      id="content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh max-w-xl flex-col gap-8 px-4 py-6 sm:px-6"
    >
      <Link
        href="/"
        className="flex min-h-12 items-center self-start font-display text-headline text-accent"
      >
        Lumiback
      </Link>
      <LiveView sessionId={id} />
    </main>
  );
}
