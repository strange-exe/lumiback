import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthShell } from "@/components/ui/AuthShell";
import { RegisterForm } from "@/features/auth/components/RegisterForm";

export const metadata: Metadata = { title: "Create your account" };

/** The form renders its own heading: after sign-up it asks for the code in place. */
export default function RegisterPage(): ReactNode {
  return (
    <AuthShell>
      <RegisterForm />
    </AuthShell>
  );
}
