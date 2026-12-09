import { api, ApiError, detailOf, problemOf, SERVER_BUSY } from "@/lib/api";
import { refusedNewFields } from "@/notify/plan";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("@/lib/session", () => ({
  accessToken: jest.fn(async () => "token"),
  refresh: jest.fn(async () => "token"),
  clearTokens: jest.fn(async () => undefined),
  sessionGeneration: jest.fn(() => 1),
  SessionUnavailable: class extends Error {},
}));

const STALE = {
  detail: {
    code: "stale_outing",
    left_at: "2026-11-05T18:10:00+05:30",
    message:
      "Your outing from Thu 5 Nov was never closed. Are you coming back in, or going out now?",
  },
};

function reply(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
globalThis.fetch = fetchMock as unknown as typeof fetch;

describe("error details", () => {
  it("reads an object detail's message, and keeps its fields", () => {
    expect(detailOf(STALE, 409)).toBe(STALE.detail.message);
    expect(problemOf(STALE)).toEqual(STALE.detail);
  });

  it("keeps plain and validation details as before", () => {
    expect(detailOf({ detail: "You're already checked out." }, 409)).toBe(
      "You're already checked out.",
    );
    expect(problemOf({ detail: "You're already checked out." })).toBeNull();
    expect(detailOf({ detail: [{ msg: "Value error, Say when they came back" }] }, 422)).toBe(
      "Say when they came back",
    );
    expect(problemOf({ detail: [{ msg: "x" }] })).toBeNull();
  });

  it("falls back when an object detail isn't {code, message}", () => {
    expect(problemOf({ detail: { code: "x" } })).toBeNull();
    expect(problemOf({ detail: { message: 1, code: "x" } })).toBeNull();
    expect(problemOf(null)).toBeNull();
    expect(detailOf({ detail: { code: "x" } }, 409)).toBe("Something went wrong. Try again.");
    // A 429 without the API's body came from the hosting edge, not from the person's attempts.
    expect(detailOf({ detail: {} }, 429)).toBe(SERVER_BUSY);
    expect(detailOf(null, 429)).toBe(SERVER_BUSY);
    expect(detailOf({ detail: "Too many attempts. Try again later." }, 429)).toBe(
      "Too many attempts. Try again later.",
    );
  });
});

describe("api errors", () => {
  beforeEach(() => fetchMock.mockReset());

  it("carries the stale-outing question to the caller", async () => {
    fetchMock.mockResolvedValueOnce(reply(409, STALE));
    const failure = (await api("/gates/scan", { method: "POST", body: {} }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(409);
    expect(failure.detail).toBe(STALE.detail.message);
    expect(failure.problem).toEqual(STALE.detail);
  });

  it("has no problem for a plain sentence", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { detail: "Outing not found" }));
    const failure = (await api("/outings/x/correction", { method: "POST", body: {} }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.detail).toBe("Outing not found");
    expect(failure.problem).toBeNull();
  });

  /**
   * An API older than the app refuses a field it doesn't know, in the body main.py's
   * validation handler sends (type, loc, msg). The app then retries as its earlier release did
   * (push.ts, late-check.ts), so the error it gets must say exactly that and nothing wider.
   */
  it("lets the caller tell an unknown field apart from other refusals", async () => {
    const refused = (type: string, msg: string): Promise<unknown> => {
      fetchMock.mockResolvedValueOnce(
        reply(422, { detail: [{ type, loc: ["body", "safety"], msg }] }),
      );
      return api("/devices/push-token", { method: "POST", body: {} }).catch((e: unknown) => e);
    };
    expect(
      refusedNewFields(await refused("extra_forbidden", "Extra inputs are not permitted")),
    ).toBe(true);
    expect(refusedNewFields(await refused("bool_type", "Input should be a valid boolean"))).toBe(
      false,
    );
    expect(refusedNewFields(new Error("Extra inputs are not permitted"))).toBe(false);
  });
});

describe("a request pinned to the session it began in", () => {
  beforeEach(() => fetchMock.mockReset());

  it("is never sent once another sign-in (or a sign-out) has happened", async () => {
    // Help reads the session before waiting for a location fix: a switch meanwhile mustn't
    // send the alert as the next account.
    const failure = (await api("/outings/current/help", {
      method: "POST",
      body: {},
      session: 0, // sessionGeneration() is 1 now
    }).catch((e: unknown) => e)) as ApiError;
    expect(failure.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is sent as usual while the same session is signed in", async () => {
    fetchMock.mockResolvedValueOnce(reply(201, { office_told: 1 }));
    await expect(
      api("/outings/current/help", { method: "POST", body: {}, session: 1 }),
    ).resolves.toEqual({ office_told: 1 });
  });
});

describe("a turned-off account", () => {
  const session = jest.requireMock<{ refresh: jest.Mock; clearTokens: jest.Mock }>("@/lib/session");
  const OFF = "This account has been turned off. Ask your hostel office to turn it back on.";

  beforeEach(() => {
    fetchMock.mockReset();
    session.refresh.mockClear();
    session.clearTokens.mockClear();
  });

  it("gets sign-in's 403 as the server words it, with no refresh", async () => {
    fetchMock.mockResolvedValueOnce(reply(403, { detail: OFF }));
    const failure = (await api("/auth/login", { method: "POST", auth: false, body: {} }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(failure.status).toBe(403);
    expect(failure.detail).toBe(OFF);
    expect(session.refresh).not.toHaveBeenCalled();
  });

  it("ends the session when it's turned off while signed in (refresh refused)", async () => {
    // session.refresh clears the stored tokens itself on a refusal and returns null.
    session.refresh.mockResolvedValueOnce(null);
    fetchMock.mockResolvedValueOnce(reply(401, { detail: "Not signed in" }));
    const failure = (await api("/admin/overview").catch((e: unknown) => e)) as ApiError;
    expect(failure.status).toBe(401);
    expect(failure.detail).toBe("Please sign in again.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clears the tokens when the retry is refused too", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(401, { detail: "Not signed in" }))
      .mockResolvedValueOnce(reply(401, { detail: "Not signed in" }));
    const failure = (await api("/admin/overview").catch((e: unknown) => e)) as ApiError;
    expect(failure.status).toBe(401);
    expect(session.clearTokens).toHaveBeenCalledTimes(1);
  });
});
