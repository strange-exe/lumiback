"use client";

import { CaretRight } from "@phosphor-icons/react";
import { useActionState, useState, type ReactNode } from "react";

import { Field, FormError } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { saveSettings } from "@/features/admin/actions";
import { TIMING_FIELDS } from "@/features/admin/alerts";
import type { CampusSettings, FormState } from "@/lib/types";

const EMPTY: FormState = { error: null };

export function SettingsForm({ current }: { current: CampusSettings }): ReactNode {
  const [state, action] = useActionState(saveSettings, EMPTY);
  const [quiet, setQuiet] = useState(Boolean(current.kiosk_quiet_from));
  return (
    <form
      action={action}
      className="flex flex-col gap-6 rounded-sheet border border-line bg-surface p-4 sm:p-6"
    >
      <Field
        label="Keep campus records for (days)"
        name="retention"
        type="number"
        min={7}
        max={730}
        required
        defaultValue={state.fields?.retention ?? String(current.scan_retention_days)}
        hint="Gate scans, outing requests, handled late escalations, and records of who viewed a shared location are deleted automatically after this. Open escalations stay until handled. Trips in the register are kept until the student deletes their account."
      />
      <fieldset className="flex flex-col gap-4 border-t border-line pt-6">
        <legend className="float-left mb-1 w-full font-bold text-ink">Kiosk quiet hours</legend>
        <label className="clear-left flex min-h-12 cursor-pointer items-center gap-4 text-ink">
          <input
            type="checkbox"
            name="quiet"
            // Uncontrolled: React resets the form after the action, back to this default, so
            // the box and the times it shows can't disagree.
            defaultChecked={quiet}
            onChange={(event) => setQuiet(event.target.checked)}
            aria-describedby="quiet-hint"
            className="size-5 accent-[var(--accent-text)]"
          />
          Switch gate kiosks off at night
        </label>
        {/* The explanation shows with the times, so the closed section stays short and Save
            stays in a phone's first screen. */}
        <div hidden={!quiet} className="grid gap-4 sm:grid-cols-2">
          <p id="quiet-hint" className="text-small text-muted sm:col-span-2">
            During these hours gate tablets show when they open instead of a code, so nobody scans
            at a gate. Students tap in or out from the app or website instead, under the usual
            outing rules. Times are IST and can run past midnight.
          </p>
          <Field
            label="Off from"
            name="quiet_from"
            type="time"
            required={quiet}
            disabled={!quiet}
            defaultValue={state.fields?.quiet_from ?? current.kiosk_quiet_from ?? "23:00"}
          />
          <Field
            label="Back on at"
            name="quiet_until"
            type="time"
            required={quiet}
            disabled={!quiet}
            defaultValue={state.fields?.quiet_until ?? current.kiosk_quiet_until ?? "05:00"}
          />
        </div>
      </fieldset>
      {/* Only when the API answers it: an older one would ignore it, and a PUT without it keeps
          the value. */}
      {current.leave_enabled !== undefined ? (
        <fieldset className="flex flex-col gap-2 border-t border-line pt-6">
          <legend className="float-left mb-1 w-full font-bold text-ink">Home leave</legend>
          <input type="hidden" name="leave_field" value="1" />
          {/* As loaded: only a change made here is sent (leave-switch.ts). */}
          <input type="hidden" name="leave_was" value={current.leave_enabled ? "1" : "0"} />
          <label className="clear-left flex min-h-12 cursor-pointer items-center gap-4 text-ink">
            <input
              type="checkbox"
              name="leave"
              defaultChecked={
                state.fields?.leave !== undefined
                  ? state.fields.leave === "on"
                  : current.leave_enabled
              }
              aria-describedby="leave-hint"
              className="size-5 accent-[var(--accent-text)]"
            />
            Let students book home leave
          </label>
          <p id="leave-hint" className="text-small text-muted">
            1 to 15 nights, approved by wardens on the Leave page. Off stops new bookings. Leave
            already booked or waiting stays until it ends.
          </p>
        </fieldset>
      ) : null}
      {/* Closed by default (rarely changed), so Save stays in the first screen. Opens itself
          when the browser refuses a value in it (the same 5 to 240 the API checks), so the
          message can point at the field. */}
      <details
        className="group border-t border-line pt-4"
        onInvalidCapture={(event) => {
          event.currentTarget.open = true;
        }}
      >
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 font-bold text-ink">
          <CaretRight
            size={16}
            weight="bold"
            aria-hidden="true"
            className="transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          Follow-up timings
        </summary>
        <p className="mt-2 text-small text-muted">
          When to nudge someone about a request nobody has decided, and about a late student nobody
          in the office has taken on. Whole minutes, from 5 to 240.
        </p>
        <div className="mt-4 grid gap-4">
          {TIMING_FIELDS.map((timing) => (
            <Field
              key={timing.name}
              label={timing.label}
              name={timing.name}
              type="number"
              inputMode="numeric"
              min={5}
              max={240}
              step={1}
              required
              hint={timing.hint}
              defaultValue={
                state.fields?.[timing.name] ?? String(current[timing.name] ?? timing.fallback)
              }
            />
          ))}
        </div>
      </details>
      <FormError message={state.error} />
      {/* Sticks to the bottom of the screen while the form scrolls, so Save is always in reach on
          a phone (the form outgrew one screen with Home leave); globals.css keeps focused fields
          clear of it (data-sticky-save). */}
      <div
        data-sticky-save
        className="sticky bottom-0 z-10 flex flex-wrap items-center gap-4 -mx-4 border-t border-line bg-surface px-4 py-2 sm:-mx-6 sm:px-6"
      >
        <SubmitButton pendingLabel="Saving…">Save settings</SubmitButton>
        <p aria-live="polite" className="text-small text-good">
          {state.notice ?? ""}
        </p>
      </div>
    </form>
  );
}
