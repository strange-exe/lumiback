import { createElement, type ComponentProps, type ReactNode } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { flat, words } from "@/screens/layers.testing";
import { Card } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { OnAmbient } from "@/ui/surfaces";
import { palettes } from "@/ui/theme";

// Sheets are opaque (spec 2.4 "never in dialogs and sheets", section 3 "Sheets"): a sheet opened
// from a page with ambient light keeps its own opaque fill, and a card inside it is the plain
// surface, never an L1 pane.

jest.mock("@/ui/haptics", () => ({ haptic: { snap: jest.fn() } }));
// The sheet's motion and drag run on the UI thread, which jest doesn't have: still stand-ins,
// enough to draw it open. What it's drawn with is what this test is about.
jest.mock("react-native-worklets", () => ({ scheduleOnRN: (f: () => void) => f() }));
jest.mock("react-native-reanimated", () => {
  const { View: V } = jest.requireActual("react-native");
  const value = (v: number) => {
    let at = v;
    return { get: () => at, set: (next: number) => void (at = next) };
  };
  return {
    __esModule: true,
    default: { View: V },
    Easing: { bezier: () => (t: number) => t },
    interpolate: () => 1,
    useAnimatedStyle: (style: () => object) => style(),
    useSharedValue: value,
    withSpring: (to: number) => to,
    withTiming: (to: number) => to,
  };
});
jest.mock("react-native-gesture-handler", () => {
  const { View: V } = jest.requireActual("react-native");
  const pan: Record<string, unknown> = {};
  for (const k of ["enabled", "activeOffsetY", "onBegin", "onUpdate", "onEnd"]) {
    pan[k] = () => pan;
  }
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: ({ children }: { children: unknown }) => children,
    GestureHandlerRootView: V,
  };
});
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

const c = palettes["gate/light"];
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
  jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(false);
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

function fillOf(node: ReactTestInstance): unknown {
  for (let p: ReactTestInstance | null = node; p; p = p.parent) {
    const bg = flat(p).backgroundColor;
    if (typeof bg === "string" && bg !== "transparent") return bg;
  }
  return undefined;
}

describe("a sheet opened from a lit page", () => {
  it("is opaque, and a card inside it is the plain surface", async () => {
    await act(async () => {
      tree = create(
        createElement(
          OnAmbient.Provider,
          { value: true },
          createElement(
            // createElement's types want children in the props; they go as its third argument.
            Sheet as (props: Omit<ComponentProps<typeof Sheet>, "children">) => ReactNode,
            { open: true, onClose: () => undefined, title: "Log a trip" },
            createElement(Card, null, createElement(Text, null, "Inside a card")),
          ),
        ),
      );
    });
    const inside = tree!.root.findAllByType(Text).find((t) => words(t) === "Inside a card")!;
    expect(fillOf(inside)).toBe(c.surface);
    // The sheet itself: the page fill in light mode (sheet-surface.ts), with no alpha.
    const title = tree!.root.findAllByType(Text).find((t) => words(t) === "Log a trip")!;
    const fill = fillOf(title);
    expect(fill).toBe(c.page);
    expect(String(fill)).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
