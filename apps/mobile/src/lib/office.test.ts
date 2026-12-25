import type { DayRule } from "@/lib/types";
import {
  accountLabel,
  campusToday,
  canEditRules,
  canPostToBoard,
  clock,
  DAY_LABEL,
  dayLine,
  everyHostel,
  formatPhone,
  isAdmin,
  isDeveloper,
  isStaff,
  kioskLink,
  leavePastQuery,
  outingsQuery,
  pairingSteps,
  parseHolidayDate,
  passwordLinkCopy,
  ROLE_CHIPS,
  ROLE_LABEL,
  scanDistance,
  scanQuery,
  searchAfterTyping,
  shownLine,
} from "@/lib/office";
import { formatTime } from "@/lib/time";

describe("scanQuery", () => {
  it("asks for 30 a page and adds only the filters that are set", () => {
    expect(scanQuery({})).toBe("limit=30");
    expect(scanQuery({ before: 120, gateId: "g 1", result: "too_far" })).toBe(
      "limit=30&before=120&gate_id=g+1&result=too_far",
    );
    expect(scanQuery({ before: null, gateId: null, result: null })).toBe("limit=30");
  });

  it("carries a search of 2+ letters and a hostel (wave 5)", () => {
    expect(scanQuery({ q: "  ri ", hostelId: "h1" })).toBe("limit=30&hostel_id=h1&q=ri");
    expect(scanQuery({ q: "r", hostelId: null })).toBe("limit=30");
  });
});

describe("outingsQuery (wave 5: search the office's outings)", () => {
  it("adds a search of 2+ letters, and the state when asked", () => {
    expect(outingsQuery({})).toBe("");
    expect(outingsQuery({ q: " riya " })).toBe("?q=riya");
    expect(outingsQuery({ q: "r" })).toBe("");
    expect(outingsQuery({ state: "back", q: "22CS" })).toBe("?state=back&q=22CS");
  });

  it("no longer asks for home leave: a leave's outing comes with the leave itself", () => {
    // @ts-expect-error "leave" is not one of the office's outing states any more.
    outingsQuery({ state: "leave" });
  });
});

describe("leavePastQuery (the Leave section's Past, 20 a page)", () => {
  it("asks for the newest page, then the page before a closed time", () => {
    expect(leavePastQuery(null)).toBe("limit=20");
    expect(leavePastQuery("2026-12-20T21:04:11+05:30")).toBe(
      "limit=20&before=2026-12-20T21%3A04%3A11%2B05%3A30",
    );
  });
});

describe("role chips (wave 5: admins and developers only)", () => {
  it("All first, then each role", () => {
    expect(ROLE_CHIPS.map((c) => [c.value, c.label])).toEqual([
      ["all", "All"],
      ["student", "Students"],
      ["warden", "Wardens"],
      ["head_warden", "Head wardens"],
      ["admin", "Admins"],
      ["developer", "Developers"],
    ]);
  });

  it("counts what is shown, and says when the list is cut", () => {
    expect(shownLine(0, false)).toBe("No one shown.");
    expect(shownLine(1, false)).toBe("1 person shown.");
    expect(shownLine(12, false)).toBe("12 people shown.");
    expect(shownLine(50, true)).toBe("The first 50 people shown. Show more at the end, or search.");
  });
});

describe("searchAfterTyping (a cleared box clears its search)", () => {
  it("drops the applied search once the box is empty, and keeps it while typing", () => {
    expect(searchAfterTyping("", "riya")).toBe("");
    expect(searchAfterTyping("   ", "riya")).toBe("");
    // Typing waits for the keyboard's search key: the applied one stays until then.
    expect(searchAfterTyping("riy", "riya")).toBe("riya");
    expect(searchAfterTyping("a", "")).toBe("");
  });
});

describe("scanDistance", () => {
  it("says how far from the gate, with the GPS accuracy when known", () => {
    const scan = { distance_m: 12.4, accuracy_m: 8.6 };
    expect(scanDistance(scan)).toBe("12 m from the gate (GPS ±9 m)");
    expect(scanDistance({ ...scan, accuracy_m: null })).toBe("12 m from the gate");
    expect(scanDistance({ distance_m: null, accuracy_m: 5 })).toBeNull();
  });
});

describe("campusToday", () => {
  it("is the date on the campus clock (IST), not the device's", () => {
    // 20:00 UTC on 31 Dec is already 1 Jan in India.
    expect(campusToday(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01");
    expect(campusToday(new Date("2026-12-31T18:00:00Z"))).toBe("2026-12-31");
  });
});

describe("parseHolidayDate", () => {
  const today = "2026-11-05";

  it("reads day/month/year the way people in India write it, and ISO dates", () => {
    expect(parseHolidayDate("25/12/2026", today)).toEqual({ day: "2026-12-25" });
    expect(parseHolidayDate(" 1-1-2027 ", today)).toEqual({ day: "2027-01-01" });
    expect(parseHolidayDate("5.11.2026", today)).toEqual({ day: "2026-11-05" });
    expect(parseHolidayDate("2026-12-25", today)).toEqual({ day: "2026-12-25" });
  });

  it("refuses dates that don't exist, that have passed, or that aren't dates", () => {
    expect(parseHolidayDate("31/02/2027", today)).toHaveProperty("error");
    expect(parseHolidayDate("4/11/2026", today)).toEqual({
      error: "That date has passed. Pick today or a later date.",
    });
    expect(parseHolidayDate("", today)).toHaveProperty("error");
    expect(parseHolidayDate("Diwali", today)).toHaveProperty("error");
    expect(parseHolidayDate("25/12/26", today)).toHaveProperty("error");
    expect(parseHolidayDate("25/12/2101", today)).toHaveProperty("error");
  });
});

describe("canEditRules", () => {
  it("is admins and head wardens; wardens only read the rules", () => {
    expect(canEditRules("admin")).toBe(true);
    expect(canEditRules("head_warden")).toBe(true);
    expect(canEditRules("warden")).toBe(false);
    expect(canEditRules("student")).toBe(false);
  });
});

describe("dayLine", () => {
  it("says a day's rules the way the website does", () => {
    const base = { day_type: "sunday" as const, opens_at: "10:00", return_by: "20:00" };
    expect(dayLine({ ...base, needs_form: true, max_minutes: 180, no_form_from: "18:00" })).toBe(
      "10:00 AM–8:00 PM · needs approval · up to 3 h · no form needed from 6:00 PM",
    );
    expect(dayLine({ ...base, needs_form: false, max_minutes: null, no_form_from: null })).toBe(
      "10:00 AM–8:00 PM · no form needed",
    );
    expect(dayLine({ ...base, needs_form: true, max_minutes: 90, no_form_from: null })).toBe(
      "10:00 AM–8:00 PM · needs approval · up to 1.5 h",
    );
  });

  it("reads midnight and noon right", () => {
    expect(clock("00:05")).toBe("12:05 AM");
    expect(clock("12:00")).toBe("12:00 PM");
  });
});

// The hostel board's rules drafts are written by the server (backend/app/services/rules.py
// day_line) in these exact words. The same 7 cases are SHARED_DAY_LINES in
// backend/tests/test_rules.py: change both together.
describe("dayLine: the fixture shared with the backend's board drafts", () => {
  const DASH = String.fromCodePoint(0x2013);
  const DOT = ` ${String.fromCodePoint(0xb7)} `;
  const rule = (
    day_type: DayRule["day_type"],
    opens_at: string,
    return_by: string,
    max_minutes: number | null,
    needs_form: boolean,
    no_form_from: string | null,
  ): DayRule => ({ day_type, opens_at, return_by, max_minutes, needs_form, no_form_from });

  const CASES: [DayRule, string][] = [
    [
      rule("sunday", "10:00", "20:00", 180, true, "18:00"),
      `10:00 AM${DASH}8:00 PM${DOT}needs approval${DOT}up to 3 h${DOT}no form needed from 6:00 PM`,
    ],
    [
      rule("sunday", "10:00", "20:00", null, false, null),
      `10:00 AM${DASH}8:00 PM${DOT}no form needed`,
    ],
    [
      rule("sunday", "10:00", "20:00", 90, true, null),
      `10:00 AM${DASH}8:00 PM${DOT}needs approval${DOT}up to 1.5 h`,
    ],
    // The maximum shows only on form days.
    [
      rule("weekday", "18:00", "20:00", 120, false, null),
      `6:00 PM${DASH}8:00 PM${DOT}no form needed`,
    ],
    // Math.round: 7.5 tenths rounds up.
    [
      rule("holiday", "09:30", "21:00", 45, true, null),
      `9:30 AM${DASH}9:00 PM${DOT}needs approval${DOT}up to 0.8 h`,
    ],
    [
      rule("saturday", "00:05", "12:00", 100, true, "11:00"),
      `12:05 AM${DASH}12:00 PM${DOT}needs approval${DOT}up to 1.7 h${DOT}no form needed from 11:00 AM`,
    ],
    [
      rule("weekday", "00:00", "23:59", 720, true, null),
      `12:00 AM${DASH}11:59 PM${DOT}needs approval${DOT}up to 12 h`,
    ],
  ];

  it.each(CASES)("case %#", (day, line) => {
    expect(dayLine(day)).toBe(line);
  });

  it("names the days as the backend does", () => {
    expect(DAY_LABEL).toEqual({
      weekday: "Weekdays",
      saturday: "Saturday",
      sunday: "Sunday",
      holiday: "Holidays",
    });
  });
});

describe("canPostToBoard (the hostel board)", () => {
  it("is the whole office, developers included; never a student", () => {
    expect(canPostToBoard("warden")).toBe(true);
    expect(canPostToBoard("head_warden")).toBe(true);
    expect(canPostToBoard("admin")).toBe(true);
    // A developer has everything any role has (owner, 2026-11-27).
    expect(canPostToBoard("developer")).toBe(true);
    expect(canPostToBoard("student")).toBe(false);
    expect(canPostToBoard(undefined)).toBe(false);
  });
});

describe("kioskLink", () => {
  it("keeps the token in the fragment", () => {
    expect(kioskLink("https://lumiback.test", "abc")).toBe("https://lumiback.test/kiosk#k=abc");
  });
});

describe("pairingSteps", () => {
  it("says where to type the code, until when, and what pairing replaces", () => {
    const at = "2026-12-07T10:05:00+05:30";
    expect(pairingSteps("https://lumiback.test", "Main Gate", at)).toBe(
      `On the tablet at Main Gate, open https://lumiback.test/kiosk and enter this code. ` +
        `It works once, until ${formatTime(at)}. Pairing replaces the gate's kiosk link, so a ` +
        `tablet using the old one stops showing codes.`,
    );
  });
});

describe("isStaff", () => {
  it("is wardens, head wardens and admins, never students or an older server without roles", () => {
    expect(isStaff("warden")).toBe(true);
    expect(isStaff("head_warden")).toBe(true);
    expect(isStaff("admin")).toBe(true);
    expect(isStaff("student")).toBe(false);
    expect(isStaff(undefined)).toBe(false);
  });

  it("counts a developer as staff (the dock, the office)", () => {
    expect(isStaff("developer")).toBe(true);
  });
});

describe("a developer has every admin power", () => {
  it("is an admin, looks after every hostel and edits the rules", () => {
    expect(isAdmin("developer")).toBe(true);
    expect(isAdmin("admin")).toBe(true);
    expect(isAdmin("head_warden")).toBe(false);
    expect(isAdmin("warden")).toBe(false);
    expect(isAdmin("student")).toBe(false);
    expect(isAdmin(undefined)).toBe(false);
    expect(everyHostel("developer")).toBe(true);
    expect(canEditRules("developer")).toBe(true);
  });

  it("is the only role that may view as another role", () => {
    expect(isDeveloper("developer")).toBe(true);
    for (const role of ["admin", "head_warden", "warden", "student", undefined] as const) {
      expect(isDeveloper(role)).toBe(false);
    }
    expect(ROLE_LABEL.developer).toBe("Developer");
  });
});

describe("formatPhone", () => {
  it("groups Indian mobile numbers and leaves anything else as stored", () => {
    expect(formatPhone("+919876543210")).toBe("+91 98765 43210");
    expect(formatPhone("+441632960123")).toBe("+441632960123");
  });
});

describe("accountLabel", () => {
  it("says nothing for an account in use, and names the other states", () => {
    expect(accountLabel("active")).toBeNull();
    expect(accountLabel("invited")).toBe("Hasn't set up");
    expect(accountLabel("reset")).toBe("Password reset sent");
    expect(accountLabel("off")).toBe("Turned off");
  });
});

describe("passwordLinkCopy", () => {
  it("warns that an active account's password stops working now", () => {
    const { message } = passwordLinkCopy("active");
    expect(message).toBe(
      "Their current password stops working now and they're signed out everywhere. They get an email to choose a new one (valid 24 hours).",
    );
  });

  it("only resends the set-up link to an invited student, with its 7-day validity", () => {
    const { message } = passwordLinkCopy("invited");
    expect(message).toBe("Sends their set-up link again (valid 7 days).");
    expect(message).not.toMatch(/stops working now/);
  });

  it("replaces an earlier reset link, valid 24 hours", () => {
    const { message } = passwordLinkCopy("reset");
    expect(message).toMatch(/valid 24 hours/);
    expect(message).toMatch(/link sent before stops working/);
  });

  it("gives each state its own title", () => {
    const titles = new Set(
      (["active", "invited", "reset"] as const).map((a) => passwordLinkCopy(a).title),
    );
    expect(titles.size).toBe(3);
  });
});
