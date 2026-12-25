import assert from "node:assert/strict";
import { test } from "node:test";

import { MISSING_ITEM } from "../../lib/ids.ts";
import type { LeaveOut } from "../../lib/types.ts";
import {
  addDays,
  bookingDays,
  canStartNow,
  endDayError,
  LEAVE_LISTED,
  LEAVE_OFF,
  leaveCutNotice,
  leaveHref,
  leavePanelView,
  leavePastBefore,
  leavePhaseLabel,
  leaveSwitchedOff,
  leaveView,
  leaveWhileOut,
  nightsText,
  startBounds,
} from "./limits.ts";

const TODAY = "2026-12-17";

function leave(over: Partial<LeaveOut> = {}): LeaveOut {
  return {
    id: "6f0c3f39-5d9e-4b5c-9a59-2a3c4c9b1d11",
    start_day: "2026-12-19",
    end_day: "2026-12-21",
    nights: 2,
    destination: "Dehradun",
    reason: null,
    status: "approved",
    phase: "booked",
    note: null,
    decided_at: "2026-12-17T10:00:00+05:30",
    created_at: "2026-12-17T09:00:00+05:30",
    original_end_day: null,
    ...over,
  };
}

test("calendar days add across months and years, never through the local clock", () => {
  assert.equal(addDays("2026-12-17", 1), "2026-12-18");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(addDays("2026-12-17", 30), "2027-01-16");
});

test("the start day can be today up to 30 days ahead", () => {
  assert.deepEqual(startBounds(TODAY), { min: "2026-12-17", max: "2027-01-16" });
});

test("a booking is a start day plus 1 to 15 nights", () => {
  assert.deepEqual(bookingDays({ start: TODAY, nights: "1" }, TODAY), {
    start_day: "2026-12-17",
    end_day: "2026-12-18",
  });
  assert.deepEqual(bookingDays({ start: "2027-01-16", nights: "15" }, TODAY), {
    start_day: "2027-01-16",
    end_day: "2027-01-31",
  });
});

test("dates the server would refuse are caught first, in words", () => {
  const error = (start: string, nights: string): string | undefined => {
    const result = bookingDays({ start, nights }, TODAY);
    return "error" in result ? result.error : undefined;
  };
  assert.equal(error("", "2"), "Choose the day you leave.");
  assert.equal(error("2026-02-30", "2"), "Choose the day you leave.");
  assert.equal(error("2026-12-16", "2"), "The start day has already passed.");
  assert.equal(error("2027-01-17", "2"), "Book home leave at most 30 days ahead.");
  for (const nights of ["0", "16", "", "2.5", "x"]) {
    assert.equal(error(TODAY, nights), "Choose 1 to 15 nights.", nights);
  }
});

test("the office can move the end day only within 1 to 15 nights, and not into the past once away", () => {
  assert.equal(endDayError("2026-12-19", "2026-12-23", TODAY, false), null);
  assert.equal(endDayError("2026-12-19", "2027-01-03", TODAY, false), null); // 15 nights
  assert.equal(
    endDayError("2026-12-19", "2027-01-04", TODAY, false),
    "Home leave is at most 15 nights.",
  );
  assert.equal(
    endDayError("2026-12-19", "2026-12-19", TODAY, false),
    "The return day must be after the start day.",
  );
  assert.equal(endDayError("2026-12-19", "", TODAY, false), "Choose the return day.");
  // Away since the 15th: back today is fine, yesterday is not.
  assert.equal(endDayError("2026-12-15", TODAY, TODAY, true), null);
  assert.equal(
    endDayError("2026-12-15", "2026-12-16", TODAY, true),
    "That day has already passed.",
  );
});

test("I've left for home is offered only on an approved leave's days, before it starts", () => {
  assert.equal(canStartNow(leave({ start_day: TODAY, end_day: "2026-12-19" }), TODAY), true);
  assert.equal(canStartNow(leave({ start_day: "2026-12-15", end_day: "2026-12-18" }), TODAY), true);
  assert.equal(canStartNow(leave(), TODAY), false); // starts on the 19th
  // The end day itself is the return day: too late to start.
  assert.equal(canStartNow(leave({ start_day: "2026-12-15", end_day: TODAY }), TODAY), false);
  assert.equal(
    canStartNow(leave({ start_day: TODAY, status: "pending", phase: null }), TODAY),
    false,
  );
  assert.equal(canStartNow(leave({ start_day: TODAY, phase: "away" }), TODAY), false);
});

test("nights and phases read as words, never colour alone", () => {
  assert.equal(nightsText(1), "1 night");
  assert.equal(nightsText(15), "15 nights");
  assert.equal(leavePhaseLabel(leave({ status: "pending", phase: null })), "Waiting");
  assert.equal(leavePhaseLabel(leave()), "Booked");
  assert.equal(leavePhaseLabel(leave({ phase: "away" })), "Away");
  assert.equal(leavePhaseLabel(leave({ phase: "overdue" })), "Overdue");
  assert.equal(leavePhaseLabel(leave({ phase: "back" })), "Back");
  assert.equal(leavePhaseLabel(leave({ status: "declined", phase: null })), "Declined");
  assert.equal(leavePhaseLabel(leave({ status: "cancelled", phase: null })), "Cancelled");
  assert.equal(leavePhaseLabel(leave({ status: "expired", phase: null })), "Expired");
});

test("the office's Leave page shows waiting unless the address names another view", () => {
  assert.equal(leaveView(undefined), "waiting");
  assert.equal(leaveView("away"), "away");
  assert.equal(leaveView("past"), "past");
  assert.equal(leaveView("booked"), "booked");
  assert.equal(leaveView("everything"), "waiting");
  assert.equal(leaveView(["away", "past"]), "waiting");
});

test("out on an ordinary outing, a waiting or approved leave still shows; nothing else does", () => {
  const waiting = leave({ status: "pending", phase: null });
  assert.equal(leaveWhileOut({ open: waiting, past: [] }), waiting);
  const booked = leave();
  assert.equal(leaveWhileOut({ open: booked, past: [] }), booked);
  // Under way: the outing itself is the leave, and the Out view says so.
  assert.equal(leaveWhileOut({ open: leave({ phase: "away" }), past: [] }), null);
  assert.equal(leaveWhileOut({ open: leave({ phase: "overdue" }), past: [] }), null);
  // No booking form and no old news while out.
  assert.equal(
    leaveWhileOut({ open: null, past: [leave({ status: "declined", phase: null })] }),
    null,
  );
  assert.equal(leaveWhileOut(null), null);
  assert.equal(leaveWhileOut(undefined), null);
});

test("a full office view says it was cut, and where the rest is", () => {
  // backend/app/services/home_leave.py LISTED: a view answers at most this many.
  assert.equal(LEAVE_LISTED, 100);
  assert.equal(leaveCutNotice("waiting", 99, false), null);
  assert.equal(leaveCutNotice("waiting", 99, true), null);
  assert.equal(
    leaveCutNotice("waiting", 100, false),
    "Showing the first 100. Any more appear here as these are decided.",
  );
  assert.equal(
    leaveCutNotice("booked", 100, false),
    "Showing the first 100. Any more appear here as these start.",
  );
  assert.equal(
    leaveCutNotice("away", 100, false),
    "Showing the first 100. Any more appear here as these students return.",
  );
  // More than one hostel and none chosen: a hostel narrows the view.
  for (const view of ["waiting", "booked", "away"] as const) {
    assert.equal(
      leaveCutNotice(view, 100, true),
      "Showing the first 100. Choose a hostel to see the rest.",
    );
  }
});

test("only the refused booking counts as leave being off, never a missing leave", () => {
  // backend/app/api/home_leave.py book_leave: only POST /leave is refused while the switch is off.
  assert.equal(leaveSwitchedOff(409, LEAVE_OFF), true);
  assert.equal(LEAVE_OFF, "Home leave is switched off right now.");
  // No leave route answers the old bare 404 any more.
  assert.equal(leaveSwitchedOff(404, "Not Found"), false);
  // backend/app/api/home_leave.py NOT_FOUND, and a form id that isn't a UUID (lib/ids.ts).
  assert.equal(leaveSwitchedOff(404, "No such leave"), false);
  assert.equal(leaveSwitchedOff(404, MISSING_ITEM), false);
  assert.equal(leaveSwitchedOff(409, "This leave has already started or closed."), false);
  assert.equal(leaveSwitchedOff(409, "You already have a leave booked"), false);
});

test("the leave panel offers booking only while bookings are taken", () => {
  const waiting = leave({ status: "pending", phase: null, decided_at: null });
  // An open leave shows whether or not new bookings are taken.
  assert.equal(leavePanelView({ open: waiting, past: [] }, false, false), "waiting");
  assert.equal(leavePanelView({ open: waiting, past: [] }, true, false), "waiting");
  assert.equal(leavePanelView({ open: leave(), past: [] }, false, false), "booked");
  // Under way: Today shows the outing instead.
  assert.equal(leavePanelView({ open: leave({ phase: "away" }), past: [] }, true, false), null);
  // No open leave: the form only while booking is open.
  const declined = leave({ status: "declined", phase: null });
  assert.equal(leavePanelView({ open: null, past: [declined] }, false, false), null);
  assert.equal(leavePanelView({ open: null, past: [] }, false, false), null);
  assert.equal(leavePanelView({ open: null, past: [] }, true, false), "book");
  // Out on an outing: never the form, but an open leave still shows.
  assert.equal(leavePanelView({ open: null, past: [] }, true, true), null);
  assert.equal(leavePanelView({ open: waiting, past: [] }, false, true), "waiting");
});

test("a Leave view's address keeps the hostel; Past's Older leave keeps its dates too", () => {
  const hostel = "6f0c3f39-5d9e-4b5c-9a59-2a3c4c9b1d11";
  assert.equal(leaveHref("waiting", {}), "/admin/leave");
  assert.equal(leaveHref("waiting", { hostel }), `/admin/leave?hostel=${hostel}`);
  assert.equal(leaveHref("away", { hostel: undefined }), "/admin/leave?view=away");
  assert.equal(
    leaveHref("past", {
      hostel,
      from: "2026-11-01",
      to: "2026-11-30",
      before: "2026-11-20T10:00:00+00:00",
    }),
    `/admin/leave?view=past&hostel=${hostel}&from=2026-11-01&to=2026-11-30&before=2026-11-20T10%3A00%3A00%2B00%3A00`,
  );
  // No dates chosen: Older leave carries only the cursor.
  assert.equal(
    leaveHref("past", { from: undefined, to: undefined, before: "2026-11-20T10:00:00Z" }),
    "/admin/leave?view=past&before=2026-11-20T10%3A00%3A00Z",
  );
});

test("Past keeps an Older leave cursor only when it is a zoned ISO time", () => {
  // The API's next_before, as it sends it.
  assert.equal(leavePastBefore("2026-11-20T10:00:00.123456Z"), "2026-11-20T10:00:00.123456Z");
  assert.equal(leavePastBefore("2026-11-20T10:00:00+00:00"), "2026-11-20T10:00:00+00:00");
  // A cursor edited in the address is dropped, so the page starts from the newest instead of
  // the API's 422 reading as a date problem.
  assert.equal(leavePastBefore("yesterday"), undefined);
  assert.equal(leavePastBefore("2026-11-20T10:00:00"), undefined);
  assert.equal(leavePastBefore("2026-13-40T10:00:00Z"), undefined);
  assert.equal(leavePastBefore(["2026-11-20T10:00:00Z"]), undefined);
  assert.equal(leavePastBefore(undefined), undefined);
});
