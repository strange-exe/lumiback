import { ApiError } from "@/lib/api";
import {
  checkInviteEmail,
  contactName,
  contactsLine,
  keepAccepted,
  MAX_PICKED,
  NOT_YOUR_CONTACTS,
  pickable,
  pickerLink,
  refusedContacts,
  removeQuestion,
  sections,
  startBody,
  togglePicked,
} from "@/lib/contacts";
import type { Contacts, IncomingContact, OutgoingContact } from "@/lib/types";

// contacts.ts reads ApiError from api.ts, which needs a configured API address and the session.
// (jest.mock is hoisted above the imports.)
jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("@/lib/session", () => ({}));

const at = "2026-12-20T10:00:00Z";

const outgoing = (
  id: string,
  person: { id: string; name: string; email: string } | null,
  email = person?.email ?? `${id}@geu.ac.in`,
): OutgoingContact => ({
  id,
  email,
  status: person ? "accepted" : "pending",
  person,
  created_at: at,
  accepted_at: person ? at : null,
});

const incoming = (id: string, name: string, status: "pending" | "accepted"): IncomingContact => ({
  id,
  owner: { id: `u-${id}`, name, email: `${id}@geu.ac.in` },
  status,
  created_at: at,
  accepted_at: status === "accepted" ? at : null,
});

const arjun = { id: "u-arjun", name: "Arjun Mehta", email: "arjun.m@geu.ac.in" };
const neha = { id: "u-neha", name: "Neha Rawat", email: "neha.r@geu.ac.in" };

const lists: Contacts = {
  outgoing: [outgoing("c1", arjun), outgoing("c2", null, "dev.k@geu.ac.in"), outgoing("c3", neha)],
  incoming: [incoming("i1", "Riya Sharma", "pending"), incoming("i2", "Kabir Singh", "accepted")],
};

describe("sections", () => {
  it("splits the lists into invites for you, people you share with, people who share with you", () => {
    const s = sections(lists);
    expect(s.invites.map((r) => r.id)).toEqual(["i1"]);
    // Pending and accepted outgoing rows share one section, in the server's order.
    expect(s.outgoing.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
    expect(s.incoming.map((r) => r.id)).toEqual(["i2"]);
  });
});

describe("contactsLine", () => {
  it("counts accepted outgoing contacts and the invites waiting for you", () => {
    expect(contactsLine(lists)).toBe("2 people · 1 invite waiting");
  });

  it("says one person, nobody yet, and leaves out invites when there are none", () => {
    expect(contactsLine({ outgoing: [outgoing("c1", arjun)], incoming: [] })).toBe("1 person");
    expect(contactsLine({ outgoing: [outgoing("c2", null)], incoming: [] })).toBe("Nobody yet");
    expect(
      contactsLine({
        outgoing: [],
        incoming: [incoming("a", "A", "pending"), incoming("b", "B", "pending")],
      }),
    ).toBe("Nobody yet · 2 invites waiting");
  });
});

describe("pickerLink", () => {
  it("adds the invites waiting to the link", () => {
    expect(pickerLink(lists)).toBe("Manage share contacts · 1 invite waiting");
    expect(pickerLink({ outgoing: [], incoming: [] })).toBe("Manage share contacts");
  });
});

describe("contactName", () => {
  it("names an accepted contact by their account, a pending one by the address invited", () => {
    // The account's current email, not the address first invited.
    const moved = outgoing("c9", arjun, "old.address@geu.ac.in");
    expect(contactName(moved)).toBe("Arjun Mehta");
    expect(contactName(outgoing("c2", null, "dev.k@geu.ac.in"))).toBe("dev.k@geu.ac.in");
    expect(contactName(incoming("i1", "Riya Sharma", "accepted"))).toBe("Riya Sharma");
  });
});

describe("removeQuestion", () => {
  it("asks with the words for each direction, the question as the sheet's title", () => {
    expect(removeQuestion(outgoing("c1", arjun))).toEqual({
      title: "Remove Arjun Mehta?",
      body: "They lose access to any share you are running now. You can invite them again later.",
    });
    expect(removeQuestion(incoming("i2", "Kabir Singh", "accepted"))).toEqual({
      title: "Remove Kabir Singh?",
      body: "You stop following any share of theirs, and they can no longer pick you. They are not told.",
    });
  });
});

describe("checkInviteEmail", () => {
  it("trims the address and refuses anything that isn't a full email", () => {
    expect(checkInviteEmail("  arjun.m@geu.ac.in ")).toEqual({ email: "arjun.m@geu.ac.in" });
    for (const typed of ["", "   ", "arjun", "arjun@", "arjun@geu", "a b@geu.ac.in"]) {
      expect(checkInviteEmail(typed)).toEqual({ error: "Enter their full email address." });
    }
  });
});

describe("pickable", () => {
  it("offers only accepted contacts, by their account id", () => {
    expect(pickable(lists)).toEqual([
      { id: "u-arjun", name: "Arjun Mehta" },
      { id: "u-neha", name: "Neha Rawat" },
    ]);
  });
});

describe("togglePicked", () => {
  it("ticks and unticks", () => {
    expect(togglePicked([], "u-arjun")).toEqual({ picked: ["u-arjun"], error: null });
    expect(togglePicked(["u-arjun", "u-neha"], "u-arjun")).toEqual({
      picked: ["u-neha"],
      error: null,
    });
  });

  it("stops at 20 people and says so, but unticking still works", () => {
    const full = Array.from({ length: MAX_PICKED }, (_, i) => `u-${i}`);
    expect(MAX_PICKED).toBe(20);
    expect(togglePicked(full, "u-new")).toEqual({
      picked: full,
      error: "You can pick up to 20 people.",
    });
    expect(togglePicked(full, "u-0").picked).toHaveLength(19);
  });
});

describe("keepAccepted", () => {
  it("drops ticks for people who are no longer accepted contacts", () => {
    expect(keepAccepted(["u-arjun", "u-gone", "u-neha"], lists)).toEqual(["u-arjun", "u-neha"]);
    // Until the list has loaded, nobody can be picked.
    expect(keepAccepted(["u-arjun"], undefined)).toEqual([]);
  });
});

describe("startBody", () => {
  it("sends viewer ids only when someone is picked", () => {
    expect(startBody(120, [])).toEqual({ source: "app", duration_minutes: 120 });
    expect(startBody(60, ["u-arjun"])).toEqual({
      source: "app",
      duration_minutes: 60,
      viewer_user_ids: ["u-arjun"],
    });
  });
});

describe("refusedContacts", () => {
  it("knows the server's refusal of a pick that is no longer a contact", () => {
    expect(NOT_YOUR_CONTACTS).toBe("You can only share with your accepted contacts");
    expect(refusedContacts(new ApiError(422, NOT_YOUR_CONTACTS))).toBe(true);
    expect(refusedContacts(new ApiError(422, "Something else"))).toBe(false);
    expect(refusedContacts(new ApiError(400, NOT_YOUR_CONTACTS))).toBe(false);
    expect(refusedContacts(new Error(NOT_YOUR_CONTACTS))).toBe(false);
  });
});
