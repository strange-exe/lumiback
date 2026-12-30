import type { InputHTMLAttributes, ReactNode, Ref } from "react";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  name: string;
  hint?: string;
  /** What's wrong with this field: marks it invalid and shows the message under it. */
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
}

/** The ids an input points aria-describedby at: its hint, then its error. */
export function describedBy(...ids: (string | undefined)[]): string | undefined {
  return ids.filter(Boolean).join(" ") || undefined;
}

/** A field's error under the input, in words (never colour alone). */
export function FieldError({ id, message }: { id: string; message: string }): ReactNode {
  return (
    <p id={id} className="text-small font-bold text-danger">
      {message}
    </p>
  );
}

/** Labelled input; the label is always visible (placeholders are examples, not labels). */
export function Field({
  label,
  name,
  hint,
  error,
  id,
  className = "",
  ...input
}: FieldProps): ReactNode {
  const inputId = id ?? `field-${name}`;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-small font-bold text-ink">
        {label}
      </label>
      <input
        id={inputId}
        name={name}
        aria-describedby={describedBy(hintId, errorId)}
        aria-invalid={error ? true : undefined}
        className={`min-h-12 rounded-control border bg-surface px-4 text-body text-ink placeholder:text-muted/70 focus:border-focus focus:outline-none ${
          error ? "border-danger" : "border-line"
        } ${className}`}
        {...input}
      />
      {hint && (
        <p id={hintId} className="text-small text-muted">
          {hint}
        </p>
      )}
      {errorId && error && <FieldError id={errorId} message={error} />}
    </div>
  );
}

/**
 * The account a new or changed password belongs to, for password managers, on forms that show
 * no username field (Chromium's "Create Amazing Password Forms": include it as a hidden input).
 * An email input with autocomplete="username", not type="hidden", so it is read as the
 * username; no name, so the form's request is unchanged; `hidden`, so it is never focused.
 */
export function AccountUsername({ email }: { email: string }): ReactNode {
  return (
    <input
      type="email"
      autoComplete="username"
      value={email}
      readOnly
      hidden
      data-testid="account-username"
    />
  );
}

/** Form-level error, announced to screen readers when it appears. */
export function FormError({ message }: { message: string | null }): ReactNode {
  return (
    <p role="alert" className="min-h-lh text-small font-bold text-danger empty:min-h-0">
      {message ?? ""}
    </p>
  );
}
