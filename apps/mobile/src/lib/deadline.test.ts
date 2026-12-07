import {
  AWAKE_DEADLINE_MS,
  AWAKE_FOR_MS,
  DeadlinePassed,
  noteAnswer,
  requestDeadline,
  WAKING_DEADLINE_MS,
  withDeadline,
} from "@/lib/deadline";

describe("how long a request may take", () => {
  const now = 1_000_000_000_000;

  it("allows for a sleeping server until it has answered once", () => {
    expect(requestDeadline(now)).toBe(WAKING_DEADLINE_MS);
  });

  it("is short while the server answered recently (it is awake)", () => {
    noteAnswer(now);
    expect(requestDeadline(now + 1_000)).toBe(AWAKE_DEADLINE_MS);
    expect(requestDeadline(now + AWAKE_FOR_MS - 1)).toBe(AWAKE_DEADLINE_MS);
  });

  it("allows for a sleeping server again after a quiet spell", () => {
    noteAnswer(now);
    expect(requestDeadline(now + AWAKE_FOR_MS)).toBe(WAKING_DEADLINE_MS);
  });

  it("allows for a sleeping server when the clock went backwards", () => {
    noteAnswer(now);
    expect(requestDeadline(now - 60_000)).toBe(WAKING_DEADLINE_MS);
  });

  it("covers the free plan's cold start (about a minute) and stays under it when awake", () => {
    expect(WAKING_DEADLINE_MS).toBeGreaterThan(60_000);
    expect(AWAKE_DEADLINE_MS).toBeLessThanOrEqual(30_000);
    // Render sleeps after 15 quiet minutes: "awake" must end before that.
    expect(AWAKE_FOR_MS).toBeLessThan(15 * 60_000);
  });
});

describe("withDeadline", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("gives up on work that never settles, and aborts it", async () => {
    let signal: AbortSignal | undefined;
    const pending = withDeadline(5_000, (s) => {
      signal = s;
      return new Promise<never>(() => undefined); // ignores the signal: still ends
    });
    const settled = pending.catch((e: unknown) => e);
    jest.advanceTimersByTime(4_999);
    expect(signal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await settled).toBeInstanceOf(DeadlinePassed);
    expect(signal?.aborted).toBe(true);
  });

  it("passes on the result in time, and leaves no timer behind", async () => {
    await expect(withDeadline(5_000, async () => "ok")).resolves.toBe("ok");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("passes on the work's own failure", async () => {
    const boom = new Error("offline");
    await expect(withDeadline(5_000, async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(jest.getTimerCount()).toBe(0);
  });
});
