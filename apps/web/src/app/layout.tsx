import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { SkipLink } from "@/components/ui/SkipLink";
import { shareApi } from "@/features/share/api";
import { LiveBar } from "@/features/share/components/LiveBar";
import { ShareProvider } from "@/features/share/ShareProvider";
import { SITE_URL } from "@/lib/config";
import { fontVariables } from "@/lib/fonts";
import { accessToken, preloadUser } from "@/lib/session";
import { OPEN_GRAPH_BASE } from "@/lib/site";
import { themeColor } from "@/lib/theme";
import { currentSolid, currentTheme } from "@/lib/theme-server";

import "./globals.css";

export const metadata: Metadata = {
  // Link previews (WhatsApp, Slack) need full URLs: og:image and og:url resolve against this.
  metadataBase: new URL(SITE_URL),
  title: { default: "Lumiback", template: "%s · Lumiback" },
  description:
    "Tap out at the gate or log your trip; your hostel's rules set when you're due back. Share your live location only with people you approve.",
  openGraph: OPEN_GRAPH_BASE,
  twitter: { card: "summary_large_image" },
  applicationName: "Lumiback",
  // Installed on iOS: open full-screen with the page colour behind the status bar.
  appleWebApp: { capable: true, title: "Lumiback", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

/** The browser bar takes the chosen theme's page colour (light and dark). */
export async function generateViewport(): Promise<Viewport> {
  return { themeColor: themeColor(await currentTheme(), "page") };
}

/**
 * The share engine sits at the root so a running share keeps reporting on every page, including
 * public ones like /privacy or /watch reached from inside the app. Signed out: no API call.
 * Loading a running share only shows it; this tab sends location only once the student chooses
 * to here (see ShareProvider and send-here.ts).
 *
 * The colour theme comes from this browser's cookie, set on the server: the first paint is
 * already in that theme, with no script (the CSP runs only Next's own nonced scripts, see
 * proxy.ts) and no flash. Every route renders per request anyway (the session cookie above),
 * which the CSP's per-request nonce needs too, so reading one more cookie changes nothing.
 */
export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}): Promise<ReactNode> {
  const [token, theme, solid] = await Promise.all([accessToken(), currentTheme(), currentSolid()]);
  // Asked now so it overlaps the share read below instead of following it: the layout under
  // this one (requireUser) cannot start until this one returns.
  if (token) preloadUser(token);
  const liveShare = token ? await shareApi.activeTabShare(token).catch(() => null) : null;
  return (
    // data-solid: Solid surfaces is on (Account), so glass layers are opaque (globals.css).
    <html
      lang="en-IN"
      data-theme={theme}
      data-solid={solid ? "" : undefined}
      className={fontVariables}
    >
      <body className="min-h-dvh">
        {/* First in the page, so it is the first Tab stop, ahead of the sharing strip. */}
        <SkipLink />
        <ShareProvider initial={liveShare}>
          <LiveBar />
          {children}
        </ShareProvider>
      </body>
    </html>
  );
}
