"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { requestPasswordReset, resendPasswordReset } from "@/features/auth/actions";
import { cooldownText } from "@/features/auth/resend-cooldown";
import { useResendCooldown } from "@/features/auth/use-resend-cooldown";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

export function RequestResetForm({ email }: { email?: string }): ReactNode {
  const [state, action] = useActionState(requestPasswordReset, INITIAL);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <Field
        label="University email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        placeholder="student_id@geu.ac.in"
        defaultValue={state.fields?.email ?? email}
        required
      />
      <FormError message={state.error} />
      <SubmitButton pendingLabel="Sending…">Send link</SubmitButton>
      <Link
        href="/sign-in"
        className="self-center text-sm font-bold text-accent underline-offset-4 hover:underline"
      >
        Back to sign in
      </Link>
    </form>
  );
}

/**
 * After the request: nothing to type here. The emailed link opens /set-password, where the new
 * password is chosen. Offers a new link (which replaces the old one) or a different email.
 */
export function LinkSentPanel({ email }: { email: string }): ReactNode {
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
          className={`min-h-5 text-sm ${resent.error ? "font-bold text-danger" : "text-muted"}`}
        >
          {resent.error ?? resent.notice ?? ""}
        </p>
        {/* Not a live region: it changes every second. */}
        <p className="min-h-5 text-sm text-muted">{cooldownText(wait)}</p>
      </form>
      <Link
        href="/forgot-password"
        className="flex min-h-11 items-center self-center text-sm font-bold text-accent underline-offset-4 hover:underline"
      >
        Use a different email
      </Link>
      <Link
        href="/sign-in"
        className="flex min-h-11 items-center self-center text-sm font-bold text-accent underline-offset-4 hover:underline"
      >
        Back to sign in
      </Link>
    </div>
  );
}
