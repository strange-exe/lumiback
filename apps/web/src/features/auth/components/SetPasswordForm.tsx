"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { AuthCard } from "@/components/ui/AuthShell";
import { AccountUsername, FormError } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";
import {
  lookUpPasswordLink,
  setPasswordWithLink,
  type SetPasswordState,
} from "@/features/auth/actions";
import { handEmail } from "@/features/auth/email-handoff";
import { linkTokenFromHash } from "@/features/auth/link-token";
import type { PasswordLinkInfo } from "@/lib/types";

const INITIAL: SetPasswordState = { error: null };

type View =
  | { kind: "checking" }
  | { kind: "missing" }
  | { kind: "gone"; message: string }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; token: string; info: PasswordLinkInfo };

function Heading({ children }: { children: ReactNode }): ReactNode {
  return (
    <h1 id="set-password-heading" className="font-display text-title text-ink">
      {children}
    </h1>
  );
}

/** The link doesn't work: say why, and offer the way that always works. */
function Gone({ message }: { message: string }): ReactNode {
  return (
    <div className="flex flex-col gap-6">
      <Heading>This link doesn&apos;t work</Heading>
      <AuthCard className="flex flex-col gap-4">
        <p role="alert" className="rounded-control bg-danger-soft p-4 text-ink">
          {message}
        </p>
        <p className="text-body text-muted">
          Ask the hostel office to send a new one, or get one yourself with Forgot password.
        </p>
        <Link
          href="/forgot-password"
          className="flex min-h-12 items-center self-start font-bold text-accent underline-offset-4 hover:underline"
        >
          Forgot password
        </Link>
      </AuthCard>
    </div>
  );
}

/**
 * The page for a set-password link (Forgot password, an imported student's first password, or
 * an admin's reset). The token is in the fragment (#t=...), which never reaches a server: it's read
 * once, removed from the address bar, and sent only in Server Action bodies.
 */
export function SetPasswordForm(): ReactNode {
  const [view, setView] = useState<View>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  // Kept across re-runs (React's dev double effects, "Try again") once it's off the address bar.
  const token = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      if (token.current === undefined) {
        token.current = linkTokenFromHash(window.location.hash);
        if (window.location.hash) {
          window.history.replaceState(null, "", window.location.pathname);
        }
      }
      const found = token.current;
      if (!found) {
        setView({ kind: "missing" });
        return;
      }
      try {
        const result = await lookUpPasswordLink(found);
        if (cancelled) return;
        if ("info" in result) setView({ kind: "ready", token: found, info: result.info });
        else if (result.gone) setView({ kind: "gone", message: result.error });
        else setView({ kind: "unavailable", message: result.error });
      } catch {
        if (!cancelled) {
          setView({ kind: "unavailable", message: "Couldn't check your link. Try again." });
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (view.kind === "checking") {
    return (
      <div className="flex flex-col gap-2">
        <Heading>Choose a password</Heading>
        <p role="status" className="text-muted">
          Checking your link…
        </p>
      </div>
    );
  }
  if (view.kind === "missing") {
    return (
      <Gone message="This page needs the link from your email. Open it from the email again, the whole link." />
    );
  }
  if (view.kind === "gone") return <Gone message={view.message} />;
  if (view.kind === "unavailable") {
    return (
      <div className="flex flex-col gap-6">
        <Heading>Choose a password</Heading>
        {/* Danger text sits on L1, never on the ambient page (redesign.md 2.4). */}
        <AuthCard className="flex flex-col gap-4">
          <p role="alert" className="font-bold text-danger">
            {view.message}
          </p>
          <button
            type="button"
            onClick={() => {
              setView({ kind: "checking" });
              setAttempt((n) => n + 1);
            }}
            className="min-h-12 self-start rounded-control bg-surface px-6 font-bold text-accent ring-1 ring-line hover:ring-accent/40"
          >
            Try again
          </button>
        </AuthCard>
      </div>
    );
  }
  return <ChooseForm token={view.token} info={view.info} />;
}

function ChooseForm({ token, info }: { token: string; info: PasswordLinkInfo }): ReactNode {
  const [state, action] = useActionState(setPasswordWithLink, INITIAL);

  if (state.email) {
    return (
      <div className="flex flex-col gap-6">
        <Heading>Password set</Heading>
        <AuthCard className="flex flex-col gap-4">
          <p role="status" className="rounded-control bg-good-soft p-4 text-ink">
            Password set. Sign in with {state.email}.
          </p>
          <Link
            href="/sign-in?set=1"
            // The address goes to sign-in through this tab, not the URL.
            onClick={() => state.email && handEmail(window.sessionStorage, "sign-in", state.email)}
            className="flex min-h-12 items-center justify-center rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-110"
          >
            Sign in
          </Link>
        </AuthCard>
      </div>
    );
  }
  if (state.gone)
    return <Gone message={state.error ?? "This link has expired or was already used."} />;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="font-display text-headline text-muted">Hi {info.name.split(" ")[0]},</p>
        <Heading>{info.invite ? "Choose your password" : "Choose a new password"}</Heading>
        <p className="mt-2 text-body text-muted">
          {info.invite
            ? `Your Lumiback account is ready. Choose a password to sign in with ${info.email}.`
            : `For ${info.email}. Saving it signs you out on every device, then you sign in with the new one.`}
        </p>
      </div>
      <AuthCard>
        <form action={action} className="flex flex-col gap-4" noValidate>
          <input type="hidden" name="token" value={token} />
          <AccountUsername email={info.email} />
          <PasswordField
            label={info.invite ? "Password" : "New password"}
            name="password"
            autoComplete="new-password"
            hint="At least 10 characters. Avoid your name or email."
            required
          />
          <PasswordField
            label="Type it again"
            name="confirm"
            autoComplete="new-password"
            required
          />
          <FormError message={state.error} />
          <SubmitButton pendingLabel="Saving…">Set password</SubmitButton>
        </form>
      </AuthCard>
    </div>
  );
}
