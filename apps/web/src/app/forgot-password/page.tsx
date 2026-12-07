import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { ForgotPasswordFlow } from "@/features/auth/components/ForgotPasswordForm";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Reset password" };

/** Ask for a reset link by email; once sent, say where it went. The link opens /set-password. */
export default async function ForgotPasswordPage(): Promise<ReactNode> {
  if (await currentUser()) redirect("/home");
  return (
    <AuthShell>
      <ForgotPasswordFlow />
    </AuthShell>
  );
}
