import { Platform } from "react-native";

import { hasPushToken, registerPush, unregisterPush } from "@/notify/push";

/**
 * A registration still on its way when the student signs out must not leave the token stored
 * on the phone afterwards: the location task would then skip its local alerts, believing the
 * server still pushes to this phone.
 */

// jest.mock factories are hoisted: they may read only `mock`-prefixed variables, when called.
const mockStore = new Map<string, string>();
let mockGeneration = 1;
let mockSignOutDuringRequest = false;

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockStore.delete(key)),
}));
jest.mock("expo-constants", () => ({ expoConfig: { extra: { eas: { projectId: "p" } } } }));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: "ExponentPushToken[test]" })),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  addPushTokenListener: jest.fn(),
}));
jest.mock("@/lib/api", () => ({
  api: jest.fn(async () => {
    if (mockSignOutDuringRequest) mockGeneration += 1; // clearTokens() bumps the generation
  }),
}));
jest.mock("@/lib/session", () => ({ sessionGeneration: () => mockGeneration }));
jest.mock("@/lib/view-as", () => ({ loadViewAs: jest.fn(async () => null) }));
jest.mock("@/lib/prefs", () => ({
  loadPrefs: jest.fn(async () => ({
    followRequests: true,
    returnReminders: true,
    shareStatus: true,
    hostelBoard: false,
  })),
}));

// The channels are made once per app run (channels.test.ts covers them): here only whether
// they were made matters.
jest.mock("@/notify/channels", () => ({ ensureChannels: jest.fn(async () => undefined) }));

const { ensureChannels } = jest.requireMock<{ ensureChannels: jest.Mock }>("@/notify/channels");
const { api } = jest.requireMock<{ api: jest.Mock }>("@/lib/api");

function lastBody(): Record<string, unknown> {
  const call = api.mock.calls.at(-1) as [string, { body: Record<string, unknown> }];
  expect(call[0]).toBe("/devices/push-token");
  return call[1].body;
}

beforeEach(() => {
  mockStore.clear();
  mockSignOutDuringRequest = false;
  jest.replaceProperty(Platform, "OS", "android");
});

afterEach(() => jest.restoreAllMocks());

it("stores the token once the server has it", async () => {
  await registerPush();
  expect(await hasPushToken()).toBe(true);
});

/**
 * The hostel board's pushes name the "hostel-board" channel. A phone where that channel
 * couldn't be made would draw them in a fallback channel the student can't mute, so the
 * server pushes board posts only to phones that say `board: true`.
 */
it("tells the server board=false when the channels can't be made, and true once they are", async () => {
  ensureChannels.mockRejectedValueOnce(new Error("no"));
  await registerPush();
  expect(lastBody()).toMatchObject({ board: false, draws_updates: true });
  await registerPush();
  expect(lastBody()).toMatchObject({ board: true });
});

/**
 * Safety messages name the "safety-alerts" channel only for phones that say `safety: true`;
 * the rest get them on "Return reminders", which older apps made. `draws_checks`: this app
 * draws the late check itself (update-task.ts), with its answer buttons.
 */
it("tells the server whether the Safety alerts channel exists, and that it draws the late check", async () => {
  ensureChannels.mockRejectedValueOnce(new Error("no"));
  await registerPush();
  expect(lastBody()).toMatchObject({ safety: false, draws_checks: true });
  await registerPush();
  expect(lastBody()).toMatchObject({ safety: true, draws_checks: true });
});

/**
 * The app can reach phones before the API that knows `safety` and `draws_checks` is deployed:
 * that API refuses unknown fields (422 extra_forbidden), and the phone would get no pushes at
 * all, safety alerts included. It registers again as the earlier app did.
 */
/** A 422 the way ApiError carries it: the detail sentence and the validation list. */
function refusal(type: string, msg: string): Error {
  return Object.assign(new Error("422"), {
    status: 422,
    detail: msg,
    issues: [{ type, loc: ["body", "safety"], msg }],
  });
}

it("registers without the new fields when the server is older than the app", async () => {
  api.mockClear();
  api.mockRejectedValueOnce(refusal("extra_forbidden", "Extra inputs are not permitted"));
  await registerPush();
  expect(api).toHaveBeenCalledTimes(2);
  expect(lastBody()).toEqual({
    token: "ExponentPushToken[test]",
    platform: "android",
    muted: ["hostel-board"],
    draws_updates: true,
    board: true,
  });
  expect(await hasPushToken()).toBe(true);
});

it("doesn't retry other refusals", async () => {
  api.mockClear();
  api.mockRejectedValueOnce(refusal("list_type", "Input should be a valid list"));
  await registerPush();
  expect(api).toHaveBeenCalledTimes(1);
  expect(await hasPushToken()).toBe(false);
});

it("sends the hostel board's switch as a muted channel", async () => {
  await registerPush();
  expect(lastBody().muted).toEqual(["hostel-board"]);
});

it("stores nothing when the student signed out while it was registering", async () => {
  mockSignOutDuringRequest = true;
  await registerPush();
  expect(await hasPushToken()).toBe(false);
});

/**
 * Sign-out removes the token under its own deadline. Once that has passed the phone is signed
 * out, and whatever is left of the removal must not touch a later sign-in's token.
 */
describe("unregisterPush", () => {
  const TOKEN_KEY = "lumiback.push-token";

  it("skips when the session has changed", async () => {
    mockStore.set(TOKEN_KEY, "ExponentPushToken[next]");
    api.mockClear();
    const ended = mockGeneration;
    mockGeneration += 1; // signed out, and someone else signed in
    await unregisterPush({ session: ended, timeoutMs: 8_000 });
    expect(api).not.toHaveBeenCalled();
    expect(await hasPushToken()).toBe(true);
  });

  it("passes the timeout on", async () => {
    mockStore.set(TOKEN_KEY, "ExponentPushToken[test]");
    api.mockClear();
    await unregisterPush({ session: mockGeneration, timeoutMs: 8_000 });
    expect(api).toHaveBeenCalledWith("/devices/push-token/remove", {
      method: "POST",
      body: { token: "ExponentPushToken[test]", platform: "android" },
      session: mockGeneration,
      timeoutMs: 8_000,
    });
    expect(await hasPushToken()).toBe(false);
  });
});
