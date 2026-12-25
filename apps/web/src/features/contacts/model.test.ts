import assert from "node:assert/strict";
import { test } from "node:test";

import type { Contacts, IncomingContact, OutgoingContact } from "../../lib/types.ts";
import {
  BAD_EMAIL,
  emailError,
  listOrNull,
  MAX_PICK,
  NOT_CONTACTS,
  outgoingName,
  pickable,
  picked,
  sections,
  summary,
  TOO_MANY,
  toggle,
  viewerIdsError,
} from "./model.ts";

const ARJUN = {
  id: "a1000000-0000-4000-8000-000000000001",
  name: "Arjun Mehta",
  email: "arjun.m@geu.ac.in",
};
const NEHA = {
  id: "a1000000-0000-4000-8000-000000000002",
  name: "Neha Rawat",
  email: "neha.r@geu.ac.in",
};
const RIYA = {
  id: "a1000000-0000-4000-8000-000000000003",
  name: "Riya Sharma",
  email: "riya.s@geu.ac.in",
};

function out(over: Partial<OutgoingContact>): OutgoingContact {
  return {
    id: "c0000000-0000-4000-8000-000000000001",
    email: "dev.k@geu.ac.in",
    status: "pending",
    person: null,
    created_at: "2026-12-20T10:00:00Z",
    accepted_at: null,
    ...over,
  };
}

function inc(over: Partial<IncomingContact>): IncomingContact {
  return {
    id: "c0000000-0000-4000-8000-000000000009",
    owner: RIYA,
    status: "pending",
    created_at: "2026-12-20T10:00:00Z",
    accepted_at: null,
    ...over,
  };
}

const accepted = (person: typeof ARJUN, id: string): OutgoingContact =>
  out({ id, email: person.email, status: "accepted", person, accepted_at: "2026-12-21T10:00:00Z" });

test("the lists split into invites for me, people I can share with, and people who can share with me", () => {
  const contacts: Contacts = {
    outgoing: [accepted(ARJUN, "c1"), out({ id: "c2" })],
    incoming: [inc({ id: "c3" }), inc({ id: "c4", status: "accepted" })],
  };
  const { invites, mine, theirs } = sections(contacts);
  assert.deepEqual(
    invites.map((c) => c.id),
    ["c3"],
  );
  assert.deepEqual(
    mine.map((c) => c.id),
    ["c1", "c2"],
  );
  assert.deepEqual(
    theirs.map((c) => c.id),
    ["c4"],
  );
});

test("the link row counts accepted people I can share with, then invites waiting for me", () => {
  assert.equal(summary({ outgoing: [], incoming: [] }), "Nobody yet");
  assert.equal(summary({ outgoing: [accepted(ARJUN, "c1"), out({})], incoming: [] }), "1 person");
  assert.equal(
    summary({
      outgoing: [accepted(ARJUN, "c1"), accepted(NEHA, "c2"), accepted(RIYA, "c3")],
      incoming: [inc({}), inc({ id: "c5", status: "accepted" })],
    }),
    "3 people · 1 invite waiting",
  );
  assert.equal(
    summary({ outgoing: [], incoming: [inc({ id: "c4" }), inc({ id: "c5" })] }),
    "Nobody yet · 2 invites waiting",
  );
});

test("an accepted row shows the person's own name; a pending one only the address invited", () => {
  assert.equal(outgoingName(accepted(ARJUN, "c1")), "Arjun Mehta");
  assert.equal(outgoingName(out({})), "dev.k@geu.ac.in");
});

test("only accepted contacts can be picked, by their account id", () => {
  assert.deepEqual(pickable({ outgoing: [accepted(ARJUN, "c1"), out({})], incoming: [] }), [
    { id: ARJUN.id, name: ARJUN.name },
  ]);
});

test("an email needs a name, an @ and a domain before it is sent", () => {
  assert.equal(emailError("arjun.m@geu.ac.in"), null);
  assert.equal(emailError("  arjun.m@geu.ac.in "), null);
  for (const bad of ["", "arjun", "arjun@", "@geu.ac.in", "arjun@geu", "a b@geu.ac.in"]) {
    assert.equal(emailError(bad), BAD_EMAIL, bad);
  }
  assert.equal(BAD_EMAIL, "Enter their full email address.");
});

test("ticking adds and unticks, and refuses a 21st person", () => {
  assert.equal(MAX_PICK, 20);
  const one = toggle([], ARJUN.id);
  assert.deepEqual(one, { ids: [ARJUN.id], error: null });
  assert.deepEqual(toggle(one.ids, ARJUN.id), { ids: [], error: null });

  const full = Array.from({ length: 20 }, (_, i) => `id-${i}`);
  assert.deepEqual(toggle(full, "id-20"), { ids: full, error: TOO_MANY });
  assert.deepEqual(toggle(full, "id-3").ids.length, 19);
  assert.equal(TOO_MANY, "You can pick up to 20 people.");
});

test("picked ids are checked before a share starts: account ids only, at most 20", () => {
  assert.equal(viewerIdsError([]), null);
  assert.equal(viewerIdsError([ARJUN.id, NEHA.id]), null);
  assert.equal(viewerIdsError([ARJUN.id, "../users"]), NOT_CONTACTS);
  const many = Array.from(
    { length: 21 },
    (_, i) => `a1000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );
  assert.equal(viewerIdsError(many), TOO_MANY);
  assert.equal(viewerIdsError(many.slice(0, 20)), null);
  assert.equal(NOT_CONTACTS, "You can only share with your accepted contacts");
});

test("picked ids that aren't a list of strings are refused, not thrown on", () => {
  // A server action can be called with any arguments, not only what the form sends.
  for (const ids of [null, ARJUN.id, { length: 1, 0: ARJUN.id }, 7, [7], [[ARJUN.id]]]) {
    assert.equal(viewerIdsError(ids), NOT_CONTACTS);
  }
});

test("a list that refreshes after a write: its value, or null when it can't load", async () => {
  assert.equal(await listOrNull(async () => "lists"), "lists");
  assert.equal(
    await listOrNull(async () => {
      throw new Error("offline");
    }),
    null,
  );
  // An error the caller must act on (a 401: sign in again) is passed on, not read as "couldn't load".
  const signedOut = new Error("401");
  await assert.rejects(
    listOrNull(
      async () => {
        throw signedOut;
      },
      (error) => error === signedOut,
    ),
    (error) => error === signedOut,
  );
});

test("only ticked people who can still be picked are sent", () => {
  const list = [{ id: ARJUN.id, name: ARJUN.name }];
  assert.deepEqual(picked([NEHA.id, ARJUN.id], list), [ARJUN.id]);
  assert.deepEqual(picked([], list), []);
});
