import {
  bookingProblem,
  canCancel,
  canStartNow,
  datesText,
  endDayChoices,
  leaveBody,
  leaveReading,
  leaveStatus,
  MAX_DAYS_AHEAD,
  MAX_NIGHTS,
  NIGHT_CHOICES,
  nightsText,
  officeLeaveChip,
  officeLeaveLines,
  showLeaveCard,
  startChoices,
  tripTitle,
} from "@/lib/home-leave";
import type { Leave, OfficeOuting } from "@/lib/types";

// 10:00 on Thu 17 Dec 2026 in India.
const NOW = Date.parse("2026-12-17T04:30:00Z");

function leave(over: Partial<Leave> = {}): Leave {
  return {
    id: "l1",
    start_day: "2026-12-19",
    end_day: "2026-12-21",
    nights: 2,
    destination: "Dehradun",
    reason: null,
    status: "pending",
    phase: null,
    note: null,
    decided_at: null,
    created_at: "2026-12-17T10:00:00+05:30",
    original_end_day: null,
    ...over,
  };
}

const good = {
  startDay: "2026-12-19",
  nights: 2,
  destination: "Dehradun",
  reason: "",
  parentKnows: true,
};

describe("limits", () => {
  it("are the server's: up to 15 nights, starting at most 30 days ahead", () => {
    expect(MAX_NIGHTS).toBe(15);
    expect(MAX_DAYS_AHEAD).toBe(30);
    expect(NIGHT_CHOICES.map((n) => n.value)).toEqual(
      Array.from({ length: 15 }, (_, i) => String(i + 1)),
    );
    expect(NIGHT_CHOICES[0]?.label).toBe("1 night");
    expect(NIGHT_CHOICES[14]?.label).toBe("15 nights");
  });

  it("words nights in the singular and plural", () => {
    expect(nightsText(1)).toBe("1 night");
    expect(nightsText(2)).toBe("2 nights");
  });
});

describe("startChoices", () => {
  it("offers today and the next 30 days, oldest first", () => {
    const days = startChoices(NOW);
    expect(days).toHaveLength(31);
    expect(days[0]).toEqual({ value: "2026-12-17", label: "Today" });
    expect(days[1]).toEqual({ value: "2026-12-18", label: "Tomorrow" });
    expect(days[2]).toEqual({ value: "2026-12-19", label: "Sat 19 Dec" });
    // Across the year end.
    expect(days[30]).toEqual({ value: "2027-01-16", label: "Sat 16 Jan" });
  });

  it("counts from the campus date, not UTC", () => {
    // 00:10 on 18 Dec in India is still 17 Dec in UTC.
    const lateNight = Date.parse("2026-12-17T18:40:00Z");
    expect(startChoices(lateNight)[0]).toEqual({ value: "2026-12-18", label: "Today" });
  });
});

describe("bookingProblem", () => {
  it("accepts a good booking", () => {
    expect(bookingProblem(good, NOW)).toBeNull();
    expect(bookingProblem({ ...good, startDay: "2026-12-17", nights: 15 }, NOW)).toBeNull();
    expect(bookingProblem({ ...good, startDay: "2027-01-16" }, NOW)).toBeNull();
  });

  it("refuses a start in the past or more than 30 days ahead", () => {
    expect(bookingProblem({ ...good, startDay: "2026-12-16" }, NOW)).toMatch(/from today/);
    expect(bookingProblem({ ...good, startDay: "2027-01-17" }, NOW)).toMatch(/30 days ahead/);
    expect(bookingProblem({ ...good, startDay: "" }, NOW)).toMatch(/start day/);
  });

  it("refuses nights outside 1 to 15", () => {
    for (const nights of [0, 16, 2.5, Number.NaN]) {
      expect(bookingProblem({ ...good, nights }, NOW)).toMatch(/1 to 15 nights/);
    }
  });

  it("needs a destination of at most 100 characters", () => {
    expect(bookingProblem({ ...good, destination: "   " }, NOW)).toMatch(/where you're going/);
    expect(bookingProblem({ ...good, destination: "x".repeat(101) }, NOW)).toMatch(/100/);
  });

  it("keeps the reason under 200 characters", () => {
    expect(bookingProblem({ ...good, reason: "x".repeat(201) }, NOW)).toMatch(/200/);
  });

  it("needs the parent declaration", () => {
    expect(bookingProblem({ ...good, parentKnows: false }, NOW)).toMatch(/parent or guardian/);
  });
});

describe("leaveBody", () => {
  it("sends the end day from the nights, trimmed text and the declaration", () => {
    expect(leaveBody({ ...good, destination: " Dehradun ", reason: " Diwali " })).toEqual({
      start_day: "2026-12-19",
      end_day: "2026-12-21",
      destination: "Dehradun",
      reason: "Diwali",
      parent_knows: true,
    });
    expect(leaveBody({ ...good, startDay: "2026-12-31", nights: 1 })).toMatchObject({
      end_day: "2027-01-01",
      reason: null,
    });
  });
});

describe("datesText", () => {
  it("names both days and the nights", () => {
    expect(datesText(leave())).toBe("Sat 19 Dec to Mon 21 Dec (2 nights)");
    expect(datesText({ start_day: "2026-12-19", end_day: "2026-12-20", nights: 1 })).toBe(
      "Sat 19 Dec to Sun 20 Dec (1 night)",
    );
  });
});

describe("what the student can do", () => {
  it("cancels a waiting or booked leave, never one under way or closed", () => {
    expect(canCancel(leave())).toBe(true);
    expect(canCancel(leave({ status: "approved", phase: "booked" }))).toBe(true);
    expect(canCancel(leave({ status: "approved", phase: "away" }))).toBe(false);
    expect(canCancel(leave({ status: "approved", phase: "overdue" }))).toBe(false);
    expect(canCancel(leave({ status: "declined" }))).toBe(false);
    expect(canCancel(leave({ status: "expired" }))).toBe(false);
  });

  it("starts a booked leave only from its first day until the day before its end day", () => {
    const booked = leave({
      status: "approved",
      phase: "booked",
      start_day: "2026-12-17",
      end_day: "2026-12-19",
    });
    expect(canStartNow(booked, NOW)).toBe(true);
    expect(canStartNow({ ...booked, start_day: "2026-12-18" }, NOW)).toBe(false);
    expect(canStartNow({ ...booked, start_day: "2026-12-16", end_day: "2026-12-17" }, NOW)).toBe(
      false,
    );
    expect(canStartNow({ ...booked, status: "pending", phase: null }, NOW)).toBe(false);
    expect(canStartNow({ ...booked, phase: "away" }, NOW)).toBe(false);
  });
});

describe("leaveStatus", () => {
  it("says each state in words (the chip colour only repeats it)", () => {
    expect(leaveStatus(leave(), NOW)).toMatchObject({ label: "Waiting for approval" });
    expect(leaveStatus(leave({ status: "approved", phase: "booked" }), NOW)).toMatchObject({
      label: "Approved",
      tone: "good",
      detail: expect.stringMatching(/Starts Sat 19 Dec/),
    });
    expect(
      leaveStatus(leave({ status: "approved", phase: "booked", start_day: "2026-12-17" }), NOW)
        .detail,
    ).toMatch(/I've left for home/);
    expect(leaveStatus(leave({ status: "approved", phase: "away" }), NOW).label).toBe(
      "On home leave",
    );
    expect(leaveStatus(leave({ status: "approved", phase: "overdue" }), NOW)).toMatchObject({
      label: "Overdue",
      tone: "danger",
    });
    expect(leaveStatus(leave({ status: "declined", note: "Exams" }), NOW)).toMatchObject({
      label: "Declined",
      tone: "danger",
      detail: "Exams",
    });
    expect(leaveStatus(leave({ status: "declined" }), NOW).detail).toMatch(/hostel office/);
    expect(leaveStatus(leave({ status: "expired" }), NOW).label).toBe("Expired");
    expect(leaveStatus(leave({ status: "cancelled" }), NOW).label).toBe("Cancelled");
  });

  it("mentions an end day the office moved", () => {
    const moved = leave({
      status: "approved",
      phase: "booked",
      end_day: "2026-12-23",
      original_end_day: "2026-12-21",
    });
    expect(leaveStatus(moved, NOW).detail).toMatch(/moved your return to Wed 23 Dec/);
  });
});

describe("showLeaveCard", () => {
  it("shows while bookings are open, or for a leave the student already has", () => {
    expect(showLeaveCard(undefined, null)).toBe(false);
    expect(showLeaveCard(false, null)).toBe(false);
    expect(showLeaveCard(true, null)).toBe(true);
    expect(showLeaveCard(false, leave())).toBe(true);
  });
});

describe("endDayChoices (the office moves the end day)", () => {
  it("runs from the day after the start up to 15 nights", () => {
    const days = endDayChoices({ start_day: "2026-12-19", phase: "booked" }, NOW);
    expect(days[0]?.value).toBe("2026-12-20");
    expect(days.at(-1)?.value).toBe("2027-01-03");
    expect(days).toHaveLength(15);
  });

  it("once away, never before today", () => {
    const days = endDayChoices({ start_day: "2026-12-10", phase: "overdue" }, NOW);
    expect(days[0]).toEqual({ value: "2026-12-17", label: "Today" });
    expect(days.at(-1)?.value).toBe("2026-12-25");
  });
});

describe("leaveReading (the Out board on home leave)", () => {
  it("counts whole days while a day or more is left, then hours and minutes", () => {
    expect(leaveReading(3 * 1440 + 200)).toEqual({
      text: "3",
      state: "out",
      unit: "days left",
      label: "3 days left",
    });
    expect(leaveReading(1440)).toMatchObject({ text: "1", unit: "day left", label: "1 day left" });
    expect(leaveReading(90)).toMatchObject({ text: "1:30", unit: "h left" });
  });

  it("counts days late once a day or more overdue", () => {
    expect(leaveReading(-2 * 1440 - 5)).toEqual({
      text: "+2",
      state: "late",
      unit: "days late",
      label: "2 days late",
    });
    expect(leaveReading(-18)).toMatchObject({ text: "+18", unit: "min late", state: "late" });
  });
});

describe("tripTitle (History labels home leave)", () => {
  const brief = { id: "l1", start_day: "2026-12-19", end_day: "2026-12-21" };
  it("names a home leave as one, and an ordinary trip by where it went", () => {
    expect(tripTitle({ destination: "Dehradun", home_leave: brief })).toBe("Home leave: Dehradun");
    expect(tripTitle({ destination: null, home_leave: brief })).toBe("Home leave");
    expect(tripTitle({ destination: "Rajpur Road", home_leave: null })).toBe("Rajpur Road");
    expect(tripTitle({ destination: null })).toBe("Outing");
  });
});

describe("officeLeaveChip", () => {
  it("names the phase of an approved leave, else the status", () => {
    expect(officeLeaveChip({ status: "pending", phase: null })).toEqual({
      label: "Waiting",
      tone: "accent",
    });
    expect(officeLeaveChip({ status: "approved", phase: "booked" }).label).toBe("Booked");
    expect(officeLeaveChip({ status: "approved", phase: "away" })).toEqual({
      label: "Away",
      tone: "out",
    });
    expect(officeLeaveChip({ status: "approved", phase: "overdue" })).toEqual({
      label: "Overdue",
      tone: "danger",
    });
    expect(officeLeaveChip({ status: "approved", phase: "back" }).label).toBe("Back");
    expect(officeLeaveChip({ status: "declined", phase: null }).label).toBe("Declined");
    expect(officeLeaveChip({ status: "expired", phase: null }).label).toBe("Expired");
    expect(officeLeaveChip({ status: "cancelled", phase: null }).label).toBe(
      "Cancelled by the student",
    );
  });
});

describe("officeLeaveLines (a leave's outing on the office's Leave card)", () => {
  const outing = (over: Partial<OfficeOuting> = {}): OfficeOuting => ({
    id: "o1",
    student_id: "s1",
    name: "Riya",
    email: null,
    roll_no: null,
    destination: null,
    left_at: "2026-12-19T18:05:00+05:30",
    expected_return_at: "2026-12-21T20:00:00+05:30",
    returned_at: null,
    status: "out",
    late_minutes: 0,
    out_via: "gate",
    out_gate: "Main gate",
    in_via: null,
    ...over,
  });

  it("says when and how they left, and nothing more while away and not due", () => {
    expect(officeLeaveLines(outing())).toEqual({
      left: "Left Sat 19 Dec, 6:05 PM · Verified at Main gate",
      back: null,
      late: null,
    });
    expect(officeLeaveLines(outing({ out_gate: null })).left).toBe(
      "Left Sat 19 Dec, 6:05 PM · Verified at gate",
    );
  });

  it("marks the way out from out_via only, and how they came back on the Back line", () => {
    // The office recorded the return: the departure was still verified at the gate.
    expect(
      officeLeaveLines(
        outing({ status: "returned", returned_at: "2026-12-21T21:30:00+05:30", in_via: "staff" }),
      ),
    ).toMatchObject({
      left: "Left Sat 19 Dec, 6:05 PM · Verified at Main gate",
      back: "Back Mon 21 Dec, 9:30 PM · Recorded by the office",
    });
    expect(
      officeLeaveLines(
        outing({
          status: "returned",
          out_via: "self",
          out_gate: null,
          returned_at: "2026-12-21T21:30:00+05:30",
          in_via: "unrecorded",
        }),
      ),
    ).toMatchObject({
      left: "Left Sat 19 Dec, 6:05 PM · Self-reported",
      back: "Back Mon 21 Dec, 9:30 PM · Return time not recorded",
    });
  });

  it("says how late so far while overdue", () => {
    const lines = officeLeaveLines(outing({ status: "overdue", late_minutes: 45 }));
    expect(lines.back).toBeNull();
    expect(lines.late).toBe("45 min late");
  });

  it("says when they came back, and the final lateness", () => {
    const lines = officeLeaveLines(
      outing({
        status: "returned",
        returned_at: "2026-12-21T21:30:00+05:30",
        in_via: "gate",
        late_minutes: 90,
      }),
    );
    expect(lines).toEqual({
      left: "Left Sat 19 Dec, 6:05 PM · Verified at Main gate",
      back: "Back Mon 21 Dec, 9:30 PM",
      late: "1 h 30 min late",
    });
  });
});
