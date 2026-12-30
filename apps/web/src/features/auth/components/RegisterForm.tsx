"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { AuthCard } from "@/components/ui/AuthShell";
import { Field, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useFocusInvalid } from "@/components/ui/use-focus-invalid";
import { register } from "@/features/auth/actions";
import { handEmail } from "@/features/auth/email-handoff";
import { formLevelError } from "@/lib/field-errors";
import { VERIFY_HEADING, VerifyHeading } from "@/features/auth/components/VerifyHeading";
import { VerifyForm } from "@/features/auth/components/VerifyForm";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

/**
 * Sign-up, then the code on the same page: the password just typed stays in memory (React
 * state, never storage, a URL or the page) to go with the code, so the account is created only
 * with the password of the person entering it. The address bar moves to /verify, so a reload
 * lands on the standalone page, which asks for the password (the email goes there through this
 * tab's storage, not the URL).
 */
export function RegisterForm(): ReactNode {
  const [state, action] = useActionState(register, INITIAL);
  // The password of the last submit (set as it is sent; used only once it succeeds).
  const [password, setPassword] = useState<string | null>(null);
  // The sign-up left with "Sign up again": back to the filled-in form.
  const [left, setLeft] = useState<FormState | null>(null);
  const verifying = state.registered && state !== left ? state.registered : null;

  useEffect(() => {
    if (!verifying) return;
    // A reload lands on /verify, which reads the address from this tab (never the URL).
    handEmail(window.sessionStorage, "verify", verifying);
    window.history.replaceState(null, "", "/verify");
    document.getElementById(VERIFY_HEADING)?.focus(); // the page changed under the button
  }, [verifying]);

  if (verifying) {
    return (
      <>
        <VerifyHeading email={verifying} />
        <VerifyForm
          email={verifying}
          password={password}
          onSignUpAgain={() => {
            setLeft(state);
            window.history.replaceState(null, "", "/register");
          }}
        />
      </>
    );
  }
  return (
    <>
      <div>
        <h1 className="font-display text-title text-ink">Create your account</h1>
        <p className="mt-2 text-body text-muted">
          Sign up with your university email. We&apos;ll send a code to confirm it.
        </p>
      </div>
      <AuthCard>
        <SignUpFields state={state} action={action} onSend={setPassword} />
      </AuthCard>
    </>
  );
}

function SignUpFields({
  state,
  action,
  onSend,
}: {
  state: FormState;
  action: (form: FormData) => void;
  onSend: (password: string | null) => void;
}): ReactNode {
  const form = useRef<HTMLFormElement>(null);
  const invalid = state.fieldErrors;
  useFocusInvalid(form, invalid);
  return (
    <form
      ref={form}
      action={action}
      onSubmit={(event) => {
        const typed = new FormData(event.currentTarget).get("password");
        onSend(typeof typed === "string" ? typed : null);
      }}
      className="flex flex-col gap-4"
      noValidate
    >
      <Field
        label="Full name"
        name="name"
        autoComplete="name"
        placeholder="Abhinesh Gangwar"
        defaultValue={state.fields?.name}
        maxLength={100}
        error={invalid?.name}
        required
      />
      {/* "username", not "email": password managers save the new password under this. */}
      <Field
        label="University email"
        name="email"
        type="email"
        autoComplete="username"
        inputMode="email"
        placeholder="student_id@geu.ac.in"
        defaultValue={state.fields?.email}
        hint="We'll send a 6-digit code to confirm it's yours."
        error={invalid?.email}
        required
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete="new-password"
        hint="At least 10 characters. Avoid your name or email."
        error={invalid?.password}
        required
      />
      <Field
        label="Roll number (optional)"
        name="roll_no"
        inputMode="numeric"
        defaultValue={state.fields?.roll_no}
        maxLength={32}
        error={invalid?.roll_no}
      />
      <FormError message={formLevelError(state, ["name", "email", "password", "roll_no"])} />
      <SubmitButton pendingLabel="Creating account…">Create account</SubmitButton>
      <p className="text-center text-small text-muted">
        By creating an account you agree to how we handle your data, described in our{" "}
        <Link href="/privacy" className="font-bold text-accent underline-offset-4 hover:underline">
          privacy notice
        </Link>
        .
      </p>
      <p className="text-center text-small text-muted">
        Already registered?{" "}
        <Link href="/sign-in" className="font-bold text-accent underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
