import { createElement } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  type ViewStyle,
} from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import Scan from "@/app/scan";

// 2026-12-01: the welcome tour clipped its text at display density 560 because its content sat
// in a fixed, non-scrolling layout. The gate scan screen's panels (camera permission, a linked
// code's confirm step, the stale-outing question, refusals) had the same shape: a 160 dp
// illustration, a title, text and buttons centred in a plain View, so at a larger display or
// font size they spilled past both ends. Each panel now scrolls, still centred when it fits.

let mockParams: { qr?: string } = {};

// Camera permission not granted yet: the panel that asks for it.
jest.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false, canAskAgain: true }, jest.fn()],
}));
jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-location", () => ({}));
jest.mock("expo-router", () => ({
  Redirect: () => null,
  router: { back: jest.fn(), replace: jest.fn(), setParams: jest.fn(), canGoBack: () => false },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn" }) }));
// Never answers: whether the student is out isn't what this test is about.
jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  api: jest.fn(() => new Promise(() => undefined)),
}));
jest.mock("@/lib/wake-server", () => ({ wakeServer: jest.fn() }));
jest.mock("@/location/settings", () => ({
  openLocationSettings: jest.fn(),
  settingsLabel: () => "Open settings",
}));
jest.mock("@/location/task", () => ({ locationOn: jest.fn(), stopOutingShare: jest.fn() }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("@/screens/safe-return", () => ({ sendForOuting: jest.fn() }));
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@/ui/illustration", () => ({
  Illustration: function Illustration() {
    return null;
  },
}));

/** The emulator's 1080 x 2400 screen at display density 560, and at font size 2.0. */
const DENSE = { width: 308.6, height: 685.7, fontScale: 1, scale: 3.5 };
const LARGE_FONT = { width: 360, height: 800, fontScale: 2, scale: 3 };

let rendered: ReactTestRenderer | undefined;

async function render(window: typeof DENSE): Promise<ReactTestRenderer> {
  Dimensions.set({ window, screen: window });
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(Scan));
  });
  return tree!;
}

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
  mockParams = {};
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
});

const flat = (node: ReactTestInstance, prop: string): ViewStyle =>
  (StyleSheet.flatten(node.props[prop] as ViewStyle) ?? {}) as ViewStyle;

/** The vertical scroll view a node sits in, if any. */
function scroller(node: ReactTestInstance): ReactTestInstance | null {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === ScrollView && !n.props.horizontal) return n;
  }
  return null;
}

function textNode(tree: ReactTestRenderer, words: string): ReactTestInstance {
  const nodes = tree.root.findAllByType(Text).filter((n) => n.props.children === words);
  expect(nodes.length).toBeGreaterThan(0);
  return nodes[0]!;
}

function expectScrollingPanel(node: ReactTestInstance): void {
  const panel = scroller(node);
  expect(panel).toBeTruthy();
  // Short content still centres on the screen: the content grows to at least the panel.
  expect(flat(panel!, "contentContainerStyle")).toMatchObject({
    flexGrow: 1,
    justifyContent: "center",
  });
}

describe("the gate scan screen's panels", () => {
  it("scrolls the camera-permission panel at a large font size", async () => {
    const tree = await render(LARGE_FONT);
    expectScrollingPanel(textNode(tree, "Scan the code at the gate"));
    expectScrollingPanel(textNode(tree, "Can't scan? Log a trip instead"));
  });

  it("scrolls a linked code's confirm step at a larger display size", async () => {
    // A code from the window showing now: one that ran out long ago skips the confirm step.
    const window = Math.floor(Date.now() / 20_000);
    mockParams = { qr: `00000000-0000-4000-8000-000000000000.${window}.ABCDEFGHIJ` };
    const tree = await render(DENSE);
    expectScrollingPanel(textNode(tree, "Check in or out at this gate?"));
  });

  it("keeps the header's Close button outside the panel's scroll", async () => {
    const tree = await render(LARGE_FONT);
    const close = tree.root.find((n) => n.props.accessibilityLabel === "Close");
    expect(scroller(close)).toBeNull();
  });
});
