import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { armSafeReturn, clearSafeReturn, safeReturnFor } from "@/gate/intent";
import { AuthProvider, SIGN_OUT_SERVER_MS, SignUpPasswordNeeded, useAuth } from "@/lib/auth";
import { refusalWasChosen } from "@/lib/chosen-ending";
import { clearTokens } from "@/lib/session";

// Every step of signing out records itself here, so the tests can check the order.
const mockCalls: string[] = [];
const mockStopSending = jest.fn(async () => void mockCalls.push("stopSending"));

// The shares this phone is sending (read before the service stops).
const mockSendingShareIds = jest.fn(async (): Promise<string[]> => []);
// What GET /sessions/{id} says started the share: "app" (Share screen) or "outing" (safe return).
let mockShareSource = "app";
async function mockRecord(path: string, _options?: { body?: unknown }): Promise<unknown> {
  mockCalls.push(`api ${path}`);
  return path === "/sessions/s1" ? { id: "s1", source: mockShareSource } : undefined;
}
const mockApi = jest.fn(mockRecord);
// Everything written to SecureStore (where the session and the app's choices are kept).
const mockSecureWrites: string[] = [];
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureWrites.push(`${key}=${value}`);
  }),
  deleteItemAsync: jest.fn(async () => undefined),
}));
// The provider's listener for a forced sign-out (the server refused the session).
let mockSignedOutListener: ((reason: "user" | "refused") => void) | null = null;
// Whether the phone remembers the server ending the last session (session.signedOutByServer).
let mockSignedOutByServer = false;

jest.mock("@/location/task", () => ({
  stopSending: () => mockStopSending(),
  stopSendingSignedOut: jest.fn(async () => void mockCalls.push("stopSendingSignedOut")),
  sendingShareIds: () => mockSendingShareIds(),
}));
jest.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(mockStatus: number) {
      super(`HTTP ${mockStatus}`);
      this.status = mockStatus;
    }
  },
  api: (path: string, options?: { body?: unknown }) => mockApi(path, options),
}));

/** The body of the last request to this path. */
function bodyOf(path: string): Record<string, unknown> | undefined {
  const calls = mockApi.mock.calls.filter(([p]) => p === path);
  return calls.at(-1)?.[1]?.body as Record<string, unknown> | undefined;
}
// The refresh token the launch check finds: none by default (signed out at launch).
let mockStoredToken: string | null = null;
// Which sign-in is current: bumped by a sign-in and by clearing the tokens, as in session.ts.
let mockGeneration = 0;
jest.mock("@/lib/session", () => ({
  clearTokens: jest.fn(async () => {
    mockGeneration += 1;
    mockCalls.push("clearTokens");
  }),
  onSignedOut: (listener: (reason: "user" | "refused") => void) => {
    mockSignedOutListener = listener;
    return () => undefined;
  },
  sessionGeneration: () => mockGeneration,
  signedOutByServer: jest.fn(async () => mockSignedOutByServer),
  storedRefreshToken: jest.fn(async () => mockStoredToken),
  storeTokens: jest.fn(async () => {
    mockGeneration += 1;
    mockCalls.push("storeTokens");
  }),
}));
jest.mock("@/lib/office-filters", () => ({
  clearOfficeFilters: jest.fn(async () => void mockCalls.push("clearOfficeFilters")),
}));
jest.mock("@/notify/notify", () => ({
  syncPush: jest.fn(),
  syncReturnReminders: jest.fn(async () => void mockCalls.push("syncReturnReminders")),
}));
jest.mock("@/notify/push", () => ({
  forgetPushToken: jest.fn(async () => void mockCalls.push("forgetPushToken")),
  unregisterPush: jest.fn(async () => void mockCalls.push("unregisterPush")),
  watchPushToken: () => () => undefined,
}));

type Auth = ReturnType<typeof useAuth>;

async function mount(): Promise<{ auth: Auth; tree: ReactTestRenderer }> {
  let auth: Auth | undefined;
  function Probe(): ReactNode {
    auth = useAuth();
    return null;
  }
  let tree: ReactTestRenderer | undefined;
  // Async act: also settles the provider's launch check (no stored token: signed out).
  await act(async () => {
    tree = create(createElement(AuthProvider, null, createElement(Probe)));
  });
  return { auth: auth!, tree: tree! };
}

/** Mounts, and reads the provider's latest value (each render makes a new one). */
async function mountWithProbe(): Promise<{
  auth: Auth;
  tree: ReactTestRenderer;
  probe: () => Auth;
}> {
  let latest: Auth | undefined;
  function Probe(): ReactNode {
    latest = useAuth();
    return null;
  }
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = create(createElement(AuthProvider, null, createElement(Probe)));
  });
  return { auth: latest!, tree: tree!, probe: () => latest! };
}

// Most tests look only at what happens after launch: signed out on screen, with a stored
// session for signOut to end, and a clean record.
async function mountQuietly(): Promise<{ auth: Auth; tree: ReactTestRenderer }> {
  const mounted = await mount();
  mockStoredToken = "r1";
  mockCalls.length = 0;
  mockStopSending.mockClear();
  return mounted;
}

beforeEach(() => {
  mockCalls.length = 0;
  mockStopSending.mockClear();
  mockStopSending.mockImplementation(async () => void mockCalls.push("stopSending"));
  mockSendingShareIds.mockReset();
  mockSendingShareIds.mockResolvedValue([]);
  mockApi.mockReset();
  mockApi.mockImplementation(mockRecord);
  mockShareSource = "app";
  mockStoredToken = null;
  mockSignedOutByServer = false;
  clearSafeReturn();
});

describe("finishing a sign-up sends the password chosen for it", () => {
  // Audit run-17: someone else could register the address again with their own password, and
  // the student's code then created the account with it. The server now creates the account
  // only with the password sent along with the code.
  const SIGN_UP = {
    name: "Riya",
    email: " Riya@GEU.ac.in ",
    password: " pw from sign-up ",
    rollNo: "",
  };

  it("sends the password kept from sign-up, as typed, and signs in with it", async () => {
    const { auth, tree } = await mount();
    await act(async () => void (await auth.register(SIGN_UP)));
    expect(auth.hasSignUpPassword("riya@geu.ac.in")).toBe(true);
    await act(async () => {
      await auth.verify("riya@geu.ac.in", "482 915");
    });
    expect(bodyOf("/auth/verify-email")).toEqual({
      email: "riya@geu.ac.in",
      code: "482915",
      password: " pw from sign-up ",
    });
    expect(bodyOf("/auth/login")).toMatchObject({
      email: "riya@geu.ac.in",
      password: " pw from sign-up ",
    });
    expect(auth.hasSignUpPassword("riya@geu.ac.in")).toBe(false); // forgotten once used
    act(() => tree.unmount());
  });

  it("sends a password typed on the code screen and signs in with it", async () => {
    const { auth, tree } = await mount();
    expect(auth.hasSignUpPassword("riya@geu.ac.in")).toBe(false); // the app restarted
    await act(async () => {
      await auth.verify("riya@geu.ac.in", "482915", " typed again ");
    });
    expect(bodyOf("/auth/verify-email")?.password).toBe(" typed again ");
    expect(bodyOf("/auth/login")?.password).toBe(" typed again ");
    act(() => tree.unmount());
  });

  it("never sends one address's sign-up password with another's code", async () => {
    const { auth, tree } = await mount();
    await act(async () => void (await auth.register(SIGN_UP)));
    expect(auth.hasSignUpPassword("anna@geu.ac.in")).toBe(false);
    await act(async () => {
      await expect(auth.verify("anna@geu.ac.in", "482915")).rejects.toBeInstanceOf(
        SignUpPasswordNeeded,
      );
    });
    expect(bodyOf("/auth/verify-email")).toBeUndefined();
    expect(bodyOf("/auth/login")).toBeUndefined();
    act(() => tree.unmount());
  });

  it("asks for the password instead of sending a code without one", async () => {
    // The screen decided it had the password when it opened; if the kept one is gone or for
    // another address by the time the code is sent, nothing goes out without a password.
    const { auth, tree } = await mount();
    await act(async () => {
      await expect(auth.verify("riya@geu.ac.in", "482915")).rejects.toBeInstanceOf(
        SignUpPasswordNeeded,
      );
    });
    expect(bodyOf("/auth/verify-email")).toBeUndefined();
    act(() => tree.unmount());
  });

  it("keeps the password through a wrong code, so the retry sends it too", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    const { auth, tree } = await mount();
    await act(async () => void (await auth.register(SIGN_UP)));
    mockApi.mockRejectedValueOnce(new ApiError(400));
    await act(async () => {
      await expect(auth.verify("riya@geu.ac.in", "000000")).rejects.toBeInstanceOf(ApiError);
    });
    await act(async () => void (await auth.verify("riya@geu.ac.in", "482915")));
    expect(bodyOf("/auth/verify-email")?.password).toBe(" pw from sign-up ");
    act(() => tree.unmount());
  });

  it("keeps the password in memory only: nothing is written to storage", async () => {
    mockSecureWrites.length = 0;
    const { auth, tree } = await mount();
    await act(async () => void (await auth.register(SIGN_UP)));
    mockApi.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === "/auth/verify-email") throw new Error("offline");
      return mockRecord(path, options);
    });
    await act(async () => {
      await expect(auth.verify("riya@geu.ac.in", "482915")).rejects.toThrow("offline");
    });
    expect(mockSecureWrites.join(" ")).not.toContain("pw from sign-up");
    act(() => tree.unmount());
  });
});

describe("the launch check", () => {
  it("with no stored session, forgets what a session ended out of sight left behind", async () => {
    const id = armSafeReturn();
    const { tree } = await mount();
    expect(mockCalls).toEqual(expect.arrayContaining(["stopSending", "syncReturnReminders"]));
    expect(safeReturnFor({ intent: id })).toBe(false);
    act(() => tree.unmount());
  });

  it("keeps the session through a server error, as refresh does, and says it couldn't connect", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockStoredToken = "r1";
    mockApi.mockRejectedValue(new ApiError(503));
    const { auth, tree } = await mount();
    expect(mockCalls).not.toContain("clearTokens");
    expect(mockCalls).not.toContain("stopSending");
    expect(auth.status).toBe("offline");
    act(() => tree.unmount());
  });

  it("offline at launch keeps the student signed in, and a retry once back online opens the app", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockStoredToken = "r1";
    mockApi.mockRejectedValueOnce(new ApiError(0));
    let auth: Auth | undefined;
    function Probe(): ReactNode {
      auth = useAuth();
      return null;
    }
    let tree: ReactTestRenderer | undefined;
    await act(async () => {
      tree = create(createElement(AuthProvider, null, createElement(Probe)));
    });
    expect(auth!.status).toBe("offline");
    expect(mockCalls).not.toContain("clearTokens");
    expect(mockCalls).not.toContain("stopSending"); // a running safe-return share keeps going
    await act(async () => auth!.retry());
    expect(auth!.status).toBe("signedIn");
    act(() => tree!.unmount());
  });

  it("a retry that is still offline stays on the offline screen", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockStoredToken = "r1";
    mockApi.mockRejectedValue(new ApiError(0));
    let auth: Auth | undefined;
    function Probe(): ReactNode {
      auth = useAuth();
      return null;
    }
    let tree: ReactTestRenderer | undefined;
    await act(async () => {
      tree = create(createElement(AuthProvider, null, createElement(Probe)));
    });
    await act(async () => auth!.retry());
    expect(auth!.status).toBe("offline");
    act(() => auth!.switchAccount());
    expect(auth!.status).toBe("signedOut");
    expect(mockCalls).not.toContain("clearTokens"); // signIn forgets the kept session itself
    act(() => tree!.unmount());
  });

  it("signing in over a session kept through a server error forgets that student first", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockStoredToken = "r1";
    mockApi.mockRejectedValueOnce(new ApiError(503)); // the launch check's /auth/me
    const id = armSafeReturn(); // the kept student's, armed before the app was closed
    const { auth, tree } = await mount();
    act(() => auth.switchAccount());
    mockCalls.length = 0;
    await act(async () => auth.signIn("next@geu.ac.in", "pw"));
    expect(safeReturnFor({ intent: id })).toBe(false);
    expect(mockCalls).toEqual(expect.arrayContaining(["stopSending", "syncReturnReminders"]));
    // The kept login is ended on the server before the new one is stored.
    expect(mockCalls.indexOf("api /auth/logout")).toBeGreaterThanOrEqual(0);
    expect(mockCalls.indexOf("api /auth/logout")).toBeLessThan(mockCalls.indexOf("storeTokens"));
    act(() => tree.unmount());
  });

  it("a plain sign-in, with nothing kept, ends no session and stops nothing", async () => {
    const { auth, tree } = await mount();
    mockCalls.length = 0;
    await act(async () => auth.signIn("next@geu.ac.in", "pw"));
    expect(mockCalls).not.toContain("api /auth/logout");
    expect(mockCalls).not.toContain("stopSending");
    expect(mockCalls).toContain("storeTokens");
    act(() => tree.unmount());
  });

  it("ends the session when the server refuses it", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockStoredToken = "r1";
    mockApi.mockRejectedValue(new ApiError(401));
    const { tree } = await mount();
    expect(mockCalls).toContain("clearTokens");
    act(() => tree.unmount());
  });
});

describe("signing out ends the share on the server", () => {
  it("stops the share this phone is sending, after the service and before logout", async () => {
    mockSendingShareIds.mockResolvedValue(["s1"]);
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(mockCalls).toEqual([
      "stopSending",
      "syncReturnReminders",
      "api /sessions/s1",
      "api /sessions/s1/stop",
      "unregisterPush",
      "api /auth/logout",
      "clearTokens",
    ]);
    act(() => tree.unmount());
  });

  it("leaves a safe-return share running, so the contact's overdue email still comes", async () => {
    mockSendingShareIds.mockResolvedValue(["s1"]);
    mockShareSource = "outing";
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(mockCalls).toContain("stopSending"); // the phone itself stops sending
    expect(mockCalls.some((c) => c.endsWith("/stop"))).toBe(false);
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });

  it("lets the server decide when it can't tell what started the share", async () => {
    mockSendingShareIds.mockResolvedValue(["s1"]);
    mockApi.mockImplementation(async (path: string) => {
      mockCalls.push(`api ${path}`);
      if (path === "/sessions/s1") throw new Error("offline");
    });
    const { auth, tree } = await mountQuietly();
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(mockCalls.some((c) => c.endsWith("/stop"))).toBe(false);
    // The server ends it only if the app started it: a safe-return share keeps running.
    expect(bodyOf("/auth/logout/app-shares")).toEqual({ refresh_token: "r1", session_ids: ["s1"] });
    expect(mockCalls.indexOf("api /auth/logout/app-shares")).toBeLessThan(
      mockCalls.indexOf("api /auth/logout"),
    );
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });

  it("makes no stop request when the phone isn't sending", async () => {
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(mockCalls.some((c) => c.includes("/stop"))).toBe(false);
    act(() => tree.unmount());
  });

  it("still signs out when the server stop fails", async () => {
    mockSendingShareIds.mockResolvedValue(["s1"]);
    mockApi.mockImplementation(async (path: string) => {
      if (path.endsWith("/stop")) {
        mockCalls.push(`api ${path}`);
        throw new Error("offline");
      }
      return mockRecord(path);
    });
    const { auth, tree } = await mountQuietly();
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(mockCalls).toContain("api /auth/logout");
    // The stop didn't land: the share is ended with the refresh token before it is revoked.
    expect(bodyOf("/auth/logout/app-shares")).toEqual({ refresh_token: "r1", session_ids: ["s1"] });
    expect(mockCalls.indexOf("api /auth/logout/app-shares")).toBeLessThan(
      mockCalls.indexOf("api /auth/logout"),
    );
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });

  it("does not ask the server again for a share it stopped", async () => {
    mockSendingShareIds.mockResolvedValue(["s1"]);
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(mockCalls).toContain("api /sessions/s1/stop");
    expect(mockCalls).not.toContain("api /auth/logout/app-shares");
    act(() => tree.unmount());
  });

  it("still signs out when reading the stored share fails", async () => {
    mockSendingShareIds.mockRejectedValue(new Error("keystore locked"));
    const { auth, tree } = await mountQuietly();
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(mockCalls).toContain("stopSending");
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });

  // Audit: on a stalled connection sign-out waited for every server call (20 to 75 s each)
  // with the tokens still stored, so closing the app left the student signed in.
  describe("when the server does not answer", () => {
    /** GET /sessions/s1 stalls until the test answers it; every other call answers at once. */
    function shareAnswersLater(): () => void {
      let answer!: () => void;
      mockApi.mockImplementation(async (path: string, options?: { body?: unknown }) => {
        if (path !== "/sessions/s1") return mockRecord(path, options);
        mockCalls.push(`api ${path}`);
        return new Promise((resolve) => {
          answer = () => resolve({ id: "s1", source: "app" });
        });
      });
      return () => answer();
    }

    afterEach(() => jest.useRealTimers());

    it("signs out on the phone when the server never answers", async () => {
      mockSendingShareIds.mockResolvedValue(["s1"]);
      shareAnswersLater(); // never answered
      const { auth, tree } = await mountQuietly();
      jest.useFakeTimers();
      const done = auth.signOut();
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS - 1);
      expect(mockCalls).not.toContain("clearTokens");
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCalls).toContain("clearTokens");
      await expect(done).resolves.toBeUndefined();
      act(() => tree.unmount());
    });

    it("still revokes the refresh token after the deadline", async () => {
      mockSendingShareIds.mockResolvedValue(["s1"]);
      shareAnswersLater();
      const { auth, tree } = await mountQuietly();
      jest.useFakeTimers();
      const done = auth.signOut();
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS);
      await done;
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCalls).toContain("clearTokens");
      // The token stored when the wait ended, sent once. With the usual deadline, not the
      // sign-out's 8 s (audit run-26): nothing waits for it, and a sleeping server takes about
      // a minute to answer.
      expect(mockCalls.filter((c) => c === "api /auth/logout")).toHaveLength(1);
      expect(mockApi).toHaveBeenLastCalledWith("/auth/logout", {
        method: "POST",
        auth: false,
        body: { refresh_token: "r1" },
      });
      act(() => tree.unmount());
    });

    it("ends the share it could not stop, with the refresh token, before revoking it", async () => {
      mockSendingShareIds.mockResolvedValue(["s1"]);
      shareAnswersLater(); // never answered: no stop is ever sent
      const { auth, tree } = await mountQuietly();
      jest.useFakeTimers();
      const done = auth.signOut();
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS);
      await done;
      await jest.advanceTimersByTimeAsync(0);
      expect(mockApi).toHaveBeenCalledWith("/auth/logout/app-shares", {
        method: "POST",
        auth: false,
        body: { refresh_token: "r1", session_ids: ["s1"] },
      });
      expect(mockCalls.indexOf("api /auth/logout/app-shares")).toBeLessThan(
        mockCalls.indexOf("api /auth/logout"),
      );
      act(() => tree.unmount());
    });

    it("leaves a sign-in made during the wait alone", async () => {
      // A refusal signed this session out during the wait and another student signed in.
      mockSendingShareIds.mockResolvedValue(["s1"]);
      shareAnswersLater();
      const { auth, tree } = await mountQuietly();
      jest.useFakeTimers();
      const done = auth.signOut();
      await jest.advanceTimersByTimeAsync(1);
      mockGeneration += 2;
      mockStoredToken = "r2";
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS);
      await done;
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCalls).not.toContain("clearTokens");
      expect(mockCalls).not.toContain("api /auth/logout");
      expect(mockCalls).not.toContain("api /auth/logout/app-shares");
      act(() => tree.unmount());
    });

    it("still revokes on the server when clearing the stored token fails", async () => {
      shareAnswersLater();
      mockSendingShareIds.mockResolvedValue(["s1"]);
      const { auth, tree } = await mountQuietly();
      jest.mocked(clearTokens).mockRejectedValueOnce(new Error("keystore busy"));
      jest.useFakeTimers();
      const done = auth.signOut();
      const outcome = expect(done).rejects.toThrow("keystore busy");
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS);
      await outcome;
      await jest.advanceTimersByTimeAsync(0);
      expect(bodyOf("/auth/logout")).toEqual({ refresh_token: "r1" });
      act(() => tree.unmount());
    });

    it("does not unregister the next session's push token", async () => {
      mockSendingShareIds.mockResolvedValue(["s1"]);
      const answer = shareAnswersLater();
      const { auth, tree } = await mountQuietly();
      const signedOut = mockGeneration;
      jest.useFakeTimers();
      const done = auth.signOut();
      await jest.advanceTimersByTimeAsync(SIGN_OUT_SERVER_MS);
      await done;
      mockGeneration += 1; // someone signs in on the phone
      const logouts = mockCalls.filter((c) => c === "api /auth/logout").length;
      answer(); // the stalled share call finally comes back
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCalls).not.toContain("unregisterPush");
      expect(mockCalls).not.toContain("api /sessions/s1/stop");
      expect(mockCalls.filter((c) => c === "api /auth/logout")).toHaveLength(logouts);
      // Its server calls name the session they belong to, so api() refuses any still under way
      // once another one is current.
      expect(mockApi).toHaveBeenCalledWith("/sessions/s1", { session: signedOut });
      act(() => tree.unmount());
    });
  });
});

describe("a forced sign-out leaves nothing of the student on the phone", () => {
  it("stops sending, clears return reminders and forgets an armed intent", async () => {
    const id = armSafeReturn();
    const { tree } = await mountQuietly();
    await act(async () => mockSignedOutListener?.("refused"));
    expect(mockCalls).toEqual(
      expect.arrayContaining(["stopSendingSignedOut", "syncReturnReminders"]),
    );
    expect(safeReturnFor({ intent: id })).toBe(false);
    act(() => tree.unmount());
  });

  it("forgets the phone's push token, so it no longer counts as signed up for pushes", async () => {
    const { tree } = await mountQuietly();
    mockCalls.length = 0;
    await act(async () => mockSignedOutListener?.("refused"));
    expect(mockCalls).toContain("forgetPushToken");
    act(() => tree.unmount());
  });
});

describe("a sign-out the student didn't choose is explained", () => {
  it("the server ending the session stops sharing with a notice, and sign-in says why", async () => {
    const { tree, probe } = await mountWithProbe();
    expect(probe().signedOutByServer).toBe(false);
    mockCalls.length = 0; // the launch's own clean-up
    await act(async () => mockSignedOutListener?.("refused"));
    expect(mockCalls).toContain("stopSendingSignedOut");
    expect(mockCalls).not.toContain("stopSending");
    expect(probe().status).toBe("signedOut");
    expect(probe().signedOutByServer).toBe(true);
    act(() => tree.unmount());
  });

  it("a refusal at launch says why too", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    const session = jest.requireMock("@/lib/session");
    mockStoredToken = "r1";
    mockApi.mockRejectedValue(new ApiError(401));
    const { tree, probe } = await mountWithProbe();
    expect(session.clearTokens).toHaveBeenLastCalledWith("refused");
    // The mocked clearTokens fires no listener: the launch check sets the notice itself.
    expect(probe().signedOutByServer).toBe(true);
    act(() => tree.unmount());
  });

  it("a refusal while no screen was open is still explained at the next launch", async () => {
    mockSignedOutByServer = true; // the location service got it; the tokens are gone
    const { tree, probe } = await mountWithProbe();
    expect(probe().status).toBe("signedOut");
    expect(probe().signedOutByServer).toBe(true);
    act(() => tree.unmount());
  });

  it("the student's own sign-out says nothing and stops sharing quietly", async () => {
    const session = jest.requireMock("@/lib/session");
    const { auth, tree, probe } = await mountWithProbe();
    mockStoredToken = "r1";
    mockCalls.length = 0;
    await act(async () => {
      await auth.signOut();
      mockSignedOutListener?.("user");
    });
    expect(session.clearTokens).toHaveBeenLastCalledWith("user");
    expect(mockCalls).not.toContain("stopSendingSignedOut");
    expect(probe().signedOutByServer).toBe(false);
    act(() => tree.unmount());
  });

  it("deleting the account is the student's own choice too", async () => {
    const session = jest.requireMock("@/lib/session");
    const { auth, tree } = await mountQuietly();
    await auth.deleteAccount("pw");
    expect(session.clearTokens).toHaveBeenLastCalledWith("user");
    act(() => tree.unmount());
  });

  // Review 2026-12-07: a location fix on its way while the account is deleted gets a 401, and
  // its refused refresh read as the server signing the student out.
  describe("a refusal that lands while the account is being deleted", () => {
    function deleteAnswersLater(): (outcome: "deleted" | "refused") => void {
      const { ApiError } = jest.requireMock("@/lib/api");
      let answer!: (outcome: "deleted" | "refused") => void;
      mockApi.mockImplementation(async (path: string) => {
        if (path !== "/auth/delete-account") return mockRecord(path);
        return new Promise((resolve, reject) => {
          answer = (outcome) =>
            outcome === "deleted" ? resolve(undefined) : reject(new ApiError(409));
        });
      });
      return (outcome) => answer(outcome);
    }

    it("is the student's own doing once the account is gone: no notice", async () => {
      const answer = deleteAnswersLater();
      const { tree, probe } = await mountWithProbe();
      mockStoredToken = "r1";
      let deleted!: Promise<unknown>;
      await act(async () => {
        deleted = probe().deleteAccount("pw");
      });
      // A fix sent just before the delete went through comes back 401; its refresh is refused.
      const chosen = refusalWasChosen();
      await act(async () => mockSignedOutListener?.("refused"));
      await act(async () => {
        answer("deleted");
        await deleted;
      });
      expect(await chosen).toBe(true);
      expect(probe().signedOutByServer).toBe(false);
      act(() => tree.unmount());
    });

    it("is the server's when the delete was refused: sign-in says why", async () => {
      const answer = deleteAnswersLater();
      const { tree, probe } = await mountWithProbe();
      mockStoredToken = "r1";
      let deleted!: Promise<unknown>;
      await act(async () => {
        deleted = probe()
          .deleteAccount("pw")
          .catch((e: unknown) => e);
      });
      const chosen = refusalWasChosen();
      await act(async () => mockSignedOutListener?.("refused"));
      await act(async () => {
        answer("refused");
        await deleted;
      });
      expect(await chosen).toBe(false);
      expect(probe().signedOutByServer).toBe(true);
      act(() => tree.unmount());
    });
  });

  it("signing in again clears the notice", async () => {
    const { tree, probe } = await mountWithProbe();
    await act(async () => mockSignedOutListener?.("refused"));
    await act(async () => probe().signIn("next@geu.ac.in", "pw"));
    expect(probe().signedOutByServer).toBe(false);
    act(() => tree.unmount());
  });
});

describe("the office's remembered hostel and filter choices belong to one person", () => {
  it("a sign-out (forced or not) forgets them", async () => {
    const { tree } = await mountQuietly();
    await act(async () => mockSignedOutListener?.("refused"));
    expect(mockCalls).toContain("clearOfficeFilters");
    act(() => tree.unmount());
  });

  it("a new sign-in starts without them, before its tokens are stored", async () => {
    const { auth, tree } = await mount();
    mockCalls.length = 0;
    await act(async () => auth.signIn("next@geu.ac.in", "pw"));
    expect(mockCalls).toContain("clearOfficeFilters");
    expect(mockCalls.indexOf("clearOfficeFilters")).toBeLessThan(mockCalls.indexOf("storeTokens"));
    act(() => tree.unmount());
  });
});

describe("signing out forgets an armed safe-return intent", () => {
  it("signOut clears it", async () => {
    const id = armSafeReturn();
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(safeReturnFor({ intent: id })).toBe(false);
    act(() => tree.unmount());
  });

  it("deleteAccount clears it", async () => {
    const id = armSafeReturn();
    const { auth, tree } = await mountQuietly();
    await auth.deleteAccount("pw");
    expect(safeReturnFor({ intent: id })).toBe(false);
    act(() => tree.unmount());
  });
});

describe("signing out stops location sharing", () => {
  it("signOut stops the location service and its stored share before clearing the tokens", async () => {
    const { auth, tree } = await mountQuietly();
    await auth.signOut();
    expect(mockStopSending).toHaveBeenCalledTimes(1);
    expect(mockCalls.indexOf("stopSending")).toBeLessThan(mockCalls.indexOf("clearTokens"));
    expect(mockCalls).toContain("clearTokens");
    act(() => tree.unmount());
  });

  it("signOut still signs out when stopping the share fails", async () => {
    mockStopSending.mockImplementation(async () => {
      mockCalls.push("stopSending");
      throw new Error("location service gone");
    });
    const { auth, tree } = await mountQuietly();
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(mockCalls).toContain("stopSending");
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });

  it("deleteAccount stops sharing after the server deletes the account, before clearing tokens", async () => {
    const { auth, tree } = await mountQuietly();
    await auth.deleteAccount("pw");
    expect(mockCalls[0]).toBe("api /auth/delete-account");
    expect(mockStopSending).toHaveBeenCalledTimes(1);
    expect(mockCalls.indexOf("stopSending")).toBeLessThan(mockCalls.indexOf("clearTokens"));
    act(() => tree.unmount());
  });

  it("a refused deletion (out right now) stops nothing and passes on the server's reason", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    const { auth, tree } = await mountQuietly();
    const refused = Object.assign(new ApiError(409), {
      detail: "You're out right now. Tap back in first",
    });
    mockApi.mockImplementation(async (path: string) => {
      mockCalls.push(`api ${path}`);
      if (path === "/auth/delete-account") throw refused;
    });
    await expect(auth.deleteAccount("pw")).rejects.toBe(refused);
    expect(mockCalls).toEqual(["api /auth/delete-account"]);
    act(() => tree.unmount());
  });

  it("deleteAccount clears the return reminders once the account is gone", async () => {
    const { auth, tree } = await mountQuietly();
    await auth.deleteAccount("pw");
    expect(mockCalls).toContain("syncReturnReminders");
    act(() => tree.unmount());
  });

  it("deleteAccount still clears the tokens when stopping the share fails", async () => {
    mockStopSending.mockRejectedValue(new Error("location service gone"));
    const { auth, tree } = await mountQuietly();
    await expect(auth.deleteAccount("pw")).resolves.toBeUndefined();
    expect(mockCalls.at(-1)).toBe("clearTokens");
    act(() => tree.unmount());
  });
});
