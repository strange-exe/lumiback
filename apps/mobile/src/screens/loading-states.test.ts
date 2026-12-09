import { createElement, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import History from "@/app/(app)/history/index";
import Watch from "@/app/(app)/live/[id]";
import { FollowPanel } from "@/screens/follow-panel";
import { SharePanel } from "@/screens/share-panel";

// A first load that hasn't answered yet (a slow network, a server still waking after a resume):
// each screen shows the shape of what's coming and says "Loading", never an empty page.

const never = (): Promise<never> => new Promise<never>(() => undefined);

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  api: jest.fn(() => new Promise(() => undefined)),
}));
jest.mock("@/lib/student-api", () => ({
  student: new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));
jest.mock("@/location/task", () => ({
  isSending: jest.fn(() => new Promise(() => undefined)),
  sendingShareIds: jest.fn(() => new Promise(() => undefined)),
  sendProblem: jest.fn(() => new Promise(() => undefined)),
  startSending: jest.fn(),
  stopSending: jest.fn(),
}));
jest.mock("@/location/settings", () => ({
  openLocationSettings: jest.fn(),
  settingsLabel: () => "Open settings",
}));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() },
    Stack: { Screen: () => null },
    useLocalSearchParams: () => ({ id: "0b8f4a52-8d1e-4f3c-9a51-3f1e2d4c5b6a" }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/backdrop", () => ({ DotBackground: () => null }));
// Sheets open only after a load; their motion isn't what this test is about.
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
jest.mock("@/ui/LiveMap", () => ({ LiveMap: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("react-native-safe-area-context"),
    SafeAreaView: ({ children }: { children: ReactNode }) => h(V, null, children),
    useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
  };
});
// The page shell (safe areas, dot grid) isn't what these tests are about.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children }: { children: ReactNode }) => h(V, null, children),
  };
});

let tree: ReactTestRenderer | undefined;

async function render(element: ReactElement): Promise<ReactTestInstance> {
  await act(async () => {
    tree = create(createElement(View, null, element));
  });
  return tree!.root;
}

const loading = (root: ReactTestInstance): ReactTestInstance[] =>
  root.findAll((n) => n.props.accessibilityLabel === "Loading", { deep: false });

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockReturnValue(never());
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

describe("first loads", () => {
  it("History shows trip-shaped rows", async () => {
    const root = await render(createElement(History));
    expect(loading(root)).toHaveLength(1);
    expect(root.findAll((n) => n.props.testID === "bone-row", { deep: false }).length).toBe(3);
  });

  it("Follow shows a sharer-shaped row under 'Sharing with you'", async () => {
    const root = await render(createElement(FollowPanel, { header: null }));
    expect(loading(root)).toHaveLength(1);
    expect(root.findAll((n) => n.props.testID === "bone-row", { deep: false })).toHaveLength(1);
  });

  it("Share shows a share card with a map-sized block", async () => {
    const root = await render(createElement(SharePanel, { header: null }));
    expect(loading(root)).toHaveLength(1);
    expect(root.findAll((n) => n.props.testID === "bone-map", { deep: false })).toHaveLength(1);
  });

  it("a followed share shows a share card with a map-sized block, not a lone line", async () => {
    const root = await render(createElement(Watch));
    expect(loading(root)).toHaveLength(1);
    expect(root.findAll((n) => n.props.testID === "bone-map", { deep: false })).toHaveLength(1);
  });
});
