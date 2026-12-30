import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { DeleteAccountForm } from "@/features/account/DeleteAccountForm";
import { DownloadMyData } from "@/features/account/DownloadMyData";
import { OutingDetails } from "@/features/account/OutingDetails";
import { SignedInDevices, SignedInDevicesLoading } from "@/features/account/SignedInDevices";
import { SolidSurfaces } from "@/features/account/SolidSurfaces";
import { ThemePicker } from "@/features/account/ThemePicker";
import { outingsApi } from "@/features/outings/api";
import { formatDate } from "@/features/outings/time";
import { TourReplayButton } from "@/features/tour/TourReplayButton";
import { requireUser } from "@/lib/session";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { currentSolid, currentTheme } from "@/lib/theme-server";

export const metadata: Metadata = { title: "Account" };

/** A whole L1 card that is a link or button (globals.css gives it its hover fill). */
const LINK_CARD =
  "glass-pane flex min-h-14 w-full items-center justify-between gap-4 rounded-sheet px-4 font-bold text-accent sm:px-6";

/**
 * The account page. Headings and help lines sit on the ambient light; every list, form and
 * status line is on an L1 card (redesign.md section 3 and the L0 rule, 2.4).
 */

export default async function AccountPage(): Promise<ReactNode> {
  const { user, token, viewingAs } = await requireUser();
  const [profile, hostels, theme, solid] = await Promise.all([
    outingsApi.profile(token),
    outingsApi.hostels(token),
    currentTheme(),
    currentSolid(),
  ]);
  const rows: [string, string][] = [
    ["Name", user.name],
    ["Email", user.email],
    ["Roll number", user.roll_no ?? "Not added"],
    ["Member since", formatDate(user.created_at)],
  ];

  return (
    <section aria-labelledby="account-heading" className="flex flex-col gap-8">
      <h1 id="account-heading" className="font-display text-title text-ink">
        Account
      </h1>
      <dl className="glass-pane flex flex-col divide-y divide-line rounded-sheet">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="flex flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-4 sm:px-6"
          >
            <dt className="text-body text-muted">{label}</dt>
            <dd className="break-all text-body font-bold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <OutingDetails profile={profile} hostels={hostels} />
      <Link href="/account/password" className={LINK_CARD}>
        Change password
        <CaretRight size={18} weight="bold" aria-hidden="true" className="text-muted" />
      </Link>
      <ThemePicker current={theme} />
      <SolidSurfaces current={solid} />
      {/* Streams in, so a slow or failed list never holds up the rest of the page. */}
      <Suspense fallback={<SignedInDevicesLoading />}>
        <SignedInDevices token={token} />
      </Suspense>
      <DownloadMyData />
      {viewingAs ? null : (
        <TourReplayButton
          to={user.role === "student" ? "/home" : "/admin"}
          className={`text-left ${LINK_CARD}`}
        >
          Take the tour again
          <CaretRight size={18} weight="bold" aria-hidden="true" className="text-muted" />
        </TourReplayButton>
      )}
      <div className="flex flex-col gap-2 text-body text-muted">
        <p>
          Need help?{" "}
          <a
            href={SUPPORT_MAILTO}
            className="font-bold text-accent underline-offset-4 hover:underline"
          >
            Email {SUPPORT_EMAIL}
          </a>{" "}
          and you&apos;ll get a reply in your inbox. If it&apos;s urgent, call your hostel office.
        </p>
        <p>
          How your data is handled:{" "}
          <Link
            href="/privacy"
            className="font-bold text-accent underline-offset-4 hover:underline"
          >
            privacy notice
          </Link>
          .
        </p>
      </div>
      <DeleteAccountForm />
    </section>
  );
}
