import { createElement } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { viewAsLine } from "@/lib/view-as";
import { flat, words } from "@/screens/layers.testing";
import { ViewAsBanner } from "@/ui/view-as-banner";
import { palettes } from "@/ui/theme";

// The View as banner is an L2 bar (spec 2.5, section 3): the glassBar fill with a line along
// its bottom, no blur (the dock's is the app's only one), the plain surface when surfaces are
// solid, and its Stop button a 48 dp target.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-router", () => ({ router: { navigate: jest.fn() } }));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ refreshUser: jest.fn(async () => undefined) }),
}));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

const c = palettes["gate/light"];
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
  jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(false);
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    tree = create(createElement(ViewAsBanner, { role: "student" }));
  });
  return tree!;
}

const bar = (t: ReactTestRenderer): ReactTestInstance =>
  t.root.find((n) => n.props.accessibilityLiveRegion === "polite" && Boolean(n.props.style));

describe("the View as banner", () => {
  it("is an L2 bar: the glassBar fill and a line along its bottom", async () => {
    const t = await render();
    const style = flat(bar(t));
    expect(style.backgroundColor).toBe(c.glassBar);
    expect(style.borderBottomColor).toBe(c.line);
    expect(style.borderBottomWidth).toBe(1);
    // Its warn words sit on the bar (L2 passes warn over anything, theme.test.ts).
    const line = t.root.findAllByType(Text).find((n) => words(n) === viewAsLine("student"))!;
    expect(flat(line).color).toBe(c.warn);
  });

  it("has no blur of its own", async () => {
    const t = await render();
    const name = (n: ReactTestInstance): string =>
      typeof n.type === "string"
        ? n.type
        : ((n.type as { displayName?: string; name?: string }).displayName ??
          (n.type as { name?: string }).name ??
          "");
    // It checks something: the tree has named parts (the bar's Text and View).
    expect(t.root.findAll((n) => name(n) === "Text").length).toBeGreaterThan(0);
    expect(t.root.findAll((n) => /blur/i.test(name(n))).map(name)).toEqual([]);
  });

  it("is the plain surface under Android's High contrast text", async () => {
    jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(true);
    const t = await render();
    expect(flat(bar(t)).backgroundColor).toBe(c.surface);
  });

  it("keeps Stop a 48 dp target", async () => {
    const t = await render();
    const stop = t.root.find(
      (n) => n.props.accessibilityLabel === "Stop viewing as Student" && Boolean(n.props.style),
    );
    expect(flat(stop).minHeight).toBe(48);
  });
});
