import { api, ApiError } from "@/lib/api";
import {
  accessToken,
  clearTokens,
  onSignedOut,
  refresh,
  SessionUnavailable,
  signedOutByServer,
  storedRefreshToken,
  storeTokens,
} from "@/lib/session";
import {
  AWAKE_DEADLINE_MS,
  noteAnswer,
  REFRESH_DEADLINE_MS,
  WAKING_DEADLINE_MS,
} from "@/lib/deadline";
import type { TokenPair } from "@/lib/types";

const mockStore = new Map<string, string>();

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockStore.delete(key)),
}));
jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));

function reply(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
globalThis.fetch = fetchMock as unknown as typeof fetch;

beforeEach(async () => {
  fetchMock.mockReset();
  await clearTokens("user");
  mockStore.set("lumiback.refresh", "r1");
});

test("concurrent callers share one refresh request (reusing a rotated token logs out)", async () => {
  let release!: (r: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

  const both = Promise.all([accessToken(), refresh(), accessToken()]);
  release(
    reply(200, { access_token: "a2", token_type: "bearer", expires_in: 900, refresh_token: "r2" }),
  );

  expect(await both).toEqual(["a2", "a2", "a2"]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ refresh_token: "r1" });
  expect(await storedRefreshToken()).toBe("r2");
  // The fresh access token is cached: no second request.
  expect(await accessToken()).toBe("a2");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe("a refresh that outlives its session", () => {
  const next = { access_token: "b1", token_type: "bearer", expires_in: 900, refresh_token: "rb" };

  /** Settle microtasks until the refresh under test has really sent its request. */
  async function untilSent(requests: number): Promise<void> {
    for (let i = 0; i < 50 && fetchMock.mock.calls.length < requests; i++) await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(requests);
  }

  test("never stores the old session's tokens over a new sign-in", async () => {
    let release!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const pending = refresh(); // started with the kept session's "r1"
    await untilSent(1);
    await storeTokens(next as TokenPair); // another student signs in meanwhile
    release(
      reply(200, {
        access_token: "a2",
        token_type: "bearer",
        expires_in: 900,
        refresh_token: "r2",
      }),
    );
    // Its callers began under the old session: they get nothing, never the new token.
    expect(await pending).toBeNull();
    expect(await storedRefreshToken()).toBe("rb");
    expect(await accessToken()).toBe("b1");
  });

  test("a refresh after the sign-in is its own request, with the new token", async () => {
    // The old one never answers (until its deadline, which these fake timers never reach).
    jest.useFakeTimers({ doNotFake: ["Date"] });
    fetchMock.mockReturnValueOnce(new Promise(() => undefined));
    const old = refresh().catch(() => undefined);
    await untilSent(1);
    await storeTokens(next as TokenPair);
    fetchMock.mockResolvedValueOnce(
      reply(200, {
        access_token: "b2",
        token_type: "bearer",
        expires_in: 900,
        refresh_token: "rc",
      }),
    );
    try {
      expect(await refresh()).toBe("b2");
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1].body))).toEqual({
        refresh_token: "rb",
      });
      // The old one gives up at its deadline and touches nothing of the new session.
      await jest.advanceTimersByTimeAsync(REFRESH_DEADLINE_MS);
      await old;
      expect(await storedRefreshToken()).toBe("rc");
    } finally {
      jest.useRealTimers();
    }
  });

  test("never signs the new session out when the old one is refused", async () => {
    const signedOut = jest.fn();
    const off = onSignedOut(signedOut);
    let release!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const pending = refresh();
    await untilSent(1);
    await storeTokens(next as TokenPair);
    release(reply(401, { detail: "revoked" })); // the sign-in ended the old login
    expect(await pending).toBeNull();
    expect(await storedRefreshToken()).toBe("rb");
    expect(signedOut).not.toHaveBeenCalled();
    off();
  });
});

test("a refused refresh token signs out", async () => {
  const signedOut = jest.fn();
  const off = onSignedOut(signedOut);
  fetchMock.mockResolvedValueOnce(reply(401, { detail: "revoked" }));

  expect(await refresh()).toBeNull();
  expect(await storedRefreshToken()).toBeNull();
  expect(signedOut).toHaveBeenCalledTimes(1);
  off();
});

test("server errors and offline are 'unavailable', not signed out: the token is kept", async () => {
  const signedOut = jest.fn();
  const off = onSignedOut(signedOut);
  fetchMock.mockResolvedValueOnce(reply(503));
  await expect(refresh()).rejects.toBeInstanceOf(SessionUnavailable);
  expect(await storedRefreshToken()).toBe("r1");

  fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
  await expect(accessToken()).rejects.toBeInstanceOf(SessionUnavailable);
  expect(await storedRefreshToken()).toBe("r1");
  expect(signedOut).not.toHaveBeenCalled();
  off();
});

describe("a refresh that never answers", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("is given up as unavailable: the token is kept and the next refresh is its own", async () => {
    const signedOut = jest.fn();
    const off = onSignedOut(signedOut);
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => undefined)); // a dead connection
    const pending = refresh().catch((e: unknown) => e);
    // Every caller shares it meanwhile (reusing a rotated token would end the login).
    const second = accessToken().catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(REFRESH_DEADLINE_MS);
    expect(await pending).toBeInstanceOf(SessionUnavailable);
    expect(await second).toBeInstanceOf(SessionUnavailable);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(await storedRefreshToken()).toBe("r1");
    expect(signedOut).not.toHaveBeenCalled();

    // No longer in flight: the next call asks again, with the kept token.
    fetchMock.mockResolvedValueOnce(
      reply(200, {
        access_token: "a4",
        token_type: "bearer",
        expires_in: 900,
        refresh_token: "r4",
      }),
    );
    expect(await refresh()).toBe("a4");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1].body))).toEqual({ refresh_token: "r1" });
    off();
  });

  // Review 2026-12-07: the server rotates the token before it answers, and treats the old one
  // sent again as theft (it ends the whole sign-in). A slow answer cut by a request deadline
  // made the next refresh resend it, so the refresh waits longer than any request does.
  function answersAfter(ms: number, tokens: TokenPair): void {
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => setTimeout(() => resolve(reply(200, tokens)), ms)),
    );
  }
  const rotated: TokenPair = {
    access_token: "a5",
    token_type: "bearer",
    expires_in: 900,
    refresh_token: "r5",
  };

  test("is waited for past a cold start, so a rotation the server made reaches the phone", async () => {
    const signedOut = jest.fn();
    const off = onSignedOut(signedOut);
    answersAfter(WAKING_DEADLINE_MS + 15_000, rotated);
    const pending = refresh();
    await jest.advanceTimersByTimeAsync(WAKING_DEADLINE_MS + 15_000);
    expect(await pending).toBe("a5");
    expect(await storedRefreshToken()).toBe("r5");
    expect(signedOut).not.toHaveBeenCalled();
    off();
  });

  test("is waited for past a request's deadline while the server is awake", async () => {
    noteAnswer();
    answersAfter(AWAKE_DEADLINE_MS + 10_000, rotated);
    const pending = refresh();
    await jest.advanceTimersByTimeAsync(AWAKE_DEADLINE_MS + 10_000);
    expect(await pending).toBe("a5");
    expect(await storedRefreshToken()).toBe("r5");
  });
});

describe("why the session ended", () => {
  test("a refused refresh says the server ended it, and the phone remembers that", async () => {
    const signedOut = jest.fn();
    const off = onSignedOut(signedOut);
    fetchMock.mockResolvedValueOnce(reply(401, { detail: "revoked" }));
    expect(await refresh()).toBeNull();
    expect(signedOut).toHaveBeenCalledWith("refused");
    // Kept across a restart: the location service may have got the refusal with no screen open.
    expect(await signedOutByServer()).toBe(true);
    off();
  });

  test("the student's own sign-out says so, and forgets an earlier refusal", async () => {
    await clearTokens("refused");
    const signedOut = jest.fn();
    const off = onSignedOut(signedOut);
    await clearTokens("user");
    expect(signedOut).toHaveBeenCalledWith("user");
    expect(await signedOutByServer()).toBe(false);
    off();
  });

  test("signing in again forgets the refusal", async () => {
    await clearTokens("refused");
    await storeTokens({
      access_token: "a1",
      token_type: "bearer",
      expires_in: 900,
      refresh_token: "r1",
    });
    expect(await signedOutByServer()).toBe(false);
  });
});

test("a new refresh can start once the previous one settled", async () => {
  fetchMock.mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(
    reply(200, {
      access_token: "a3",
      token_type: "bearer",
      expires_in: 900,
      refresh_token: "r3",
    }),
  );
  await expect(refresh()).rejects.toBeInstanceOf(SessionUnavailable);
  expect(await refresh()).toBe("a3");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a request begun before another sign-in never signs the new student out", async () => {
  await storeTokens({
    access_token: "a1",
    token_type: "bearer",
    expires_in: 900,
    refresh_token: "r1",
  }); // student A
  const signedOut = jest.fn();
  const off = onSignedOut(signedOut);
  let release!: (r: Response) => void;
  fetchMock
    .mockResolvedValueOnce(reply(401)) // A's access token is refused
    .mockResolvedValueOnce(
      reply(200, {
        access_token: "a2",
        token_type: "bearer",
        expires_in: 900,
        refresh_token: "r2",
      }),
    )
    .mockReturnValueOnce(new Promise((resolve) => (release = resolve))); // the retry
  const request = api("/sessions/s1").catch((error: unknown) => error);
  for (let i = 0; i < 200 && fetchMock.mock.calls.length < 3; i++) await Promise.resolve();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  await storeTokens({
    access_token: "b1",
    token_type: "bearer",
    expires_in: 900,
    refresh_token: "rb",
  });
  release(reply(401)); // the sign-in ended the old login
  expect(((await request) as ApiError).status).toBe(401);
  expect(await storedRefreshToken()).toBe("rb");
  expect(signedOut).not.toHaveBeenCalled();
  off();
});

test("a request begun before another sign-in is never renewed with the new session", async () => {
  await storeTokens({
    access_token: "a1",
    token_type: "bearer",
    expires_in: 900,
    refresh_token: "r1",
  }); // student A
  let release!: (r: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve))); // A's request
  const request = api("/sessions/s1").catch((error: unknown) => error);
  for (let i = 0; i < 200 && fetchMock.mock.calls.length < 1; i++) await Promise.resolve();
  await storeTokens({
    access_token: "b1",
    token_type: "bearer",
    expires_in: 900,
    refresh_token: "rb",
  }); // student B signs in while it runs
  release(reply(401));
  expect(((await request) as ApiError).status).toBe(401);
  expect(fetchMock).toHaveBeenCalledTimes(1); // no refresh of B's login, no retry with B's token
  expect(await storedRefreshToken()).toBe("rb");
});

test("opening the app offline is a network error (status 0), never a sign-out (401)", async () => {
  fetchMock.mockRejectedValue(new TypeError("Network request failed"));
  const failure = await api("/auth/me").catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(0);
  expect(await storedRefreshToken()).toBe("r1");
});
