import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { VerifyForm } from "@/features/auth/components/VerifyForm";
import { VerifyHeading } from "@/features/auth/components/VerifyHeading";

export const metadata: Metadata = {
  title: "Verify your email",
  // Its address carries the email being verified.
  robots: { index: false, follow: false },
};

interface PageProps {
  searchParams: Promise<{ email?: string }>;
}

/**
 * The code on its own page (a reload after sign-up, or signing in to an unverified address):
 * the password from sign-up isn't here, so the form asks for it along with the code.
 */
export default async function VerifyPage({ searchParams }: PageProps): Promise<ReactNode> {
  const { email } = await searchParams;
  if (!email) redirect("/register");

  return (
    <AuthShell>
      <VerifyHeading email={email} />
      <VerifyForm email={email} />
    </AuthShell>
  );
}
