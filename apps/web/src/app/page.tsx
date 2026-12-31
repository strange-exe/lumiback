import { AndroidLogo, ArrowRight, LockSimple } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { DemoBoard } from "@/components/hero/DemoBoard";
import { Lantern } from "@/components/illustrations/Lantern";
import { SiteFooter } from "@/components/ui/SiteFooter";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = {
  title: { absolute: "Lumiback: head out, get back safe" },
};

/** The main button's shape. Its fill is --accent on the page and --hero-accent in the hero
 * (globals.css .hero-field .hero-primary), where the theme accent would nearly vanish. */
const BUTTON =
  "press inline-flex min-h-12 items-center justify-center gap-2 rounded-control px-6 font-bold shadow-[0_2px_0_rgba(0,0,0,0.12)] hero-primary hover:brightness-105";
const PRIMARY = `${BUTTON} bg-accent text-on-accent`;
const HEADER_LINK = "flex min-h-12 items-center rounded-control px-4 font-bold";
/** Landing section headings: subtitle on a phone, display from md. */
const H2 = "font-display text-subtitle text-ink md:text-display";

/** A real, static slice of the app's UI (not a screenshot): today's rules and check-out. */
function CheckOutPreview(): ReactNode {
  return (
    <div aria-hidden="true" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 rounded-control bg-page px-4 py-2 ring-1 ring-line">
        <span className="text-small font-bold text-ink">Weekday outings: 6:00 PM–8:00 PM</span>
        <span className="text-small text-muted">Set by your hostel</span>
      </div>
      <p className="text-small text-muted">
        Back by <span className="font-display text-body text-ink">8:00 PM</span>
      </p>
      <span className="flex min-h-12 items-center rounded-control bg-page px-4 text-muted ring-1 ring-line">
        Where to? <span className="ml-2 text-ink">Clock Tower market</span>
      </span>
      <span className="flex min-h-12 items-center justify-center rounded-control bg-accent font-bold text-on-accent">
        Check out
      </span>
    </div>
  );
}

/** Landing: what it is, who it's for, why it matters, what to do next. */
export default async function Landing(): Promise<ReactNode> {
  if (await currentUser()) redirect("/home");

  return (
    <div className="flex min-h-dvh flex-col">
      {/* Over the hero, transparent with on-hero text; it scrolls away with the hero, or sticks
          and turns into the page's bar where scroll timelines run (globals.css .site-header). */}
      <header className="site-header relative z-20 h-16">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <span className="font-display text-headline">Lumiback</span>
          <nav aria-label="Account" className="flex items-center gap-1 text-small">
            <Link
              href="/join"
              className={`${HEADER_LINK} hidden underline underline-offset-4 sm:flex`}
            >
              Have a join code?
            </Link>
            <Link href="/sign-in" className={HEADER_LINK}>
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <main id="content" tabIndex={-1} className="flex flex-1 flex-col">
        {/* Full bleed, under the header: the dark hero field with its ambient light. No photo
            (owner, 2026-12-29). On a phone it is as tall as its words, which start just under the
            header; from md it is min(88svh, 47.5rem) tall with the text at the bottom, the
            buttons still in the first view. */}
        <section aria-labelledby="hero-heading" className="hero-field -mt-16">
          <div className="mx-auto flex max-w-6xl flex-col px-4 pb-8 pt-24 sm:px-6 md:grid md:min-h-[min(88svh,47.5rem)] md:grid-cols-12 md:items-end md:gap-8 md:pb-16">
            <div className="reveal flex flex-col gap-6 md:col-span-7">
              <h1 id="hero-heading" className="font-display text-hero text-on-hero">
                Head out.
                <br />
                <span className="text-hero-accent">Get back safe.</span>
              </h1>
              <p className="max-w-[40ch] text-headline font-normal text-on-hero">
                Tap out at the gate or log your trip; your hostel&apos;s rules set when you&apos;re
                due back. Share your live location only with people you approve.
              </p>
              <div className="flex flex-wrap gap-4">
                <Link href="/register" className={BUTTON}>
                  Create account
                  <ArrowRight size={20} weight="bold" aria-hidden="true" />
                </Link>
                <Link
                  href="/sign-in"
                  className="press inline-flex min-h-12 items-center justify-center rounded-control px-6 font-bold hero-secondary"
                >
                  Sign in
                </Link>
              </div>
              <Link
                href="/download"
                className="hero-link -mx-2 inline-flex min-h-12 items-center gap-2 self-start rounded-control px-2 font-bold"
              >
                <AndroidLogo size={20} weight="fill" aria-hidden="true" />
                Get the Android app
              </Link>
            </div>
            {/* Beside the words from md; below the hero on a phone (the copy after this one). */}
            <DemoBoard className="hidden md:col-span-5 md:block md:self-center" />
          </div>
        </section>

        <div className="ambient flex flex-1 flex-col">
          <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 sm:px-6">
            <DemoBoard className="mx-auto w-full max-w-xl pt-8 md:hidden" />

            <section
              aria-labelledby="consent-heading"
              className="flex flex-col gap-8 pb-16 pt-16 md:pb-24 md:pt-24"
            >
              <h2 id="consent-heading" className={`reveal max-w-[18ch] ${H2}`}>
                Built around your consent
              </h2>
              <div className="grid gap-4 md:grid-cols-[1.25fr_1fr] md:grid-rows-2">
                <article className="lift glass-pane reveal flex flex-col justify-between gap-8 rounded-sheet p-6 md:row-span-2 md:p-8">
                  <div>
                    <h3 className="font-display text-headline text-ink">Check out in two taps</h3>
                    <p className="mt-2 max-w-[40ch] text-muted">
                      Scan the code at the gate, or say where you&apos;re going. Your hostel&apos;s
                      rules set when you&apos;re due back, and your history keeps itself.
                    </p>
                  </div>
                  <CheckOutPreview />
                </article>
                <article className="led-board reveal flex flex-col gap-6 p-6 md:p-8">
                  <div>
                    <h3 className="font-display text-headline text-on-board">
                      You choose who sees you
                    </h3>
                    <p className="mt-2 text-board-muted">
                      People join with a one-time code and see nothing until you approve them.
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className="self-start rounded-control border border-dashed border-board-line px-4 py-2 font-led text-subtitle font-black text-led"
                  >
                    7KQ2M-XW4PD
                  </span>
                </article>
                <article className="lift reveal flex flex-col gap-6 rounded-sheet bg-accent-soft p-6 md:p-8">
                  <div>
                    <h3 className="font-display text-headline text-ink">Stop whenever you want</h3>
                    <p className="mt-2 text-ink/80">
                      One tap ends sharing for everyone, and your location is deleted right then.
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className="self-start rounded-control bg-danger px-4 py-2 font-bold text-surface"
                  >
                    Stop sharing
                  </span>
                </article>
              </div>
            </section>

            <section
              aria-labelledby="follow-heading"
              className="glass-pane reveal grid items-center gap-8 rounded-sheet p-6 md:grid-cols-[1.4fr_1fr] md:p-12"
            >
              <div className="flex flex-col gap-4">
                <h2 id="follow-heading" className={H2}>
                  Waiting for someone?
                </h2>
                <p className="max-w-[46ch] text-muted">
                  Parents and friends follow along in any browser with the code they were sent. No
                  account, no app. They see one dot, and only while it&apos;s shared.
                </p>
                <Link
                  href="/join"
                  className="flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
                >
                  Have a join code?
                </Link>
              </div>
              <div className="grid aspect-[4/3] place-items-center rounded-sheet bg-accent-soft">
                <Lantern lit className="w-24 md:w-32" />
              </div>
            </section>

            <section
              aria-labelledby="privacy-heading"
              className="reveal my-16 flex flex-col gap-4 border-t border-line pt-10 md:my-24"
            >
              <h2
                id="privacy-heading"
                className="flex items-center gap-4 font-display text-subtitle text-ink"
              >
                <LockSimple size={24} weight="duotone" aria-hidden="true" className="text-accent" />
                Your location stays yours
              </h2>
              <p className="max-w-[60ch] text-muted">
                Only your latest position is stored while you share, and it is deleted when sharing
                ends. Hostel staff see when you left and came back, not where you are. The one
                exception is safety: if you&apos;re 30 minutes late and don&apos;t answer within 10
                minutes while you&apos;re sharing, they see that last position, and you see that
                they looked. No ads, no tracking.{" "}
                <Link
                  href="/privacy"
                  className="font-bold text-accent underline-offset-4 hover:underline"
                >
                  Read the privacy notice
                </Link>
              </p>
            </section>

            <section className="reveal flex flex-col items-start gap-6 pb-20">
              <h2 className={H2}>Ready when you head out.</h2>
              <Link href="/register" className={PRIMARY}>
                Create account
                <ArrowRight size={20} weight="bold" aria-hidden="true" />
              </Link>
            </section>
          </div>
        </div>
      </main>

      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
        <SiteFooter />
      </div>
    </div>
  );
}
