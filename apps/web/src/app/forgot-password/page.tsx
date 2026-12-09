import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { ForgotPasswordFlow } from "@/features/auth/components/ForgotPasswordForm";

export const metadata: Metadata = { title: "Reset password" };

/**
 * Ask for a reset link by email; once sent, say where it went. The link opens /set-password.
 * Open while signed in too: someone who forgot their current password reaches it from Change
 * password, and the reset signs out every device.
 */
export default function ForgotPasswordPage(): ReactNode {
  return (
    <AuthShell>
      <ForgotPasswordFlow />
    </AuthShell>
  );
}
