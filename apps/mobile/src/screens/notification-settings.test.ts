import { createElement } from "react";
import { AccessibilityInfo, Switch } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import NotificationSettings from "@/app/(app)/profile/notifications";
import { setPrefs } from "@/lib/prefs";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { role: "student" } }) }));
jest.mock("@/notify/push", () => ({ registerPush: jest.fn(async () => undefined) }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn() } }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
// The page shell (safe areas, dot grid) isn't what this test is about.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children }: { children: unknown }) => h(V, null, children),
  };
});

let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(async () => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  await act(async () => setPrefs({ hostelBoard: true }));
});

/** What TalkBack stops on: elements with a role and something to do on a tap. */
const stops = (root: ReactTestInstance): ReactTestInstance[] =>
  root.findAll(
    (n) =>
      typeof n.type === "string" &&
      n.props.accessible !== false &&
      (n.props.accessibilityRole !== undefined || n.props.onChange !== undefined) &&
      !hidden(n),
  );

/** Inside a subtree hidden from accessibility services. */
function hidden(node: ReactTestInstance): boolean {
  for (let n: ReactTestInstance | null = node; n; n = n.parent) {
    if (n.props.importantForAccessibility === "no-hide-descendants") return true;
  }
  return false;
}

describe("notification switches", () => {
  it("are one switch element each, read with what they do and whether they're on", async () => {
    await act(async () => setPrefs({ hostelBoard: false }));
    await act(async () => {
      tree = create(createElement(NotificationSettings));
    });
    const root = tree!.root;
    const board = stops(root).filter((n) =>
      String(n.props.accessibilityLabel ?? "").startsWith("Hostel board"),
    );
    // One focus stop: the row, as a switch; the drawn Switch inside it is hidden.
    expect(board).toHaveLength(1);
    expect(board[0]!.props.accessibilityRole).toBe("switch");
    expect(board[0]!.props.accessibilityState).toEqual({ checked: false });
    expect(board[0]!.props.accessibilityLabel).toBe(
      "Hostel board, New posts from your hostel office (timings, mess, laundry).",
    );
    const switches = root.findAllByType(Switch);
    expect(switches.length).toBeGreaterThan(0);
    for (const s of switches) expect(hidden(s)).toBe(true);
  });
});
