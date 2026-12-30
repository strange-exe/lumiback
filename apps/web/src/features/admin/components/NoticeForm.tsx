"use client";

import { useActionState, useCallback, useEffect, useId, useRef, type ReactNode } from "react";

import { FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { sendNotice } from "@/features/admin/alert-actions";
import { MAX_SHORT_TEXT } from "@/features/admin/alerts";
import { formContent, keyFor, REQUEST_KEY_FIELD, type HeldKey } from "@/lib/request-key";
import type { FormState } from "@/lib/types";

const EMPTY: FormState = { error: null };

/**
 * "Message students who are out": a short urgent message to the students out now (a
 * notification in the app, or an email; POST /admin/notices, the hostel board is separate), or a
 * recall asking them to come back now. The hostel choice shows only to someone with more than
 * one hostel; the API keeps it to the sender's own.
 */
export function NoticeForm({ hostels }: { hostels: { id: string; name: string }[] }): ReactNode {
  // The server action itself is the form's action, so the form still sends before the page's
  // scripts load (then without a key, as before). Once they have, a hidden field carries one
  // id per notice, kept while the content is unchanged and until it is sent: a retry after a
  // lost answer notifies the students once, and turning on Recall or editing makes it a new
  // notice (lib/request-key.ts).
  const [state, action] = useActionState(sendNotice, EMPTY);
  const formRef = useRef<HTMLFormElement>(null);
  const keyField = useRef<HTMLInputElement>(null);
  const held = useRef<HeldKey | null>(null);
  const refreshKey = useCallback((): void => {
    const form = formRef.current;
    if (form === null || keyField.current === null) return;
    held.current = keyFor(held.current, formContent(new FormData(form)));
    keyField.current.value = held.current?.key ?? "";
  }, []);
  useEffect(() => {
    if (state.notice) held.current = null; // sent: the next notice is a new one
    refreshKey();
  }, [state, refreshKey]);
  const id = useId();
  const input =
    "min-h-12 rounded-control border border-line bg-page px-4 text-ink focus:border-focus focus:outline-none";
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex flex-col gap-4 rounded-sheet border border-line bg-surface p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-heading`} className="font-display text-subtitle text-ink">
          Message students who are out
        </h2>
        <p className="text-small text-muted">
          Urgent: a notification now (or email). For things every student should see, post to the
          hostel board. It is recorded in the audit log.
        </p>
      </div>
      <form ref={formRef} action={action} onChange={refreshKey} className="flex flex-col gap-4">
        <input ref={keyField} type="hidden" name={REQUEST_KEY_FIELD} defaultValue="" />
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-message`} className="text-small font-bold text-ink">
            Message
          </label>
          <input
            id={`${id}-message`}
            name="message"
            required
            maxLength={MAX_SHORT_TEXT}
            defaultValue={state.fields?.message}
            placeholder="Heavy rain near Clock Tower. Take a cab back."
            aria-describedby={`${id}-message-hint`}
            className={input}
          />
          <p id={`${id}-message-hint`} className="text-small text-muted">
            One line, up to {MAX_SHORT_TEXT} characters.
          </p>
        </div>
        {hostels.length > 1 ? (
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-hostel`} className="text-small font-bold text-ink">
              Send to
            </label>
            <select
              id={`${id}-hostel`}
              name="hostel_id"
              defaultValue={state.fields?.hostel_id ?? ""}
              className={`${input} px-4`}
            >
              <option value="">All my hostels</option>
              {hostels.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <label className="flex min-h-12 cursor-pointer items-center gap-4 text-ink">
          <input
            type="checkbox"
            name="recall"
            defaultChecked={state.fields?.recall === "on"}
            className="size-5 accent-[var(--accent-text)]"
          />
          Ask them to come back now
        </label>
        <FormError message={state.error} />
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton pendingLabel="Sending…">Send message</SubmitButton>
          <p aria-live="polite" className="text-small font-bold text-ink empty:hidden">
            {state.notice ?? ""}
          </p>
        </div>
      </form>
    </section>
  );
}
