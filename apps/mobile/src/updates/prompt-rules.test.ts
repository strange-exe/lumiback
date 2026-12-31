import { TODAY_CACHE_MAX_AGE_MS, type CachedOuting, type TodayCache } from "@/lib/today-cache";

import {
  announcedUpdateStep,
  CHECK_EVERY_MS,
  overTheAirProgress,
  promptAllowed,
  requiredSheetPhone,
  shouldCheck,
  shouldPrompt,
  SNOOZE_MS,
} from "./prompt-rules";

describe("announcedUpdateStep (an app-update notification was tapped)", () => {
  test("an update on the server: download it and restart, whatever was snoozed", () => {
    expect(announcedUpdateStep({ enabled: true, dev: false, check: { isAvailable: true } })).toBe(
      "update",
    );
  });

  test("already up to date: show what's new instead", () => {
    expect(announcedUpdateStep({ enabled: true, dev: false, check: { isAvailable: false } })).toBe(
      "notes",
    );
  });

  test("the check failed (offline): nothing to install, show what's new", () => {
    expect(announcedUpdateStep({ enabled: true, dev: false, check: null })).toBe("notes");
  });

  test("development builds and builds without updates never check or restart", () => {
    expect(announcedUpdateStep({ enabled: false, dev: false, check: null })).toBe("notes");
    expect(announcedUpdateStep({ enabled: true, dev: true, check: { isAvailable: true } })).toBe(
      "notes",
    );
  });
});

const T0 = 1_000_000;

test("checks at launch, then at most every few minutes", () => {
  expect(shouldCheck(null, T0)).toBe(true);
  expect(shouldCheck(T0, T0 + CHECK_EVERY_MS - 1)).toBe(false);
  expect(shouldCheck(T0, T0 + CHECK_EVERY_MS)).toBe(true);
});

test("prompts only when an update exists", () => {
  expect(shouldPrompt({ available: false, id: "a", snooze: null, now: T0 })).toBe(false);
  expect(shouldPrompt({ available: true, id: "a", snooze: null, now: T0 })).toBe(true);
});

test("remind me later: quiet for a few hours, then asks again", () => {
  const snooze = { id: "a", at: T0 };
  expect(shouldPrompt({ available: true, id: "a", snooze, now: T0 + 60_000 })).toBe(false);
  expect(shouldPrompt({ available: true, id: "a", snooze, now: T0 + SNOOZE_MS })).toBe(true);
});

test("a newer update asks straight away, even after remind me later", () => {
  const snooze = { id: "a", at: T0 };
  expect(shouldPrompt({ available: true, id: "b", snooze, now: T0 + 60_000 })).toBe(true);
});

test("never over the gate scanner, and only once signed in unless a build is required", () => {
  expect(promptAllowed({ signedIn: true, pathname: "/today" })).toBe(true);
  expect(promptAllowed({ signedIn: true, pathname: "/scan" })).toBe(false);
  expect(promptAllowed({ signedIn: true, pathname: "/scan", required: true })).toBe(false);
  expect(promptAllowed({ signedIn: false, pathname: "/sign-in" })).toBe(false);
  expect(promptAllowed({ signedIn: false, pathname: "/sign-in", required: true })).toBe(true);
});

test("an over-the-air update shows its download progress, then restarting", () => {
  const idle = { updating: false, pending: false, downloading: false, progress: 0 };
  expect(overTheAirProgress(idle)).toEqual({ bar: false, percent: null, label: "Updating…" });
  expect(overTheAirProgress({ ...idle, updating: true })).toEqual({
    bar: true,
    percent: null,
    label: "Downloading…",
  });
  expect(
    overTheAirProgress({ ...idle, updating: true, downloading: true, progress: 0.416 }),
  ).toEqual({ bar: true, percent: 42, label: "Downloading… 42%" });
  // Out-of-range or missing values never draw a broken bar.
  expect(
    overTheAirProgress({ ...idle, updating: true, downloading: true, progress: 7 }).percent,
  ).toBe(100);
  expect(
    overTheAirProgress({ ...idle, updating: true, downloading: true, progress: Number.NaN })
      .percent,
  ).toBeNull();
  // Already downloaded (or done downloading): only the restart is left.
  expect(overTheAirProgress({ ...idle, updating: true, pending: true })).toEqual({
    bar: false,
    percent: null,
    label: "Restarting…",
  });
});

describe("requiredSheetPhone (the hostel office number on the required-build sheet)", () => {
  const NOW = Date.parse("2026-12-31T15:00:00Z");
  const HOUR = 60 * 60_000;
  const trip: CachedOuting = {
    destination: "Market",
    left_at: new Date(NOW - 2 * HOUR).toISOString(),
    expected_return_at: new Date(NOW + 2 * HOUR).toISOString(),
    original_return_at: null,
    out_via: "self",
    office: { hostel: "A block", phone: "+919876543210" },
  };
  const kept = (outing: CachedOuting | null, savedAt = NOW - HOUR): TodayCache => ({
    v: 1,
    userId: "u1",
    savedAt,
    outing,
  });

  test("a fresh copy of an open trip with an office phone: that phone", () => {
    expect(requiredSheetPhone(kept(trip), NOW)).toBe("+919876543210");
  });

  test("late (past the return time) still shows the phone", () => {
    const late = { ...trip, expected_return_at: new Date(NOW - HOUR).toISOString() };
    expect(requiredSheetPhone(kept(late), NOW)).toBe("+919876543210");
  });

  test("nothing kept, on campus, or no phone on record: no number", () => {
    expect(requiredSheetPhone(null, NOW)).toBeNull();
    expect(requiredSheetPhone(kept(null), NOW)).toBeNull();
    expect(requiredSheetPhone(kept({ ...trip, office: null }), NOW)).toBeNull();
    expect(
      requiredSheetPhone(kept({ ...trip, office: { hostel: "A block", phone: null } }), NOW),
    ).toBeNull();
  });

  test("a copy older than the offline limit is too stale to show", () => {
    expect(requiredSheetPhone(kept(trip, NOW - TODAY_CACHE_MAX_AGE_MS), NOW)).toBe("+919876543210");
    expect(requiredSheetPhone(kept(trip, NOW - TODAY_CACHE_MAX_AGE_MS - 1), NOW)).toBeNull();
  });

  test("a home leave is kept until a day past its return time, as on Today offline", () => {
    const leave: CachedOuting = {
      ...trip,
      left_at: new Date(NOW - 72 * HOUR).toISOString(),
      expected_return_at: new Date(NOW + 24 * HOUR).toISOString(),
      home_leave: true,
    };
    // Saved three days ago: a trip copy that old is dropped, a leave copy still shows.
    expect(requiredSheetPhone(kept(leave, NOW - 72 * HOUR), NOW)).toBe("+919876543210");
    expect(requiredSheetPhone(kept({ ...trip }, NOW - 72 * HOUR), NOW)).toBeNull();
    // A day past the return time, the leave copy goes too.
    const back = Date.parse(leave.expected_return_at);
    expect(
      requiredSheetPhone(kept(leave, NOW - 72 * HOUR), back + TODAY_CACHE_MAX_AGE_MS + 1),
    ).toBeNull();
  });
});
