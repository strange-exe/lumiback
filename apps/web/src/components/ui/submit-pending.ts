/** What `useFormStatus` reports that matters here. Pure, so it runs under `node --test`. */
export interface SubmitStatus {
  pending: boolean;
  /** The action being run: the pressed button's `formAction`, or else the form's `action`. */
  action: unknown;
  /** The data being sent, the pressed button's name and value included. */
  data?: FormData | null;
}

/** A button's own name and value, sent with the form when it is the one pressed. */
export interface ButtonIdentity {
  name: string;
  value: string;
}

/**
 * Whether this button's submit is the one in progress.
 * - With its own `formAction`: only while that action runs, so two actions can share a form.
 * - With a name and value (one action, told apart by the button pressed): only while the data
 *   being sent carries them.
 * - Otherwise: whenever its form is busy.
 */
export function isOwnSubmit(
  status: SubmitStatus,
  formAction: unknown,
  identity?: ButtonIdentity,
): boolean {
  if (!status.pending) return false;
  if (formAction !== undefined) return status.action === formAction;
  if (identity) return status.data?.get(identity.name) === identity.value;
  return true;
}
