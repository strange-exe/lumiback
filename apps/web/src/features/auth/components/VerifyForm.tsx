"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { AuthCard } from "@/components/ui/AuthShell";
import { Field, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useFocusInvalid } from "@/components/ui/use-focus-invalid";
import { verifyEmail, verifyOrResend } from "@/features/auth/actions";
import { forgetWhenDone, handEmail, takeEmail } from "@/features/auth/email-handoff";
import { cooldownText } from "@/features/auth/resend-cooldown";
import { useResendCooldown } from "@/features/auth/use-resend-cooldown";
import {
  INTENT,
  RESEND,
  SIGN_UP_AGAIN_CODES,
  VERIFY,
  verifyErrorText,
} from "@/features/auth/verify-request";
import { formLevelError } from "@/lib/field-errors";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

const LINK =
  "inline-flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline";

type VerifyFormProps =
  | {
      /** The step after sign-up: the address and the password just typed are both known. */
      email: string;
      /**
       * The password just typed into the sign-up form, kept in memory only: it goes with the
       * code and is never put into the page.
       */
      password: string | null;
      /** Back to the filled-in sign-up form. */
      onSignUpAgain: () => void;
    }
  | {
      /**
       * The standalone /verify page (a reload, or signing in to an unverified address): it asks
       * for the email (filled in from this tab when it was handed over), the code and the
       * password chosen at sign-up.
       */
      email?: undefined;
      password?: undefined;
      onSignUpAgain?: undefined;
    };

export function VerifyForm({ email, password, onSignUpAgain }: VerifyFormProps): ReactNode {
  // With a kept password the action adds it (a client wrapper); without one the Server Action
  // is the form's own, so the standalone page also works before (or without) its scripts.
  // The step after sign-up handed its address to this tab for a reload (RegisterForm); once the
  // email is verified that copy is forgotten, so it doesn't outlive the sign-up.
  // One action for both buttons (verify-request.ts INTENT): "Send a new code" goes through it
  // with intent=resend, so its answer also shows on a page without scripts.
  const [state, action] = useActionState<FormState, FormData>(
    password
      ? (previous, form) => {
          if (form.get(INTENT) === RESEND) return verifyOrResend(previous, form);
          form.set("password", password);
          return forgetWhenDone(
            () => verifyEmail(previous, form),
            (next) => Boolean(next.verified),
            () => takeEmail(window.sessionStorage, "verify"),
          );
        }
      : verifyOrResend,
    INITIAL,
  );
  const form = useRef<HTMLFormElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  // The latest answer to "Send a new code" (each one a new object, which restarts the wait).
  const resent = useLastResend(state);
  const wait = useResendCooldown(resent, INITIAL);
  useFocusInvalid(form, state.resent ? undefined : state.fieldErrors);
  useEffect(() => {
    if (email) return;
    const handed = takeEmail(window.sessionStorage, "verify");
    if (handed && emailInput.current && !emailInput.current.value) {
      emailInput.current.value = handed;
    }
  }, [email]);

  if (state.verified) return <VerifiedPanel email={state.verified} />;

  const keptPassword = Boolean(password);
  // A resend's answer is shown by its own button; the code's errors stay with the code.
  const checked = state.resent ? INITIAL : state;
  const startAgain = checked.code != null && SIGN_UP_AGAIN_CODES.has(checked.code);
  const invalid = checked.fieldErrors;
  // The step after sign-up hides its email, and shows no password field when it kept one.
  const fields = [...(email ? [] : ["email"]), "code", ...(keptPassword ? [] : ["password"])];
  const shown = verifyErrorText(formLevelError(checked, fields), checked.code, keptPassword);
  return (
    <AuthCard>
      <form ref={form} action={action} className="flex flex-col gap-4" noValidate>
        {email ? (
          <input type="hidden" name="email" value={email} />
        ) : (
          // A visible username field (not a hidden one), so a password manager files the
          // password below under the right account.
          <Field
            ref={emailInput}
            label="University email"
            name="email"
            type="email"
            autoComplete="username"
            inputMode="email"
            placeholder="student_id@geu.ac.in"
            defaultValue={state.fields?.email}
            error={invalid?.email}
            required
          />
        )}
        <Field
          label="6-digit code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          placeholder="482915"
          className="tracking-[0.4em]"
          error={invalid?.code}
          required
        />
        {keptPassword ? null : (
          <PasswordField
            label="Password"
            name="password"
            autoComplete="current-password"
            hint="The one you chose when you signed up."
            error={invalid?.password}
            required
          />
        )}
        <FormError message={shown} />
        {startAgain &&
          (onSignUpAgain ? (
            <button type="button" onClick={onSignUpAgain} className={LINK}>
              Sign up again
            </button>
          ) : (
            <Link href="/register" className={LINK}>
              Sign up again
            </Link>
          ))}
        {/* First in the form, so Enter in a field verifies rather than resends. */}
        <SubmitButton name={INTENT} value={VERIFY} pendingLabel="Checking…">
          Verify email
        </SubmitButton>
        <div className="mt-2 flex flex-col items-center gap-1">
          <SubmitButton
            name={INTENT}
            value={RESEND}
            variant="quiet"
            blocked={wait > 0}
            pendingLabel="Sending…"
          >
            Send a new code
          </SubmitButton>
          <p
            role="status"
            className={`min-h-lh text-center text-small ${resent.error ? "font-bold text-danger" : "text-muted"}`}
          >
            {resent.error ?? resent.notice ?? ""}
          </p>
          {/* Not a live region: it changes every second. */}
          <p className="min-h-lh text-small text-muted">{cooldownText(wait)}</p>
        </div>
      </form>
    </AuthCard>
  );
}

/** The latest answer to "Send a new code", kept while later answers are about the code. */
function useLastResend(state: FormState): FormState {
  const [last, setLast] = useState<FormState>(INITIAL);
  // Adjusting state while rendering (react.dev, "storing information from previous renders").
  if (state.resent && state !== last) setLast(state);
  return state.resent ? state : last;
}

/**
 * The code was right, so the account exists, but signing straight in was refused for now (a
 * busy server, a rate limit). Sign-in gets the address through this tab, not the URL.
 */
function VerifiedPanel({ email }: { email: string }): ReactNode {
  const done = useRef<HTMLParagraphElement>(null);
  useEffect(() => done.current?.focus(), []);
  return (
    <AuthCard className="flex flex-col gap-4">
      <p
        ref={done}
        tabIndex={-1}
        role="status"
        className="rounded-control bg-good-soft p-4 text-ink focus:outline-none"
      >
        Email verified. Sign in to continue.
      </p>
      <Link
        href="/sign-in?verified=1"
        onClick={() => handEmail(window.sessionStorage, "sign-in", email)}
        className="press flex min-h-12 items-center justify-center rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-105"
      >
        Sign in
      </Link>
    </AuthCard>
  );
}
