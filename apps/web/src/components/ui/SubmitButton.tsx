"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { isOwnSubmit } from "@/components/ui/submit-pending";

type Variant = "primary" | "secondary" | "quiet" | "danger";

const STYLES: Record<Variant, string> = {
  primary:
    "press bg-accent text-on-accent font-bold shadow-[0_2px_0_rgba(0,0,0,0.12)] hover:brightness-105",
  secondary: "press bg-surface text-accent font-bold ring-1 ring-line hover:ring-accent/40",
  danger: "press bg-danger text-surface font-bold hover:brightness-110",
  quiet: "transition text-accent underline-offset-4 hover:underline",
};

interface SubmitButtonProps {
  children: ReactNode;
  pendingLabel: string;
  variant?: Variant;
  name?: string;
  value?: string;
  className?: string;
  /** Not available yet (e.g. a resend's short wait): refuses presses, explained next to it. */
  blocked?: boolean;
  /**
   * This button's own action, when its form holds more than one: it then says it is busy only
   * while that action runs. Give every button in such a form its own.
   */
  formAction?: (data: FormData) => void;
}

/** A form's submit button that announces progress and prevents double submits. */
export function SubmitButton({
  children,
  pendingLabel,
  variant = "primary",
  name,
  value,
  className = "",
  blocked = false,
  formAction,
}: SubmitButtonProps): ReactNode {
  const status = useFormStatus();
  const pending = isOwnSubmit(
    status,
    formAction,
    name !== undefined && value !== undefined ? { name, value } : undefined,
  );
  return (
    <button
      type="submit"
      name={name}
      value={value}
      formAction={formAction}
      aria-disabled={pending || blocked}
      onClick={(event) => {
        if (pending || blocked) event.preventDefault();
      }}
      className={`min-h-12 rounded-control px-5 text-base ${STYLES[variant]} ${
        pending ? "cursor-progress opacity-75" : blocked ? "cursor-not-allowed opacity-75" : ""
      } ${className}`}
    >
      <span aria-live="polite">{pending ? pendingLabel : children}</span>
    </button>
  );
}
