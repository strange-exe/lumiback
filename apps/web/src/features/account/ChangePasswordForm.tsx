"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { AccountUsername, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { changePasswordProblem, NEW_PASSWORD_HINT } from "@/features/account/password";
import { changePassword } from "@/features/auth/actions";
import { rememberResetEmail } from "@/features/auth/reset-request";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

/**
 * Current password, then the new one twice. The two new ones are compared here first, so a typo
 * never costs a round trip (or one of the five wrong-password tries an hour); the Server Action
 * checks again. On success this device stays signed in and the page says how many others were
 * signed out.
 */
export function ChangePasswordForm({ email }: { email: string }): ReactNode {
  const [state, action] = useActionState(changePassword, INITIAL);
  // A problem found before sending; cleared when the form is sent.
  const [early, setEarly] = useState<string | null>(null);
  const done = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (state.notice) done.current?.focus();
  }, [state]);

  // The page's own "Back to account" link above is the way on from here.
  if (state.notice) {
    return (
      <p
        ref={done}
        tabIndex={-1}
        role="status"
        className="rounded-control bg-good-soft p-4 text-ink focus:outline-none"
      >
        {state.notice}
      </p>
    );
  }

  return (
    <form
      action={action}
      onSubmit={(event) => {
        const data = new FormData(event.currentTarget);
        const problem = changePasswordProblem(
          data.get("current_password"),
          data.get("password"),
          data.get("confirm"),
        );
        setEarly(problem);
        if (problem) event.preventDefault(); // React then doesn't run the action
      }}
      // The L1 card (redesign.md section 3): fields never sit on the ambient light (2.4).
      className="glass-pane flex flex-col gap-4 rounded-sheet p-4 sm:p-6"
      noValidate
    >
      <AccountUsername email={email} />
      <PasswordField
        label="Current password"
        name="current_password"
        autoComplete="current-password"
        required
      />
      {/* A reset by emailed link works while signed in too; it signs out every device. The
          address goes to the reset page through this tab, not the URL. */}
      <Link
        href="/forgot-password"
        onClick={() => rememberResetEmail(window.sessionStorage, email)}
        className="-mt-2 flex min-h-12 items-center self-start text-small font-bold text-accent underline-offset-4 hover:underline"
      >
        Forgot your current password?
      </Link>
      <PasswordField
        label="New password"
        name="password"
        autoComplete="new-password"
        hint={NEW_PASSWORD_HINT}
        required
      />
      <PasswordField
        label="New password again"
        name="confirm"
        autoComplete="new-password"
        required
      />
      <FormError message={early ?? state.error} />
      <SubmitButton pendingLabel="Changing…" className="self-start">
        Change password
      </SubmitButton>
    </form>
  );
}
