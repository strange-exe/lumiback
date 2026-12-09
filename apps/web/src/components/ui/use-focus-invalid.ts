"use client";

import { useEffect, type RefObject } from "react";

/**
 * After a refused submit, focus the first field the refusal names, so its label, "invalid" and
 * the message under it are read out together (the form's own error line stays empty then).
 */
export function useFocusInvalid(
  form: RefObject<HTMLFormElement | null>,
  fieldErrors: Record<string, string> | undefined,
): void {
  useEffect(() => {
    const first = fieldErrors ? Object.keys(fieldErrors)[0] : undefined;
    if (!first) return;
    const input = form.current?.elements.namedItem(first);
    if (input instanceof HTMLElement) input.focus();
  }, [form, fieldErrors]);
}
