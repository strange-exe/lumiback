/**
 * Errors under the field they're about: the checks a form can make before sending (sign-up),
 * and a server 422 mapped back to its fields by `loc`. The server stays the authority; these
 * checks follow its rules (backend/app/schemas.py RegisterIn, security/passwords.py) so most
 * mistakes are caught without a round trip.
 */
import { ApiError, type Issue } from "@/lib/api";

const FALLBACK = "Something went wrong. Try again.";

/** A first check for a typo; the server validates the address properly. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export interface SignUp {
  name: string;
  email: string;
  password: string;
  rollNo: string;
}

export type SignUpField = keyof SignUp;
export type FieldErrors<F extends string> = Partial<Record<F, string>>;

/** The register body's field names, mapped to the form's. */
export const SIGN_UP_FIELDS = {
  name: "name",
  email: "email",
  password: "password",
  roll_no: "rollNo",
} as const satisfies Record<string, SignUpField>;

/** The form's fields in screen order (the first with an error gets focus). */
export const SIGN_UP_ORDER: readonly SignUpField[] = ["name", "email", "password", "rollNo"];

// Server limits: Name max 100, roll_no max 32, password 10 to 128 (never trimmed).
const NAME_MAX = 100;
const ROLL_MAX = 32;
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;

/** Characters as the server counts them (Python len: code points, not UTF-16 units). */
function characters(text: string): number {
  return [...text].length;
}

/** What's wrong with each field, by the server's rules; empty when the form can be sent. */
export function checkSignUp({ name, email, password, rollNo }: SignUp): FieldErrors<SignUpField> {
  const errors: FieldErrors<SignUpField> = {};
  const n = name.trim();
  if (!n) errors.name = "Enter your full name.";
  else if (!/[\p{L}\p{N}]/u.test(n)) errors.name = "Use at least one letter or digit.";
  else if (characters(n) > NAME_MAX) errors.name = `Use ${NAME_MAX} characters or fewer.`;

  const e = email.trim();
  if (!e) errors.email = "Enter your university email.";
  else if (!looksLikeEmail(e)) {
    errors.email = "Enter the full email address, like student_id@geu.ac.in.";
  }

  // The server judges strength (common, breached, contains your name) and says why.
  if (!password) errors.password = "Choose a password.";
  else if (characters(password) < PASSWORD_MIN) {
    errors.password = `Use at least ${PASSWORD_MIN} characters.`;
  } else if (characters(password) > PASSWORD_MAX) {
    errors.password = `Use ${PASSWORD_MAX} characters or fewer.`;
  }

  if (characters(rollNo.trim()) > ROLL_MAX) errors.rollNo = `Use ${ROLL_MAX} characters or fewer.`;
  return errors;
}

/** A sentence: capital first letter, full stop at the end. */
function sentence(text: string): string {
  const t = text.trim();
  const capital = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/** Pydantic's message as a person would say it, for a field that's already named on screen. */
function issueMessage(issue: Issue): string {
  const min = issue.ctx?.min_length;
  const max = issue.ctx?.max_length;
  if (issue.type === "missing") return "Can't be blank.";
  if (issue.type === "string_too_short") {
    return min === 1 || min === undefined
      ? "Can't be blank."
      : `Use at least ${String(min)} characters.`;
  }
  if (issue.type === "string_too_long" && max !== undefined) {
    return `Use ${String(max)} characters or fewer.`;
  }
  const msg = issue.msg.replace(/^Value error, /, "");
  if (msg.startsWith("value is not a valid email address")) return "Enter a valid email address.";
  return sentence(msg);
}

/**
 * A failed request's problems by field. Each 422 issue goes to the field its `loc` names (the
 * last known name in it, so nested bodies like `contacts.phone` work). A whole-body check that
 * names its field first ("password is too common") goes to that field, still naming it ("This
 * password is too common."). Anything else, and any
 * other failure (taken, too many tries, offline), is the form's.
 */
export function fieldErrors<F extends string>(
  error: unknown,
  fields: Readonly<Record<string, F>>,
): { fields: FieldErrors<F>; form: string | null } {
  if (!(error instanceof ApiError)) return { fields: {}, form: FALLBACK };
  if (error.issues.length === 0) return { fields: {}, form: error.detail || FALLBACK };
  const found: FieldErrors<F> = {};
  const unplaced: string[] = [];
  for (const issue of error.issues) {
    const key = [...issue.loc].reverse().find((part) => typeof part === "string" && part in fields);
    if (typeof key === "string") {
      found[fields[key]!] ??= issueMessage(issue);
      continue;
    }
    const msg = issue.msg.replace(/^Value error, /, "");
    const named = Object.keys(fields).find((name) => msg.startsWith(`${name} `));
    if (named) {
      // Keep the field as the subject: "This password is too common.", not "Is too common."
      found[fields[named]!] ??= sentence(
        `This ${named.replace(/_/g, " ")} ${msg.slice(named.length + 1)}`,
      );
      continue;
    }
    unplaced.push(sentence(msg));
  }
  return { fields: found, form: unplaced.length > 0 ? unplaced.join(" ") : null };
}
