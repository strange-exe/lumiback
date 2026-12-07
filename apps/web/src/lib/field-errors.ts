/**
 * The API's validation refusals as sentences that name the field, for the sign-up, sign-in and
 * reset forms (WCAG 3.3.1: say which field is wrong). Pure so it runs under `node --test`.
 */

import type { ApiError } from "./api-error.ts";

/** The labels the auth forms show, by request field. Other fields keep the API's words. */
const LABELS: Record<string, string> = {
  name: "Name",
  email: "University email",
  roll_no: "Roll number",
  password: "Password",
  current_password: "Current password",
  code: "Code",
};

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** "must contain a letter or digit" on name -> "Name must contain a letter or digit." */
export function fieldSentence(field: string, message: string): string {
  const label = LABELS[field];
  if (!label) return message;
  if (field === "email" && /valid email/i.test(message)) {
    return "Enter a valid university email, like student_id@geu.ac.in.";
  }
  const most = /^String should have at most (\d+) characters?$/.exec(message);
  if (most) return `${label} can be at most ${most[1]} characters.`;
  if (/^String should have at least 1 character$/.test(message)) {
    return `Enter your ${label.toLowerCase()}.`;
  }
  const own = message.startsWith(`${field} `) ? message.slice(field.length + 1) : message;
  if (/^(must|is|can|should) /.test(own)) return sentence(`${label} ${own}`);
  return `${label}: ${sentence(message)}`;
}

/**
 * The form's own error line: empty when the message is already under the field it names (the
 * field is focused, and its description reads the message), otherwise the message. `shown` is
 * the fields this form renders with their error: a refusal about any other (a hidden input, a
 * password kept in memory) would otherwise show nowhere.
 */
export function formLevelError(
  state: { error: string | null; fieldErrors?: Record<string, string> },
  shown: readonly string[],
): string | null {
  const named = Object.keys(state.fieldErrors ?? {});
  if (named.length > 0 && named.every((field) => shown.includes(field))) return null;
  return state.error;
}

/** A refusal as form state: the sentence, and the field to mark when it names one. */
export function fieldErrorState(error: ApiError): {
  error: string;
  fieldErrors?: Record<string, string>;
} {
  if (!error.field || !LABELS[error.field]) return { error: error.detail };
  const text = fieldSentence(error.field, error.detail);
  return { error: text, fieldErrors: { [error.field]: text } };
}
