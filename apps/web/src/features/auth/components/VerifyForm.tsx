"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { resendCode, verifyEmail } from "@/features/auth/actions";
import { cooldownText } from "@/features/auth/resend-cooldown";
import { useResendCooldown } from "@/features/auth/use-resend-cooldown";
import { SIGN_UP_AGAIN_CODES, verifyErrorText } from "@/features/auth/verify-request";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

interface VerifyFormProps {
  email: string;
  /**
   * The password just typed into the sign-up form, kept in memory only: it goes with the code
   * and is never put into the page. Without it (this page opened on its own, a reload, signing
   * in to an unverified address) the form asks for it.
   */
  password?: string | null;
  /** The step after sign-up: back to the filled-in form. Otherwise a link to /register. */
  onSignUpAgain?: () => void;
}

export function VerifyForm({ email, password, onSignUpAgain }: VerifyFormProps): ReactNode {
  // With a kept password the action adds it (a client wrapper); without one the Server Action
  // is the form's own, so the standalone page also works before (or without) its scripts.
  const [state, action] = useActionState<FormState, FormData>(
    password
      ? (previous, form) => {
          form.set("password", password);
          return verifyEmail(previous, form);
        }
      : verifyEmail,
    INITIAL,
  );
  const [resent, resend] = useActionState(resendCode, INITIAL);
  const wait = useResendCooldown(resent, INITIAL);
  const startAgain = state.code != null && SIGN_UP_AGAIN_CODES.has(state.code);
  return (
    <div className="flex flex-col gap-6">
      <form action={action} className="flex flex-col gap-4" noValidate>
        <input type="hidden" name="email" value={email} />
        <Field
          label="6-digit code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          placeholder="482915"
          className="tracking-[0.4em]"
          required
        />
        {password ? null : (
          <PasswordField
            label="Password"
            name="password"
            autoComplete="current-password"
            hint="The one you chose when you signed up."
            required
          />
        )}
        <FormError message={verifyErrorText(state.error, state.code, Boolean(password))} />
        {startAgain &&
          (onSignUpAgain ? (
            <button
              type="button"
              onClick={onSignUpAgain}
              className="min-h-11 self-start font-bold text-accent underline-offset-4 hover:underline"
            >
              Sign up again
            </button>
          ) : (
            <Link
              href="/register"
              className="inline-flex min-h-11 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
            >
              Sign up again
            </Link>
          ))}
        <SubmitButton pendingLabel="Checking…">Verify email</SubmitButton>
      </form>
      <form action={resend} className="flex flex-col items-center gap-1">
        <input type="hidden" name="email" value={email} />
        <SubmitButton variant="quiet" pendingLabel="Sending…" blocked={wait > 0}>
          Send a new code
        </SubmitButton>
        <p
          role="status"
          className={`min-h-5 text-center text-sm ${resent.error ? "font-bold text-danger" : "text-muted"}`}
        >
          {resent.error ?? resent.notice ?? ""}
        </p>
        {/* Not a live region: it changes every second. */}
        <p className="min-h-5 text-sm text-muted">{cooldownText(wait)}</p>
      </form>
    </div>
  );
}
