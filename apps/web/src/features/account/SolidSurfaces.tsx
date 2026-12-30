"use client";

import { useActionState, type ReactNode } from "react";

import { SubmitButton } from "@/components/ui/SubmitButton";
import { saveSolid } from "@/features/account/theme-actions";
import type { FormState } from "@/lib/types";

const INITIAL: FormState = { error: null };
/** "Saving" and an ellipsis (built from its code point: this file stays ASCII). */
const SAVING = `Saving${String.fromCodePoint(0x2026)}`;

/**
 * Solid surfaces for this browser (redesign.md 2.5, Q5): see-through panels, bars and dialogs
 * turn solid, as when a device asks for less transparency. Android has no setting that asks, so
 * this switch stands in for it. Works without JavaScript: the form posts to the action.
 */
export function SolidSurfaces({ current }: { current: boolean }): ReactNode {
  const [state, action] = useActionState(saveSolid, INITIAL);
  return (
    <section aria-labelledby="solid-heading" className="flex flex-col gap-4">
      <h2 id="solid-heading" className="font-display text-headline text-ink">
        Solid surfaces
      </h2>
      {/* The L1 card (redesign.md section 3): the switch may not sit on the ambient light. */}
      <form action={action} className="glass-pane flex flex-col gap-4 rounded-sheet p-4 sm:p-6">
        <label className="flex min-h-12 cursor-pointer items-center gap-4">
          <input
            type="checkbox"
            role="switch"
            name="solid"
            value="on"
            defaultChecked={current}
            aria-labelledby="solid-label"
            aria-describedby="solid-hint"
            className="size-5 shrink-0 accent-[var(--accent)]"
          />
          <span className="flex min-w-0 flex-col gap-1">
            {/* The switch's name is this title alone; the hint below is its description. */}
            <span id="solid-label" className="font-bold text-ink">
              Use solid surfaces
            </span>
            <span id="solid-hint" className="text-small text-muted">
              Panels and bars stop letting the page show through, which can be easier to read. Saved
              on this browser only.
            </span>
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton variant="secondary" pendingLabel={SAVING}>
            Save
          </SubmitButton>
          <p aria-live="polite" className="text-small">
            {state.error ? (
              <span className="font-bold text-danger">{state.error}</span>
            ) : (
              <span className="text-good">{state.notice ?? ""}</span>
            )}
          </p>
        </div>
      </form>
    </section>
  );
}
