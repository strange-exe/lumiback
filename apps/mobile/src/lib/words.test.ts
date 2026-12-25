import { inViaLabel, loadFailedText, outViaLabel, sentence, viaLabel } from "./words";

test("loadFailedText puts a full stop between the error and what comes next", () => {
  // Seen on the emulator 2026-11-25: "Not found Your trip..." ran two sentences together.
  expect(loadFailedText("Not found", "Your trip shows here.")).toBe(
    "Not found. Your trip shows here.",
  );
  expect(loadFailedText("You're offline.", "Your trip shows here.")).toBe(
    "You're offline. Your trip shows here.",
  );
  // The error's own ending is kept, not swapped for a full stop.
  expect(loadFailedText("Too many tries, wait a minute!", "Then try again.")).toBe(
    "Too many tries, wait a minute! Then try again.",
  );
  expect(loadFailedText("  Server error  ", "Try again.")).toBe("Server error. Try again.");
  expect(loadFailedText(null, "Try again.")).toBe("Something went wrong. Try again.");
  expect(loadFailedText("   ", "Try again.")).toBe("Something went wrong. Try again.");
});

test("sentence ends with exactly one full stop", () => {
  expect(sentence("Shopping at Pacific Mall")).toBe("Shopping at Pacific Mall.");
  expect(sentence("Shopping at Pacific Mall.")).toBe("Shopping at Pacific Mall.");
  expect(sentence("Movie!")).toBe("Movie.");
  expect(sentence("Dinner?  ")).toBe("Dinner.");
  // Only one is stripped: the rest is the student's own wording.
  expect(sentence("Wait...")).toBe("Wait...");
});

test("viaLabel is verified only for what the gate saw", () => {
  expect(viaLabel({ out_via: "gate", in_via: "gate" })).toEqual({
    label: "Verified at gate",
    verified: true,
  });
  expect(viaLabel({ out_via: "gate", in_via: "self" })).toEqual({
    label: "Out verified at gate",
    verified: true,
  });
  expect(viaLabel({ out_via: "gate", in_via: null }).label).toBe("Out verified at gate");
  expect(viaLabel({ out_via: "self", in_via: "gate" })).toEqual({
    label: "Self-reported",
    verified: false,
  });
  expect(viaLabel({ out_via: "self", in_via: null }).label).toBe("Self-reported");
});

test("viaLabel names returns the office recorded, and ones nobody recorded", () => {
  for (const out_via of ["gate", "self"] as const) {
    expect(viaLabel({ out_via, in_via: "staff" })).toEqual({
      label: "Recorded by the office",
      verified: false,
    });
    expect(viaLabel({ out_via, in_via: "unrecorded" })).toEqual({
      label: "Return time not recorded",
      verified: false,
    });
  }
});

test("outViaLabel and inViaLabel each say one direction only", () => {
  expect(outViaLabel("gate", "Main gate")).toBe("Verified at Main gate");
  expect(outViaLabel("gate", null)).toBe("Verified at gate");
  expect(outViaLabel("self", "Main gate")).toBe("Self-reported");
  expect(inViaLabel("staff")).toBe("Recorded by the office");
  expect(inViaLabel("unrecorded")).toBe("Return time not recorded");
  expect(inViaLabel("gate")).toBeNull();
  expect(inViaLabel("self")).toBeNull();
  expect(inViaLabel(null)).toBeNull();
});
