import assert from "node:assert/strict";
import { test } from "node:test";

import {
  afterCancelHref,
  listSource,
  onePage,
  PEOPLE_PAGE,
  peopleExportQuery,
  peopleListPath,
  ROLE_CHIPS,
} from "./people-roles.ts";
import { signInPath } from "../../lib/safe-next.ts";

const HOSTEL = "7a1b2c3d-0000-4000-8000-0000000000aa";
const CURSOR = "7a1b2c3d-0000-4000-8000-0000000000bb";
const NONE = { q: "", account: "", hostel: "", role: "", after: "", trail: "", page: "" };

test("a People download asks the API for the list's own filters, checked", () => {
  const ask = (input: Record<string, string>) =>
    peopleExportQuery(new URLSearchParams(input)).toString();
  assert.equal(
    ask({ q: " pagerow ", account: "invited", hostel: HOSTEL, role: "student", after: CURSOR }),
    `q=pagerow&account=invited&hostel_id=${HOSTEL}&role=student`,
  );
  // Anything else is dropped: a one-letter search (the API refuses it), an unknown filter or
  // role, a hostel that isn't an id.
  assert.equal(ask({ q: "a", account: "all", hostel: "../x", role: "root" }), "");
  assert.equal(ask({ q: "x".repeat(150) }), `q=${"x".repeat(100)}`);
});

test("a People download that can't go ahead leads back to the same list", () => {
  const input = new URLSearchParams({
    q: " pagerow ",
    account: "invited",
    hostel: HOSTEL,
    role: "student",
    after: CURSOR,
    next: "//evil.example",
  });
  assert.equal(
    peopleListPath(input),
    `/admin/people?q=pagerow&account=invited&hostel=${HOSTEL}&role=student`,
  );
  assert.equal(
    peopleListPath(input, { download_error: "1" }),
    `/admin/people?q=pagerow&account=invited&hostel=${HOSTEL}&role=student&download_error=1`,
  );
  assert.equal(peopleListPath(new URLSearchParams({ hostel: "../x" })), "/admin/people");
  // Signed out on the way: sign-in returns to that list, never to the default page.
  assert.equal(
    signInPath(peopleListPath(new URLSearchParams({ role: "warden" }))),
    `/sign-in?next=${encodeURIComponent("/admin/people?role=warden")}`,
  );
});

test("cancelling an invite returns to the same list and page", () => {
  const href = afterCancelHref({
    q: "pagerow",
    account: "invited",
    hostel: HOSTEL,
    role: "student",
    after: CURSOR,
    trail: `${HOSTEL},not-an-id`,
    page: "nope",
  });
  const url = new URL(href, "https://x.test");
  assert.equal(url.pathname, "/admin/people");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    hostel: HOSTEL,
    account: "invited",
    q: "pagerow",
    role: "student",
    after: CURSOR,
    // The pages before it, for Previous and the "Showing 101-150" line: ids only.
    trail: HOSTEL,
    // Its number: what the trail proves when the address gave no real one.
    page: "3",
    cancelled: "1",
  });
  // The first page of a bare list: just the note.
  assert.equal(afterCancelHref(NONE), "/admin/people?cancelled=1");
  // Far down a long list the number comes back too (the trail keeps only the newest cursors).
  const far = new URL(
    afterCancelHref({ ...NONE, after: CURSOR, trail: HOSTEL, page: "44" }),
    "https://x.test",
  );
  assert.equal(far.searchParams.get("page"), "44");
});

test("a return address keeps only real filter values", () => {
  const href = afterCancelHref({
    q: "x".repeat(150),
    account: "everyone",
    hostel: "../../evil",
    role: "superuser",
    after: "https://evil.test/",
    trail: "https://evil.test/",
    page: "https://evil.test/",
  });
  const url = new URL(href, "https://x.test");
  assert.equal(url.origin + url.pathname, "https://x.test/admin/people");
  assert.deepEqual(Object.fromEntries(url.searchParams), { q: "x".repeat(100), cancelled: "1" });
});

test("the role chips, in order, with All first", () => {
  assert.deepEqual(
    ROLE_CHIPS.map((c) => [c.value ?? null, c.label]),
    [
      [null, "All"],
      ["student", "Students"],
      ["warden", "Wardens"],
      ["head_warden", "Head wardens"],
      ["admin", "Admins"],
      ["developer", "Developers"],
    ],
  );
});

test("one page of the office list, and where the next one starts", () => {
  const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}` }));
  assert.equal(PEOPLE_PAGE, 50);
  // One more than a page came back: show a page, the next starts after its last row.
  const full = onePage(people(51));
  assert.equal(full.rows.length, 50);
  assert.equal(full.next, "p50");
  // Exactly a page, or less: nobody follows, so no link to an empty page.
  assert.deepEqual(onePage(people(50)), { rows: people(50), next: null });
  assert.deepEqual(onePage(people(3), 2), { rows: people(2), next: "p2" });
  assert.deepEqual(onePage(people(2), 2), { rows: people(2), next: null });
  assert.deepEqual(onePage([]), { rows: [], next: null });
});

test("which list answers: a staff role chip uses the admins' search, the rest the office list", () => {
  const base = { isAdmin: true, search: undefined, account: undefined, hostel: undefined };
  assert.equal(listSource({ ...base, role: undefined }), "students");
  assert.equal(listSource({ ...base, search: "ri", role: undefined }), "search");
  assert.equal(listSource({ ...base, role: "warden" }), "search");
  assert.equal(listSource({ ...base, role: "developer", search: "ri" }), "search");
  // Students have phone numbers and hostels in the office list.
  assert.equal(listSource({ ...base, role: "student" }), "students");
  assert.equal(listSource({ ...base, role: "warden", account: "off" }), "students");
  assert.equal(listSource({ ...base, role: "admin", hostel: "h" }), "students");
  // Wardens never search everyone, whatever the address says.
  assert.equal(listSource({ ...base, isAdmin: false, role: "warden", search: "ri" }), "students");
});
