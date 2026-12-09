import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { VerifyForm } from "@/features/auth/components/VerifyForm";
import { VerifyHeading } from "@/features/auth/components/VerifyHeading";

export const metadata: Metadata = {
  title: "Verify your email",
  // Its address carries the email being verified.
  robots: { index: false, follow: false },
};

/**
 * The code on its own page (a reload after sign-up, or signing in to an unverified address):
 * the password from sign-up isn't here, so the form asks for it along with the code. The
 * address comes from this tab when it was handed over (never the URL); otherwise it is typed.
 */
export default function VerifyPage(): ReactNode {
  return (
    <AuthShell>
      <VerifyHeading />
      <VerifyForm />
    </AuthShell>
  );
}
