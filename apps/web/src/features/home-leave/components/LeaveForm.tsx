"use client";

import { useActionState, useCallback, useEffect, useId, useRef, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { bookLeave } from "@/features/home-leave/actions";
import { MAX_NIGHTS, nightsText, startBounds } from "@/features/home-leave/limits";
import { formContent, keyFor, REQUEST_KEY_FIELD, type HeldKey } from "@/lib/request-key";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };
const NIGHTS = Array.from({ length: MAX_NIGHTS }, (_, i) => i + 1);
const SENDING = `Sending${String.fromCodePoint(0x2026)}`;

/**
 * Booking home leave: the day they leave (today up to 30 days ahead), how many nights (1 to
 * 15), where, why (optional), and that a parent or guardian knows. The server checks it all
 * again. A hidden key per booking makes a retry after a lost answer book once.
 */
export function LeaveForm({ today }: { today: string }): ReactNode {
  const [state, action] = useActionState(bookLeave, INITIAL);
  const id = useId();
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
    if (state.notice) held.current = null; // booked: another booking is a new one
    refreshKey();
  }, [state, refreshKey]);
  const { min, max } = startBounds(today);
  const value = (name: string, fallback = ""): string => state.fields?.[name] ?? fallback;
  return (
    <form ref={formRef} action={action} onChange={refreshKey} className="flex flex-col gap-4">
      <input ref={keyField} type="hidden" name={REQUEST_KEY_FIELD} defaultValue="" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id={`${id}-start`}
          label="Leaving on"
          name="start"
          type="date"
          min={min}
          max={max}
          required
          defaultValue={value("start", today)}
          hint="Today, or up to 30 days ahead."
        />
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-nights`} className="text-small font-bold text-ink">
            Nights away
          </label>
          <select
            id={`${id}-nights`}
            name="nights"
            required
            defaultValue={value("nights", "2")}
            className="min-h-12 rounded-control border border-line bg-surface px-4 text-body text-ink focus:border-focus focus:outline-none"
          >
            {NIGHTS.map((n) => (
              <option key={n} value={String(n)}>
                {nightsText(n)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Field
        id={`${id}-destination`}
        label="Going to"
        name="destination"
        required
        maxLength={100}
        placeholder="Home, Lucknow"
        defaultValue={value("destination")}
      />
      <Field
        id={`${id}-reason`}
        label="Reason (optional)"
        name="reason"
        maxLength={200}
        placeholder="Diwali with family"
        defaultValue={value("reason")}
      />
      <label className="flex min-h-12 cursor-pointer items-center gap-4 text-ink">
        <input
          type="checkbox"
          name="parent_knows"
          required
          defaultChecked={value("parent_knows") === "on"}
          className="size-5 shrink-0 accent-[var(--accent-text)]"
        />
        My parent or guardian knows I&apos;m going home
      </label>
      <FormError message={state.error} />
      <SubmitButton pendingLabel={SENDING}>Send for approval</SubmitButton>
    </form>
  );
}
