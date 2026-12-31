import {
  afterStaleAnswer,
  answersAfter,
  answersCarry,
  blockedTapCopy,
  checkoutNotice,
  confirmCopy,
  doneCopy,
  gateCode,
  LINK_KEPT_MS,
  linkRanOut,
  phaseForNewLink,
  refusal,
  rescanMessage,
  rescanPrompt,
  scanBody,
  scanQuestion,
  STALE_RESEND_MS,
  staleOuting,
  startPhase,
  toFix,
} from "@/gate/scan";

describe("answers kept for the next scan (audit run-21 hardening)", () => {
  it("carry only from the rescan prompt, when the code ran out while the student chose", () => {
    expect(answersCarry(rescanPrompt("leave"))).toBe(true);
  });

  it("never from any other refusal, a new link, a finished scan or the camera", () => {
    expect(answersCarry(refusal(422, "Too far from the gate."))).toBe(false);
    expect(answersCarry(refusal(0, ""))).toBe(false);
    expect(answersCarry(startPhase("not a gate"))).toBe(false);
    expect(answersCarry({ kind: "camera" })).toBe(false);
    expect(answersCarry({ kind: "done" })).toBe(false);
  });

  it("every event drops them except Scan again from the rescan prompt", () => {
    const prompt = rescanPrompt("in");
    expect(answersAfter("scanAgain", prompt)).toBe("keep");
    expect(answersAfter("scanAgain", refusal(422, "Outside outing hours."))).toBe("drop");
    expect(answersAfter("scanAgain", { kind: "done" })).toBe("drop");
    for (const event of ["scanned", "refused", "noFix", "newLink"] as const) {
      expect(answersAfter(event, prompt)).toBe("drop");
    }
  });

  it("the prompt says what the kept answer will do", () => {
    expect(rescanPrompt("leave")).toMatchObject({
      kind: "refused",
      message: rescanMessage("leave"),
      retry: true,
      fallback: false,
    });
  });
});

describe("stale outing at the gate", () => {
  const fix = { lat: 30.27, lng: 78.0, accuracy_m: 8, mocked: false };

  it("always tells the server this app can answer the stale-outing question", () => {
    expect(scanBody("QR", fix, false)).toEqual({
      qr: "QR",
      ...fix,
      safe_return: false,
      ask_if_stale: true,
      ask_if_leave: true,
    });
    expect(scanBody("QR", fix, true)).not.toHaveProperty("intent");
  });

  it("resends the same scan with the answer, still asking", () => {
    expect(scanBody("QR", fix, true, "out")).toEqual({
      qr: "QR",
      ...fix,
      safe_return: true,
      ask_if_stale: true,
      ask_if_leave: true,
      intent: "out",
    });
    expect(scanBody("QR", fix, false, "in")).toMatchObject({ intent: "in", ask_if_stale: true });
  });

  it("recognises the question only in a 409 with the stale_outing code", () => {
    const problem = {
      code: "stale_outing",
      left_at: "2026-11-05T18:10:00+05:30",
      message:
        "Your outing from Thu 5 Nov was never closed. Are you coming back in, or going out now?",
    };
    expect(staleOuting({ status: 409, problem })).toEqual({
      message: problem.message,
      leftAt: "2026-11-05T18:10:00+05:30",
    });
    expect(staleOuting({ status: 422, problem })).toBeNull();
    expect(staleOuting({ status: 409, problem: null })).toBeNull();
    expect(staleOuting({ status: 409, problem: { code: "other", message: "x" } })).toBeNull();
    expect(staleOuting({ status: 409, problem: { code: "stale_outing", message: "m" } })).toEqual({
      message: "m",
      leftAt: null,
    });
  });

  it("resends while the code is still good, else asks for a fresh scan", () => {
    const readAt = 1_000_000;
    expect(afterStaleAnswer(readAt, readAt + 5_000)).toBe("resend");
    expect(afterStaleAnswer(readAt, readAt + STALE_RESEND_MS)).toBe("resend");
    expect(afterStaleAnswer(readAt, readAt + STALE_RESEND_MS + 1)).toBe("rescan");
    // A code is good for at least 40 s after it's read: the resend window stays inside that.
    expect(STALE_RESEND_MS).toBeLessThan(40_000);
  });
});

describe("home leave or short trip at the gate", () => {
  const fix = { lat: 30.27, lng: 78.0, accuracy_m: 8, mocked: false };
  const problem = {
    code: "leave_or_trip",
    leave: { id: "l1", start_day: "2026-12-19", end_day: "2026-12-21" },
    message:
      "You have home leave booked until Mon 21 Dec. Are you leaving for home, or going on a short trip?",
  };

  it("always tells the server this app can answer the leave question", () => {
    expect(scanBody("QR", fix, false)).toMatchObject({ ask_if_leave: true, ask_if_stale: true });
    expect(scanBody("QR", fix, false)).not.toHaveProperty("purpose");
  });

  it("resends with the answer, keeping a stale-outing answer given first", () => {
    expect(scanBody("QR", fix, false, null, "leave")).toEqual({
      qr: "QR",
      ...fix,
      safe_return: false,
      ask_if_stale: true,
      ask_if_leave: true,
      purpose: "leave",
    });
    expect(scanBody("QR", fix, true, "out", "trip")).toMatchObject({
      intent: "out",
      purpose: "trip",
      safe_return: true,
    });
  });

  it("recognises each question only in a 409 with its code", () => {
    expect(scanQuestion({ status: 409, problem })).toEqual({
      kind: "leave",
      message: problem.message,
      endDay: "2026-12-21",
    });
    expect(scanQuestion({ status: 422, problem })).toBeNull();
    expect(scanQuestion({ status: 409, problem: null })).toBeNull();
    expect(scanQuestion({ status: 409, problem: { code: "leave_or_trip", message: "m" } })).toEqual(
      { kind: "leave", message: "m", endDay: null },
    );
    expect(
      scanQuestion({
        status: 409,
        problem: { code: "stale_outing", left_at: "2026-11-05T18:10:00+05:30", message: "s" },
      }),
    ).toEqual({ kind: "stale", message: "s", leftAt: "2026-11-05T18:10:00+05:30" });
    expect(scanQuestion({ status: 409, problem: { code: "other", message: "x" } })).toBeNull();
  });

  it("asks for a fresh scan in words that match the answer", () => {
    expect(rescanMessage("in")).toMatch(/to tap in\.$/);
    expect(rescanMessage("out")).toMatch(/to go out\.$/);
    expect(rescanMessage("leave")).toMatch(/to start your home leave\.$/);
    expect(rescanMessage("trip")).toMatch(/to go on your trip\.$/);
  });
});

describe("doneCopy", () => {
  const fmt = {
    time: (iso: string) => `<${iso.slice(11, 16)}>`,
    stamp: (iso: string) => `<${iso.slice(0, 16)}>`,
  };
  const outing = {
    expected_return_at: "2026-12-21T21:30:00+05:30",
    late_minutes: 0,
    home_leave: null,
  };
  const leave = { id: "l1", start_day: "2026-12-19", end_day: "2026-12-21" };

  it("says an ordinary trip as before", () => {
    expect(doneCopy({ direction: "out", gate: "North Gate", outing }, fmt)).toEqual({
      title: "You're out",
      detail: "Tapped out at North Gate. Back by <21:30>.",
    });
    expect(doneCopy({ direction: "in", gate: "North Gate", outing }, fmt)).toEqual({
      title: "Welcome back",
      detail: "Tapped in at North Gate. Your trip is closed.",
    });
    expect(
      doneCopy(
        { direction: "in", gate: "North Gate", outing: { ...outing, late_minutes: 25 } },
        fmt,
      ).detail,
    ).toBe("Tapped in at North Gate, 25 min late. This is recorded as late.");
  });

  it("says a home leave started, with the day it's due back", () => {
    expect(
      doneCopy(
        { direction: "out", gate: "North Gate", outing: { ...outing, home_leave: leave } },
        fmt,
      ),
    ).toEqual({
      title: "Home leave started",
      detail: "Tapped out at North Gate. Back by <2026-12-21T21:30>.",
    });
  });

  it("says the leave is closed on the way back in, late or not", () => {
    expect(
      doneCopy(
        { direction: "in", gate: "North Gate", outing: { ...outing, home_leave: leave } },
        fmt,
      ),
    ).toEqual({ title: "Welcome back", detail: "Tapped in at North Gate. Your leave is closed." });
    expect(
      doneCopy(
        {
          direction: "in",
          gate: "North Gate",
          outing: { ...outing, home_leave: leave, late_minutes: 90 },
        },
        fmt,
      ).detail,
    ).toBe(
      "Tapped in at North Gate, 1 h 30 min late. This is recorded as late. Your leave is closed.",
    );
  });
});

describe("checkoutNotice", () => {
  const leave = { id: "l1", start_day: "2026-12-19", end_day: "2026-12-21" };

  // Safe return is ticked on Today before the gate asks "home leave or short trip?", so the
  // tick can arrive with a leave. A leave never starts safe return: no session id, by design.
  it("never blames the email limit when a home leave started with safe return ticked", () => {
    const notice = checkoutNotice(true, { safe_return_session_id: null, home_leave: leave }, null);
    expect(notice).toMatch(/^Safe return doesn't run on home leave/);
    expect(notice).not.toMatch(/too many/);
  });

  it("says nothing on a leave when safe return wasn't ticked", () => {
    expect(
      checkoutNotice(false, { safe_return_session_id: null, home_leave: leave }, null),
    ).toBeNull();
  });

  it("is the usual safe-return notice on an ordinary trip", () => {
    expect(checkoutNotice(true, { safe_return_session_id: null, home_leave: null }, null)).toMatch(
      /too many safe-return emails/,
    );
    expect(checkoutNotice(true, { safe_return_session_id: null }, null)).toMatch(/too many/);
    expect(checkoutNotice(true, { safe_return_session_id: "s1" }, "started")).toBeNull();
    expect(checkoutNotice(true, { safe_return_session_id: "s1" }, "denied")).toMatch(
      /Allow location/,
    );
  });
});

const GATE = "61c6a6d7-178a-4cee-ac83-b5c43bb6f783";

describe("startPhase", () => {
  it("opens the camera when no code came with the screen", () => {
    expect(startPhase(undefined)).toEqual({ kind: "camera" });
    expect(startPhase("")).toEqual({ kind: "camera" });
  });

  // Window 89570238 is the 20 seconds up to SHOWN_UNTIL (gate_codes.py: window_ends_at).
  const SHOWN_UNTIL = (89570238 + 1) * 20_000;
  const link = `https://lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`;
  const ranOut = {
    kind: "refused",
    message: "That gate code has run out. Scan the gate screen again.",
    retry: true,
    fallback: true,
  };

  it("asks before using a code that arrived by link: nothing is checked or sent yet", () => {
    expect(startPhase(link, SHOWN_UNTIL)).toEqual({ kind: "confirm", qr: link });
    expect(startPhase(`  ${GATE}.1.ABCDEFGHJK `, 30_000)).toEqual({
      kind: "confirm",
      qr: `${GATE}.1.ABCDEFGHJK`,
    });
  });

  it("offers the camera, not the confirm step, for a linked code that ran out long ago", () => {
    // A gate link opened again from the camera's history or a message: the server would refuse
    // it after a location check for nothing. Scan again (retry) reads the code showing now.
    expect(startPhase(link, SHOWN_UNTIL + LINK_KEPT_MS + 1)).toEqual(ranOut);
    expect(startPhase(link, SHOWN_UNTIL + 24 * 3600_000)).toEqual(ranOut);
    expect(startPhase(link)).toEqual(ranOut); // today, long after that window
    expect(startPhase(`${link}?utm=x`, SHOWN_UNTIL + 24 * 3600_000)).toEqual(ranOut);
    expect(ranOut.message).not.toMatch(/—/);
  });

  it("leaves a code the server might still take to the server, slow or fast phone clock", () => {
    // The server takes a code for about a minute after its window. A phone clock up to
    // LINK_KEPT_MS fast, or any amount slow, must not turn a fresh code away here.
    expect(LINK_KEPT_MS).toBeGreaterThanOrEqual(3 * 60_000);
    for (const now of [
      SHOWN_UNTIL - 3600_000,
      SHOWN_UNTIL - 20_000,
      SHOWN_UNTIL + 60_000,
      SHOWN_UNTIL + LINK_KEPT_MS,
    ]) {
      expect(startPhase(link, now)).toEqual({ kind: "confirm", qr: link });
      expect(linkRanOut(link, now)).toBe(false);
    }
    expect(linkRanOut(link, SHOWN_UNTIL + LINK_KEPT_MS + 1)).toBe(true);
    expect(linkRanOut("https://example.com/menu", SHOWN_UNTIL)).toBe(false);
  });

  it("refuses a link that isn't a gate code", () => {
    expect(startPhase("https://example.com/menu")).toEqual({
      kind: "refused",
      message: "That link isn't a Lumiback gate code.",
      retry: true,
      fallback: true,
    });
  });
});

describe("phaseForNewLink", () => {
  const first = `${GATE}.1.ABCDEFGHJK`;
  const second = `${GATE}.2.ABCDEFGHJK`;

  // Windows 1 and 2 were shown in the first minute of 1970: `NOW` is while they are current.
  const NOW = 45_000;

  it("asks again for a new linked code on an open screen, never with safe return", () => {
    for (const shown of ["camera", "confirm", "refused", "done"] as const) {
      expect(phaseForNewLink(first, second, shown, NOW)).toEqual({
        phase: { kind: "confirm", qr: second },
        safeReturn: false,
      });
    }
    // The screen was opened for the camera, then a link arrived.
    expect(phaseForNewLink(undefined, first, "camera", NOW)).toEqual({
      phase: { kind: "confirm", qr: first },
      safeReturn: false,
    });
  });

  it("says so when the new linked code ran out long ago, with Scan again", () => {
    expect(phaseForNewLink(first, second, "confirm")).toEqual({
      phase: {
        kind: "refused",
        message: "That gate code has run out. Scan the gate screen again.",
        retry: true,
        fallback: true,
      },
      safeReturn: false,
    });
  });

  it("refuses a new link that isn't a gate code instead of waiting forever", () => {
    expect(phaseForNewLink(first, "https://example.com/menu", "confirm")).toEqual({
      phase: {
        kind: "refused",
        message: "That link isn't a Lumiback gate code.",
        retry: true,
        fallback: true,
      },
      safeReturn: false,
    });
  });

  it("changes nothing for the same code, a cleared code, or while a check is running", () => {
    expect(phaseForNewLink(first, first, "confirm")).toBeNull();
    expect(phaseForNewLink(first, undefined, "camera")).toBeNull();
    expect(phaseForNewLink(first, "", "camera")).toBeNull();
    expect(phaseForNewLink(first, second, "checking")).toBeNull();
  });
});

describe("confirmCopy", () => {
  it("names the direction once it's known, and stays neutral before", () => {
    expect(confirmCopy(null).title).toBe("Check in or out at this gate?");
    expect(confirmCopy(false).title).toBe("Tap out at this gate?");
    expect(confirmCopy(true).title).toBe("Tap back in at this gate?");
    expect(confirmCopy(false).action).toBe("Tap out");
    expect(confirmCopy(true).action).toBe("Tap in");
    expect(confirmCopy(null).action).toBe("Continue");
  });
});

describe("blockedTapCopy", () => {
  it("says the tap was refused, why, and what to do next, in plain words", () => {
    expect(blockedTapCopy).toMatch(/didn't count/);
    expect(blockedTapCopy).toMatch(/another app is showing something over Lumiback/);
    expect(blockedTapCopy).toMatch(/then tap again\.$/);
    expect(blockedTapCopy).not.toMatch(/overlay attack|tapjack|FLAG_|obscured/i);
  });
});

describe("gateCode", () => {
  it("accepts the kiosk's URL and the bare triple", () => {
    for (const text of [
      `https://lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `http://localhost:3000/g/${GATE}.1.ABCDEFGHJK`,
      `${GATE}.89570238.MMTP1QMYEA`,
      `  https://lumiback.abhinesh.codes/g/${GATE}.89570238.mmtp1qmyea  `,
      `https://lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA?utm=x`,
    ]) {
      expect(gateCode(text)).toBe(text.trim());
    }
  });

  it("rejects anything else", () => {
    for (const text of [
      "",
      "https://example.com/menu",
      "WIFI:S:Hostel;T:WPA;P:secret;;",
      `https://lumiback.abhinesh.codes/g/${GATE}.89570238.SHORT`,
      `https://lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEAX`,
      `https://lumiback.abhinesh.codes/x/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumiback.abhinesh.codes/g/not-a-uuid.1.MMTP1QMYEA`,
    ]) {
      expect(gateCode(text)).toBeNull();
    }
  });
});

describe("toFix", () => {
  it("passes coordinates, accuracy and the mock flag through", () => {
    expect(
      toFix({ coords: { latitude: 30.2687, longitude: 77.9947, accuracy: 12 }, mocked: true }),
    ).toEqual({ lat: 30.2687, lng: 77.9947, accuracy_m: 12, mocked: true });
  });

  it("treats unknown accuracy as poor and a missing mock flag as false", () => {
    expect(toFix({ coords: { latitude: 1, longitude: 2, accuracy: null } })).toEqual({
      lat: 1,
      lng: 2,
      accuracy_m: 9_999,
      mocked: false,
    });
  });
});

describe("refusal", () => {
  it("passes on the outing rules' reason, without offering to log the trip instead", () => {
    expect(refusal(422, "Weekday outings end at 8:00 PM. Try again tomorrow.")).toEqual({
      kind: "refused",
      message: "Weekday outings end at 8:00 PM. Try again tomorrow.",
      retry: true,
      fallback: false,
    });
  });

  it("lets the student scan again when it might work next time", () => {
    expect(refusal(422, "You're about 300 m from North Gate.")).toEqual({
      kind: "refused",
      message: "You're about 300 m from North Gate.",
      retry: true,
      fallback: false,
    });
    expect(refusal(0, "")).toMatchObject({ kind: "refused", retry: true });
  });

  it("offers the fallback only when the scan itself couldn't be checked", () => {
    expect(refusal(0, "")).toMatchObject({ retry: true, fallback: true });
    expect(refusal(503, "Service unavailable")).toMatchObject({ retry: true, fallback: true });
    expect(refusal(403, "Not allowed")).toMatchObject({ fallback: false });
  });

  it("says a read-only refusal plainly, with no retry (a developer viewing as a student)", () => {
    expect(refusal(403, "Read-only while viewing as another role")).toEqual({
      kind: "refused",
      message: "Read-only while viewing as another role",
      retry: false,
      fallback: false,
    });
  });

  it("doesn't offer a retry for a double scan", () => {
    expect(refusal(409, "You just scanned.")).toEqual({
      kind: "refused",
      message: "You just scanned.",
      retry: false,
      fallback: false,
    });
  });
});
