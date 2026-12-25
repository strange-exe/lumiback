import type { Outing } from "@/lib/types";

/** "Shopping!" -> "Shopping.": one trailing . ! or ? is dropped before the full stop is added. */
export function sentence(text: string): string {
  return `${text.trim().replace(/[.!?]$/, "")}.`;
}

/**
 * A failed load's line: the error, then what appears once it loads. API errors often have no
 * ending ("Not found"), so one full stop is added when the error has none; its own . ! or ? stays.
 */
export function loadFailedText(message: string | null, after: string): string {
  const said = message?.trim() || "Something went wrong";
  return `${/[.!?]$/.test(said) ? said : `${said}.`} ${after}`;
}

/**
 * How a trip was recorded. Only a trip scanned at the gate both ways is fully verified; a gate
 * tap-out with a self-reported return says just that. A return the hostel office recorded, or
 * one nobody recorded (closed when they tapped out again on a later day), says so whatever the
 * way out was.
 */
export function viaLabel(outing: Pick<Outing, "out_via" | "in_via">): {
  label: string;
  verified: boolean;
} {
  const back = inViaLabel(outing.in_via);
  if (back) return { label: back, verified: false };
  if (outing.out_via !== "gate") return { label: "Self-reported", verified: false };
  if (outing.in_via === "gate") return { label: "Verified at gate", verified: true };
  return { label: "Out verified at gate", verified: true };
}

/** How they left, on its own: scanned at a gate (named when known) or self-reported. */
export function outViaLabel(via: Outing["out_via"], gate?: string | null): string {
  if (via !== "gate") return "Self-reported";
  return gate ? `Verified at ${gate}` : "Verified at gate";
}

/** How the return was recorded, when it says more than the time: by the office, or never. */
export function inViaLabel(via: Outing["in_via"] | undefined): string | null {
  if (via === "staff") return "Recorded by the office";
  if (via === "unrecorded") return "Return time not recorded";
  return null;
}
