"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useFocusInvalid } from "@/components/ui/use-focus-invalid";
import { signIn } from "@/features/auth/actions";
import { handEmail, takeEmail } from "@/features/auth/email-handoff";
import { rememberResetEmail } from "@/features/auth/reset-request";
import { formLevelError } from "@/lib/field-errors";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

/** The API's answer to the 5th wrong password in a row for one email. */
export const LOGIN_LOCKED = "login_locked";

/** An L3 sheet (globals.css .glass-sheet): its fill, edge and blurred tint backdrop. */
const DIALOG =
  "glass-sheet m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-sheet p-4 text-left text-ink sm:p-6";

/**
 * Shown once sign-in is paused for this email: a password reset (a link by email) lets the
 * student in now, and the reset also lifts the pause.
 */
function LockedDialog({ state }: { state: FormState }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    if (state.code === LOGIN_LOCKED && !dialog.current?.open) dialog.current?.showModal();
  }, [state]);
  const email = state.fields?.email;
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-testid="login-locked"
      className={DIALOG}
    >
      <div className="flex flex-col gap-4">
        <h2 id={titleId} className="font-display text-headline text-ink">
          Forgot your password?
        </h2>
        <p id={bodyId} className="text-muted">
          That&apos;s 5 wrong passwords in a row, so sign-in for this email is paused for up to 15
          minutes. Reset your password with a link we email you to sign in now.
        </p>
        <div className="flex flex-col-reverse gap-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="min-h-12 rounded-control px-6 font-bold text-accent ring-1 ring-line hover:bg-accent-soft"
          >
            Not now
          </button>
          <Link
            href="/forgot-password"
            // The email goes to the reset page through this tab's storage, not the URL.
            onClick={() => email && rememberResetEmail(window.sessionStorage, email)}
            autoFocus
            className="press inline-flex min-h-12 items-center justify-center rounded-control bg-accent px-6 text-body font-bold text-on-accent shadow-[0_2px_0_rgba(0,0,0,0.12)] hover:brightness-105"
          >
            Reset password
          </Link>
        </div>
      </div>
    </dialog>
  );
}

/** `next`: the page to return to after signing in (already checked by safeNext). */
export function SignInForm({ next }: { next?: string | null }): ReactNode {
  const [state, action] = useActionState(signIn, INITIAL);
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const invalid = state.fieldErrors;
  useFocusInvalid(form, invalid);
  useEffect(() => {
    // A password just set or an email just verified: its address, handed over in this tab.
    const input = form.current?.elements.namedItem("email");
    const handed = takeEmail(window.sessionStorage, "sign-in");
    if (handed && input instanceof HTMLInputElement && !input.value) input.value = handed;
  }, []);
  useEffect(() => {
    // The address still waits for its code: on to /verify, with the address in this tab.
    if (!state.unverified) return;
    handEmail(window.sessionStorage, "verify", state.unverified);
    router.push("/verify");
  }, [state, router]);
  return (
    <form ref={form} action={action} className="flex flex-col gap-4" noValidate>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {/* "username", not "email": the password manager's account for this password. */}
      <Field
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
      <PasswordField
        label="Password"
        name="password"
        autoComplete="current-password"
        error={invalid?.password}
        required
      />
      <Link
        href="/forgot-password"
        className="-mt-2 flex min-h-12 items-center self-end text-small font-bold text-accent underline-offset-4 hover:underline"
      >
        Forgot password?
      </Link>
      <FormError message={formLevelError(state, ["email", "password"])} />
      {state.unverified && (
        // Shown for the moment before /verify opens (or if scripts are off).
        <p role="status" className="text-small text-ink">
          This email isn&apos;t verified yet.{" "}
          <Link href="/verify" className="font-bold text-accent underline-offset-4 hover:underline">
            Enter your code
          </Link>
        </p>
      )}
      <SubmitButton pendingLabel="Signing in…">Sign in</SubmitButton>
      <p className="text-center text-small text-muted">
        New here?{" "}
        <Link href="/register" className="font-bold text-accent underline-offset-4 hover:underline">
          Create your account
        </Link>
      </p>
      <LockedDialog state={state} />
    </form>
  );
}
