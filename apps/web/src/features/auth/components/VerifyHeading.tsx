import type { ReactNode } from "react";

/** The heading's id: the step after sign-up moves focus to it, as a new page would. */
export const VERIFY_HEADING = "verify-heading";

/**
 * "Check your inbox": the standalone /verify page and the step after sign-up share it. Only
 * the step after sign-up knows the address (the standalone page keeps it out of the URL).
 */
export function VerifyHeading({ email }: { email?: string }): ReactNode {
  return (
    <div>
      <h1
        id={VERIFY_HEADING}
        tabIndex={-1}
        className="font-display text-title text-ink focus:outline-none"
      >
        Check your inbox
      </h1>
      <p className="mt-2 text-muted">
        {email ? (
          <>
            We sent a 6-digit code to <strong className="break-all text-ink">{email}</strong>.
          </>
        ) : (
          "We sent a 6-digit code to your university email."
        )}{" "}
        It expires in 15 minutes.
      </p>
    </div>
  );
}
