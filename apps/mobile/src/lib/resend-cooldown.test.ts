import { cooldownText, RESEND_COOLDOWN_S, secondsLeft } from "./resend-cooldown";

const SENT = 1_000_000;

describe("secondsLeft", () => {
  it("has no wait before anything was sent", () => {
    expect(secondsLeft(null, SENT)).toBe(0);
  });

  it("counts whole seconds down from the last send, then stops at zero", () => {
    expect(RESEND_COOLDOWN_S).toBe(30);
    expect(secondsLeft(SENT, SENT)).toBe(30);
    expect(secondsLeft(SENT, SENT + 100)).toBe(30); // rounded up
    expect(secondsLeft(SENT, SENT + 29_001)).toBe(1);
    expect(secondsLeft(SENT, SENT + 30_000)).toBe(0);
    expect(secondsLeft(SENT, SENT + 90_000)).toBe(0);
  });

  it("never waits longer than the cooldown when the clock moved back", () => {
    expect(secondsLeft(SENT, SENT - 60_000)).toBe(30);
  });
});

describe("cooldownText", () => {
  it("says the wait in plain words", () => {
    expect(cooldownText(0)).toBe("");
    expect(cooldownText(1)).toBe("You can ask again in 1 second.");
    expect(cooldownText(25)).toBe("You can ask again in 25 seconds.");
  });
});
