import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { LinkSentPanel, RequestResetForm } from "@/features/auth/components/ForgotPasswordForm";
import { linkSentText } from "@/features/auth/reset-request";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Reset password" };

interface PageProps {
  searchParams: Promise<{ email?: string; sent?: string }>;
}

/** Ask for a reset link by email; once sent, say where it went. The link opens /set-password. */
export default async function ForgotPasswordPage({ searchParams }: PageProps): Promise<ReactNode> {
  if (await currentUser()) redirect("/home");
  const { email, sent } = await searchParams;
  const linkSent = Boolean(sent && email);

  return (
    <AuthShell>
      <section aria-labelledby="reset-heading" className="flex flex-col gap-6">
        <div>
          <h1 id="reset-heading" className="font-display text-title text-ink">
            {linkSent ? "Check your email" : "Reset your password"}
          </h1>
          <p className="mt-2 break-words text-muted">
            {linkSent && email
              ? linkSentText(email)
              : "Enter your university email. If it has a Lumiback account, we'll email you a link to choose a new password."}
          </p>
        </div>
        {linkSent && email ? <LinkSentPanel email={email} /> : <RequestResetForm email={email} />}
      </section>
    </AuthShell>
  );
}
