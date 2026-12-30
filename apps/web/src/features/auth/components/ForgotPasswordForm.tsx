"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { AuthCard } from "@/components/ui/AuthShell";
import { Field, FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useFocusInvalid } from "@/components/ui/use-focus-invalid";
import { requestPasswordReset, resendPasswordReset } from "@/features/auth/actions";
import { cooldownText } from "@/features/auth/resend-cooldown";
import { linkSentText, takeResetEmail } from "@/features/auth/reset-request";
import { useResendCooldown } from "@/features/auth/use-resend-cooldown";
import { formLevelError } from "@/lib/field-errors";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

const LINK =
  "flex min-h-12 items-center self-center text-small font-bold text-accent underline-offset-4 hover:underline";

/**
 * Forgot password, start to "Check your email", on one page. The address a link went to stays
 * in the form state, never in the URL. "Use a different email" starts a fresh round.
 */
export function ForgotPasswordFlow(): ReactNode {
  const [round, setRound] = useState(0);
  return <Round key={round} onRestart={() => setRound((r) => r + 1)} />;
}

function Round({ onRestart }: { onRestart: () => void }): ReactNode {
  const [state, action] = useActionState(requestPasswordReset, INITIAL);
  const heading = useRef<HTMLHeadingElement>(null);
  const sentTo = state.sentTo ?? null;
  useEffect(() => {
    if (sentTo) heading.current?.focus(); // the page changed under the button: say where we are
  }, [sentTo]);

  return (
    <section aria-labelledby="reset-heading" className="flex flex-col gap-6">
      <div>
        <h1
          id="reset-heading"
          ref={heading}
          tabIndex={-1}
          className="font-display text-title text-ink focus:outline-none"
        >
          {sentTo ? "Check your email" : "Reset your password"}
        </h1>
        <p className="mt-2 break-words text-muted">
          {sentTo
            ? linkSentText(sentTo)
            : "Enter your university email. If it has a Lumiback account, we'll email you a link to choose a new password."}
        </p>
      </div>
      <AuthCard>
        {sentTo ? (
          <LinkSentPanel email={sentTo} onRestart={onRestart} />
        ) : (
          <RequestResetForm state={state} action={action} />
        )}
      </AuthCard>
    </section>
  );
}

function RequestResetForm({
  state,
  action,
}: {
  state: FormState;
  action: (form: FormData) => void;
}): ReactNode {
  const form = useRef<HTMLFormElement>(null);
  useFocusInvalid(form, state.fieldErrors);
  useEffect(() => {
    // From the sign-in lockout or Change password: the email, handed over in this tab (read once).
    const input = form.current?.elements.namedItem("email");
    const handed = takeResetEmail(window.sessionStorage);
    if (handed && input instanceof HTMLInputElement && !input.value) input.value = handed;
  }, []);
  return (
    <form ref={form} action={action} className="flex flex-col gap-4" noValidate>
      <Field
        label="University email"
        name="email"
        type="email"
        autoComplete="username"
        inputMode="email"
        placeholder="student_id@geu.ac.in"
        defaultValue={state.fields?.email}
        error={state.fieldErrors?.email}
        required
      />
      <FormError message={formLevelError(state, ["email"])} />
      <SubmitButton pendingLabel="Sending…">Send link</SubmitButton>
      <Link href="/sign-in" className={LINK}>
        Back to sign in
      </Link>
    </form>
  );
}

/**
 * After the request: nothing to type here. The emailed link opens /set-password, where the new
 * password is chosen. Offers a new link (which replaces the old one) or a different email.
 */
function LinkSentPanel({ email, onRestart }: { email: string; onRestart: () => void }): ReactNode {
  const [resent, resend] = useActionState(resendPasswordReset, INITIAL);
  const wait = useResendCooldown(resent, INITIAL);
  return (
    <div className="flex flex-col gap-4">
      <form action={resend} className="flex flex-col gap-1">
        <input type="hidden" name="email" value={email} />
        <SubmitButton variant="secondary" pendingLabel="Sending…" blocked={wait > 0}>
          Send a new link
        </SubmitButton>
        <p
          role="status"
          className={`min-h-lh text-small ${resent.error ? "font-bold text-danger" : "text-muted"}`}
        >
          {resent.error ?? resent.notice ?? ""}
        </p>
        {/* Not a live region: it changes every second. */}
        <p className="min-h-lh text-small text-muted">{cooldownText(wait)}</p>
      </form>
      <button type="button" onClick={onRestart} className={LINK}>
        Use a different email
      </button>
      <Link href="/sign-in" className={LINK}>
        Back to sign in
      </Link>
    </div>
  );
}
