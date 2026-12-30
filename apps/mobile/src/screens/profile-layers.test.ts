import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, RefreshControl, Switch, Text, TextInput } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import Announce from "@/app/(app)/profile/announce";
import Appearance from "@/app/(app)/profile/appearance";
import ShareContacts from "@/app/(app)/profile/contacts";
import DeleteAccount from "@/app/(app)/profile/delete-account";
import Devices from "@/app/(app)/profile/devices";
import Help from "@/app/(app)/profile/help";
import Profile from "@/app/(app)/profile/index";
import NotificationSettings from "@/app/(app)/profile/notifications";
import OutingDetails from "@/app/(app)/profile/outing-details";
import ChangePassword from "@/app/(app)/profile/password";
import ViewAs from "@/app/(app)/profile/view-as";
import WhatsNew from "@/app/(app)/profile/whats-new";
import { api, ApiError } from "@/lib/api";
import { flat, offL1, words } from "@/screens/layers.testing";
import { Button, Field, Row } from "@/ui/kit";
import { palettes } from "@/ui/theme";

// Redesign Phase 2, app Profile (spec section 3: "Profile and its pushed screens: ambient at the
// top of the page, Section cards L1"). Every Profile screen has ambient light behind it; its
// rows, fields, switches and buttons sit on L1 panes, and red, amber or green words never sit on
// the light itself (spec 2.4).

jest.mock("@/lib/config", () => ({
  API_URL: "https://api.test",
  WEB_URL: "https://web.test",
  SUPPORT_EMAIL: "help@lumiback.test",
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: {
      id: "u1",
      name: "Riya Sharma",
      email: "riya@example.com",
      roll_no: "21CS001",
      hostel: null,
      email_verified: true,
      created_at: "2026-08-01T00:00:00Z",
      // A developer as themselves: every Profile screen and section shows.
      role: "developer",
      viewing_as: null,
    },
    signOut: jest.fn(async () => undefined),
    deleteAccount: jest.fn(async () => undefined),
    refreshUser: jest.fn(async () => undefined),
  }),
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { push: jest.fn(), back: jest.fn(), navigate: jest.fn() },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: "granted", granted: true })),
}));
jest.mock("expo-updates", () => ({
  isEnabled: true,
  runtimeVersion: "1.0.0",
  channel: "production",
  updateId: null,
  createdAt: null,
  isEmbeddedLaunch: true,
  useUpdates: () => ({
    isUpdateAvailable: false,
    isUpdatePending: false,
    lastCheckForUpdateTimeSinceRestart: new Date("2026-12-30T08:00:00Z"),
  }),
}));
jest.mock("expo-file-system", () => ({ Directory: { pickDirectoryAsync: jest.fn() } }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-image", () => ({ Image: () => null }));
jest.mock("@/updates/UpdatePrompt", () => ({
  showUpdatePrompt: jest.fn(),
  useNativeUpdate: () => null,
}));
jest.mock("../../modules/launcher-icon", () => ({ launcherIconActive: false }));
jest.mock("@/notify/push", () => ({ registerPush: jest.fn(async () => undefined) }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("@/tour/store", () => ({ replayTour: jest.fn() }));
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
// Sheets are opaque modals (sheet-layers.test.ts): not part of the page's layers.
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
const mockBackdrop = jest.fn((_props: { ambient?: boolean }) => null);
jest.mock("@/ui/backdrop", () => ({
  DotBackground: (props: { ambient?: boolean }) => mockBackdrop(props),
}));
jest.mock("react-native-safe-area-context", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("react-native-safe-area-context"),
    SafeAreaView: ({ children }: { children: ReactNode }) => h(V, null, children),
    useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
  };
});

const call = api as jest.MockedFunction<typeof api>;
const c = palettes["gate/light"];

const ANSWERS: Record<string, unknown> = {
  "/profile": {
    hostel_id: "h1",
    hostel: "Ganga",
    hostel_locked: false,
    phone: "98765 43210",
    emergency_name: "Asha Sharma",
    emergency_relation: "Mother",
    emergency_phone: "98765 43211",
    emergency_email: null,
  },
  "/hostels": [{ id: "h1", name: "Ganga", rule_set: "Girls' hostels" }],
  "/contacts": {
    outgoing: [
      {
        id: "k1",
        status: "accepted",
        email: "dev@example.com",
        person: { id: "p1", name: "Dev", email: "dev@example.com" },
      },
    ],
    incoming: [],
  },
  "/auth/devices": [
    {
      id: "d1",
      device: "Pixel 8",
      signed_in_at: "2026-12-01T00:00:00Z",
      last_active_at: "2026-12-30T00:00:00Z",
      current: true,
    },
    {
      id: "d2",
      device: "Chrome on Windows",
      signed_in_at: "2026-11-01T00:00:00Z",
      last_active_at: "2026-12-20T00:00:00Z",
      current: false,
    },
  ],
  "/campus": { leave_enabled: false },
  "/meta/status": {
    api_version: "1.28.0",
    commit: "abcdef1234567",
    database: { reachable: true, migration: "0042", head: "0042" },
    server_time: "2026-12-30T08:00:00Z",
    undelivered_alerts: 0,
  },
  "/admin/announcements": { last_at: null, next_at: null, history: [], banners: [] },
};

/** Paths that fail on this render, with the server's words. */
let failing = new Set<string>();
let rendered: ReactTestRenderer | undefined;

beforeEach(() => {
  failing = new Set();
  mockBackdrop.mockClear();
  call.mockReset();
  call.mockImplementation((async (path: string) => {
    if (failing.has(path)) throw new ApiError(400, "Lumiback couldn't do that just now.");
    if (path in ANSWERS) return ANSWERS[path];
    throw new Error(`unexpected ${path}`);
  }) as typeof api);
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

async function render(screen: () => ReactNode): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(screen));
  });
  return rendered!;
}

async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const b = tree.root.findAllByType(Button).find((n) => n.props.label === label);
  expect(b).toBeTruthy();
  await act(async () => (b!.props.onPress as () => void)());
}

/** The first fill behind a node: the colour it is drawn on. */
function fillUnder(node: ReactTestInstance): unknown {
  for (let p = node.parent; p; p = p.parent) {
    const bg = flat(p).backgroundColor;
    if (typeof bg === "string" && bg !== "transparent") return bg;
  }
  return undefined;
}

/** Every row, field, switch and button on screen, with what it is drawn on. */
function controls(tree: ReactTestRenderer): [string, unknown][] {
  const named = (n: ReactTestInstance): string =>
    String(n.props.label ?? n.props.title ?? n.props.accessibilityLabel ?? n.type);
  return tree.root
    .findAll((n) => n.type === Row || n.type === Field || n.type === Button || n.type === Switch)
    .map((n): [string, unknown] => [named(n), fillUnder(n)]);
}

/**
 * Ambient light behind the screen, at least `atLeast` controls, every one on an L1 pane, and
 * nothing that needs a pane (inputs, switches, status words) on the light.
 */
function expectOnPanes(tree: ReactTestRenderer, atLeast: number): void {
  expect(mockBackdrop.mock.calls.map(([p]) => p.ambient)).not.toContain(false);
  expect(mockBackdrop.mock.calls.length).toBeGreaterThan(0);
  expect(mockBackdrop.mock.calls.at(-1)![0].ambient).toBe(true);
  const found = controls(tree);
  expect(found.length).toBeGreaterThanOrEqual(atLeast);
  for (const [label, fill] of found) expect([label, fill]).toEqual([label, c.glassPane]);
  expect(offL1(tree.root, c)).toEqual([]);
}

/** Whether some words in the danger colour are on screen (an error is showing). */
const showsDanger = (tree: ReactTestRenderer): boolean =>
  tree.root.findAllByType(Text).some((t) => flat(t).color === c.danger && words(t).length > 0);

describe("Profile on ambient light", () => {
  it("Profile: every section is a pane, the status rows included", async () => {
    const tree = await render(Profile);
    // Developer (2), Settings (3), Support (3), Account (5). (Staff, so no Outings section.)
    expectOnPanes(tree, 13);
    // The developer's Status section loaded on a pane as well.
    const status = tree.root.findAll((n) => n.props.accessibilityLabel === "Channel, production");
    expect(status.length).toBeGreaterThan(0);
    expect(fillUnder(status[0]!)).toBe(c.glassPane);
  });

  it("Appearance: the theme, mode and Solid surfaces rows and the switch", async () => {
    const tree = await render(Appearance);
    expect(tree.root.findAllByType(Switch)).toHaveLength(1);
    expectOnPanes(tree, 7);
  });

  it("Notifications: each switch's row on a pane", async () => {
    const tree = await render(NotificationSettings);
    expect(tree.root.findAllByType(Switch).length).toBeGreaterThan(0);
    expectOnPanes(tree, 3);
  });

  it("Help, What's new: rows on panes, release notes on the light", async () => {
    expectOnPanes(await render(Help), 2);
    act(() => rendered!.unmount());
    mockBackdrop.mockClear();
    const notes = await render(WhatsNew);
    expectOnPanes(notes, 0);
  });

  it("Signed-in devices: the list, each Sign out and Sign out others on panes", async () => {
    const tree = await render(Devices);
    expectOnPanes(tree, 3);
    expect(tree.root.findAllByType(Button).map((b) => b.props.label)).toEqual([
      "Sign out",
      "Sign out of all other devices",
    ]);
  });

  it("Signed-in devices: a failed refresh's red words on a pane", async () => {
    const tree = await render(Devices);
    failing.add("/auth/devices");
    const pull = tree.root.findAllByType(RefreshControl)[0]!;
    await act(async () => (pull.props.onRefresh as () => void)());
    expect(showsDanger(tree)).toBe(true);
    expectOnPanes(tree, 3);
  });

  it("Change password: the fields, the error and the button on one pane", async () => {
    const tree = await render(ChangePassword);
    await press(tree, "Change password");
    expect(showsDanger(tree)).toBe(true);
    expect(tree.root.findAllByType(TextInput)).toHaveLength(3);
    expectOnPanes(tree, 4);
  });

  it("Delete account: the fields, the error and the button on one pane", async () => {
    const tree = await render(DeleteAccount);
    await press(tree, "Delete my account");
    expect(showsDanger(tree)).toBe(true);
    expectOnPanes(tree, 3);
  });

  it("Share contacts: the invite form, its error and the lists on panes", async () => {
    const tree = await render(ShareContacts);
    const box = tree.root.findAllByType(TextInput)[0]!;
    await act(async () => (box.props.onChangeText as (t: string) => void)("dev"));
    await act(async () => (box.props.onSubmitEditing as () => void)());
    expect(showsDanger(tree)).toBe(true);
    expectOnPanes(tree, 3);
  });

  it("Hostel and contacts: the picker and the contacts form on panes", async () => {
    const tree = await render(OutingDetails);
    expect(tree.root.findAllByType(TextInput)).toHaveLength(5);
    expectOnPanes(tree, 6);
    // The hostel picker (a button that opens a sheet) is on a pane too.
    const picker = tree.root.findAll((n) =>
      String(n.props.accessibilityLabel ?? "").startsWith("Your hostel: Ganga"),
    )[0]!;
    expect(fillUnder(picker)).not.toBe(c.page);
  });

  it("Hostel and contacts: a failed load's red words on a pane", async () => {
    failing.add("/hostels");
    const tree = await render(OutingDetails);
    expect(showsDanger(tree)).toBe(true);
    expectOnPanes(tree, 0);
  });

  it("View as and Announce: the choices and the form on panes", async () => {
    const tree = await render(ViewAs);
    const radios = tree.root.findAll(
      (n) => n.props.accessibilityRole === "radio" && typeof n.props.onPress === "function",
    );
    expect(radios.length).toBeGreaterThan(1);
    for (const r of radios) expect(fillUnder(r)).toBe(c.glassPane);
    expectOnPanes(tree, 0);
    act(() => rendered!.unmount());
    mockBackdrop.mockClear();
    const form = await render(Announce);
    expect(form.root.findAllByType(TextInput)).toHaveLength(2);
    expectOnPanes(form, 3);
  });
});
