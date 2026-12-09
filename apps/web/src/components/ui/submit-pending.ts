/** What `useFormStatus` reports that matters here. Pure, so it runs under `node --test`. */
export interface SubmitStatus {
  pending: boolean;
  /** The action being run: the pressed button's `formAction`, or else the form's `action`. */
  action: unknown;
}

/**
 * Whether this button's submit is the one in progress. A button without its own `formAction`
 * is busy whenever its form is; one with it only when that action is the one running, so two
 * actions can share a form (and its fields) without both buttons saying they are busy.
 */
export function isOwnSubmit(status: SubmitStatus, formAction: unknown): boolean {
  if (!status.pending) return false;
  return formAction === undefined || status.action === formAction;
}
