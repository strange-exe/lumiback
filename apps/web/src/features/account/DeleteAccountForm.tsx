"use client";

import { CaretDown } from "@phosphor-icons/react";
import { useActionState, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { deleteAccount } from "@/features/auth/actions";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };

/** Tucked behind a disclosure: a destructive action should take a deliberate step to reach. */
export function DeleteAccountForm(): ReactNode {
  const [state, action] = useActionState(deleteAccount, INITIAL);
  return (
    // The L1 card (redesign.md section 3): its summary is danger text and it holds a form.
    <details className="glass-pane group rounded-sheet">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-4 font-bold text-danger sm:px-6">
        Delete account
        <CaretDown
          size={18}
          weight="bold"
          aria-hidden="true"
          className="text-muted transition-transform group-open:rotate-180"
        />
      </summary>
      <form
        action={action}
        className="flex flex-col gap-4 border-t border-line px-4 pb-4 pt-4 sm:px-6 sm:pb-6"
      >
        <p className="text-body text-ink">
          This erases your account, shares and everything tied to them, right away. Anyone following
          you loses access. It can&apos;t be undone. The hostel keeps your outing records, with your
          name and roll number, for its retention period (180 days by default), then deletes them.
          You can&apos;t delete your account while you&apos;re out or a late follow-up is open.
        </p>
        <PasswordField label="Password" name="password" autoComplete="current-password" required />
        <Field
          label='Type "delete" to confirm'
          name="confirm"
          defaultValue={state.fields?.confirm}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
        <FormError message={state.error} />
        <SubmitButton variant="danger" pendingLabel="Deleting…">
          Delete my account
        </SubmitButton>
      </form>
    </details>
  );
}
