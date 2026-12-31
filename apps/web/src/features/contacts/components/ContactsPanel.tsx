"use client";

import { CaretLeft } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";

import { Card } from "@/components/ui/Card";
import { describedBy, Field } from "@/components/ui/Field";
import { acceptContact, inviteContact, removeContact } from "@/features/contacts/actions";
import { emailError, outgoingName, sections } from "@/features/contacts/model";
import type { Result } from "@/features/share/actions";
import type { Contacts } from "@/lib/types";

/** The lists after a write that worked; null when they couldn't load again. */
type OnChange = (contacts: Contacts | null) => void;

const SENT = "Invite saved. If they use Lumiback, they'll see it there.";

const BUTTON_PRIMARY =
  "min-h-12 rounded-control bg-accent px-6 font-bold text-on-accent hover:brightness-110 disabled:opacity-60";
const BUTTON_QUIET =
  "min-h-12 rounded-control px-4 font-bold text-accent ring-1 ring-line hover:ring-accent/40 disabled:opacity-60";
const BUTTON_REMOVE =
  "min-h-12 rounded-control px-4 font-bold text-danger underline-offset-4 hover:underline disabled:opacity-60";

/**
 * Each part of the page is an L1 card on the ambient light (redesign.md section 3): the invite
 * form, the lists with their Remove buttons (danger words) and errors may not sit on the light
 * itself (the L0 rule, 2.4).
 */
const CARD = "flex flex-col gap-2";

/** Runs one write for a row: its own busy state, and its error next to it. */
function useWrite(onChange: OnChange): {
  busy: boolean;
  error: string | null;
  run: (write: () => Promise<Result<Contacts | null>>) => void;
} {
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (write: () => Promise<Result<Contacts | null>>): void => {
    setError(null);
    startTransition(async () => {
      const result = await write();
      if (result.ok) onChange(result.data);
      else setError(result.error);
    });
  };
  return { busy, error, run };
}

function RowError({ error }: { error: string | null }): ReactNode {
  return error ? (
    <p role="alert" className="text-small font-bold text-danger">
      {error}
    </p>
  ) : null;
}

function Who({ name, email }: { name: string; email?: string }): ReactNode {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-2">
      <span className="break-all font-bold text-ink">{name}</span>
      {email ? <span className="break-all text-muted">{email}</span> : null}
    </span>
  );
}

function InviteForm({ onChange }: { onChange: OnChange }): ReactNode {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [sending, startTransition] = useTransition();

  return (
    <Card as="section" aria-labelledby="invite-heading" className="flex flex-col gap-4">
      <h2 id="invite-heading" className="font-display text-headline text-ink">
        Invite someone
      </h2>
      <form
        noValidate
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (sending) return;
          setSent(false);
          const problem = emailError(email);
          setError(problem);
          if (problem) return;
          startTransition(async () => {
            const result = await inviteContact(email);
            if (result.ok) {
              onChange(result.data);
              setEmail("");
              setSent(true);
            } else {
              setError(result.error);
            }
          });
        }}
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <Field
              label="Their Lumiback email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="studentId@geu.ac.in"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-describedby={describedBy(error ? "invite-error" : undefined)}
              aria-invalid={error ? true : undefined}
            />
          </div>
          <button type="submit" aria-disabled={sending} className={BUTTON_PRIMARY}>
            {sending ? "Sending…" : "Send invite"}
          </button>
        </div>
        {error ? (
          <p id="invite-error" role="alert" className="text-small font-bold text-danger">
            {error}
          </p>
        ) : null}
        <p role="status" className="text-small text-ink empty:hidden">
          {sent ? SENT : ""}
        </p>
      </form>
    </Card>
  );
}

/** An invite for me: accept, or decline (no confirm; nobody is told). */
function InviteRow({
  id,
  name,
  email,
  onChange,
}: {
  id: string;
  name: string;
  email: string;
  onChange: OnChange;
}): ReactNode {
  const { busy, error, run } = useWrite(onChange);
  return (
    <li className="flex flex-col gap-2 border-t border-line py-2 first:border-t-0 last:pb-0">
      <Who name={name} email={email} />
      <p className="text-small text-muted">
        wants to be able to share their location with you.
        <span className="block">Accepting does not share your location with them.</span>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => acceptContact(id))}
          aria-label={`Accept ${name}`}
          className={BUTTON_PRIMARY}
        >
          Accept
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => removeContact(id))}
          aria-label={`Decline ${name}`}
          className={BUTTON_QUIET}
        >
          Decline
        </button>
      </div>
      <RowError error={error} />
    </li>
  );
}

/** A row with Remove. With `confirm`, Remove asks first, inline; Keep puts focus back. */
function RemovableRow({
  id,
  name,
  email,
  line,
  confirm,
  onChange,
}: {
  id: string;
  name: string;
  email?: string;
  line: string;
  confirm: string | null;
  onChange: OnChange;
}): ReactNode {
  const { busy, error, run } = useWrite(onChange);
  const [asking, setAsking] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const backToRow = useRef(false);
  const confirmId = useId();

  useEffect(() => {
    if (asking) confirmButton.current?.focus();
    else if (backToRow.current) {
      backToRow.current = false;
      removeButton.current?.focus();
    }
  }, [asking]);

  const remove = (): void => run(() => removeContact(id));

  return (
    <li className="flex flex-col gap-2 border-t border-line py-2 first:border-t-0 last:pb-0">
      {asking && confirm ? (
        <div className="flex flex-col gap-2">
          <p id={confirmId} className="text-body text-ink">
            {confirm}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              ref={confirmButton}
              type="button"
              disabled={busy}
              onClick={remove}
              aria-label={`Remove ${name}`}
              aria-describedby={confirmId}
              className="min-h-12 rounded-control bg-danger px-6 font-bold text-surface hover:brightness-110 disabled:opacity-60"
            >
              Remove
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                backToRow.current = true;
                setAsking(false);
              }}
              aria-label={`Keep ${name}`}
              className={BUTTON_QUIET}
            >
              Keep
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="min-w-0 flex-1">
            <Who name={name} email={email} />
            <span className="block text-small text-muted">{line}</span>
          </p>
          <button
            ref={removeButton}
            type="button"
            disabled={busy}
            onClick={() => (confirm ? setAsking(true) : remove())}
            aria-label={`Remove ${name}`}
            className={BUTTON_REMOVE}
          >
            Remove
          </button>
        </div>
      )}
      <RowError error={error} />
    </li>
  );
}

function LoadFailed(): ReactNode {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  return (
    <Card as="section" aria-labelledby="load-failed" className="flex flex-col gap-4">
      <h2 id="load-failed" tabIndex={-1} className="font-display text-headline text-ink">
        Couldn&apos;t load your share contacts
      </h2>
      <button
        type="button"
        disabled={retrying}
        onClick={() => startRetry(() => router.refresh())}
        className={`self-start ${BUTTON_PRIMARY}`}
      >
        Try again
      </button>
    </Card>
  );
}

export function ContactsPanel({ initial }: { initial: Contacts | null }): ReactNode {
  const [contacts, setContacts] = useState(initial);
  // A refresh hands the server's lists in again; useState alone would keep the old ones.
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    setSeen(initial);
    setContacts(initial);
  }
  const lists = contacts ? sections(contacts) : null;
  // A write that worked, even if the lists then couldn't load again.
  const [wrote, setWrote] = useState(false);

  // After a row's write works the row is gone, and focus would fall to the page. It moves to the
  // row's section heading instead, or the next one when the section went with the row, or to
  // "Couldn't load" when the lists didn't load again. An invite keeps focus in its form.
  const [focusTo, setFocusTo] = useState<{ ids: string[] } | null>(null);
  const changed =
    (...headings: string[]): OnChange =>
    (next) => {
      if (headings.length > 0) setFocusTo({ ids: next ? headings : ["load-failed"] });
      setWrote(true);
      setContacts(next);
    };
  useEffect(() => {
    for (const id of focusTo?.ids ?? []) {
      const heading = document.getElementById(id);
      if (heading) {
        heading.focus();
        return;
      }
    }
  }, [focusTo]);

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-1">
        <Link
          href="/share"
          className="flex min-h-12 items-center gap-1 self-start text-small font-bold text-accent underline-offset-4 hover:underline"
        >
          <CaretLeft size={16} weight="bold" aria-hidden="true" />
          Share
        </Link>
        <h1 className="font-display text-title text-ink">Share contacts</h1>
        <p className="mt-1 text-body text-muted">
          People you can pick when you share your location. They see it only when you pick them for
          a share, and only until it ends.
        </p>
      </div>

      {/* Outside the lists, so "Invite saved" stays when the lists can't load after an invite. */}
      {lists || wrote ? <InviteForm onChange={changed()} /> : null}

      {!lists ? (
        <LoadFailed />
      ) : (
        <>
          {lists.invites.length > 0 && (
            <Card as="section" aria-labelledby="invites-heading" className={CARD}>
              <h2
                id="invites-heading"
                tabIndex={-1}
                className="font-display text-headline text-ink"
              >
                Invites for you
              </h2>
              <ul>
                {lists.invites.map((c) => (
                  <InviteRow
                    key={c.id}
                    id={c.id}
                    name={c.owner.name}
                    email={c.owner.email}
                    onChange={changed("invites-heading", "mine-heading")}
                  />
                ))}
              </ul>
            </Card>
          )}

          <Card as="section" aria-labelledby="mine-heading" className={CARD}>
            <h2 id="mine-heading" tabIndex={-1} className="font-display text-headline text-ink">
              People you can share with
            </h2>
            {lists.mine.length === 0 ? (
              <p className="text-body text-muted">
                Nobody yet. Invite someone with their Lumiback email.
              </p>
            ) : (
              <ul>
                {lists.mine.map((c) => {
                  const name = outgoingName(c);
                  return c.person ? (
                    <RemovableRow
                      key={c.id}
                      id={c.id}
                      name={name}
                      email={c.person.email}
                      line="Can be picked when you share"
                      confirm={`Remove ${name}? They lose access to any share you are running now. You can invite them again later.`}
                      onChange={changed("mine-heading")}
                    />
                  ) : (
                    <RemovableRow
                      key={c.id}
                      id={c.id}
                      name={name}
                      line="Invite sent. Waiting for them to accept."
                      confirm={null}
                      onChange={changed("mine-heading")}
                    />
                  );
                })}
              </ul>
            )}
          </Card>

          <Card as="section" aria-labelledby="theirs-heading" className={CARD}>
            <h2 id="theirs-heading" tabIndex={-1} className="font-display text-headline text-ink">
              People who can share with you
            </h2>
            {lists.theirs.length === 0 ? (
              <p className="text-body text-muted">Nobody has added you yet.</p>
            ) : (
              <ul>
                {lists.theirs.map((c) => (
                  <RemovableRow
                    key={c.id}
                    id={c.id}
                    name={c.owner.name}
                    email={c.owner.email}
                    line="Can share their location with you"
                    confirm={`Remove ${c.owner.name}? You stop following any share of theirs, and they can no longer pick you. They are not told.`}
                    onChange={changed("theirs-heading")}
                  />
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
