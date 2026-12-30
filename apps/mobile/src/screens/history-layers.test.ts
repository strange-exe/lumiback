import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, RefreshControl, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import History from "@/app/(app)/history/index";
import { api, ApiError } from "@/lib/api";
import type { Outing } from "@/lib/types";
import { flat, offL1, words } from "@/screens/layers.testing";
import { palettes } from "@/ui/theme";

// History (spec 2.4, section 3 app table): ambient light behind it, each day's trips one L1
// card over it, and the late count and errors (red words) on panes, never on the light.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("@/lib/student-api", () => ({ student: {} }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { push: jest.fn() },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/illustration", () => ({ Illustration: () => null }));
jest.mock("@/screens/correction-sheet", () => ({ CorrectionSheet: () => null }));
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

const trip = (id: string, late: number): Outing => ({
  id,
  destination: id === "o1" ? "Rajpur Road" : "Paltan Bazaar",
  purpose: null,
  left_at: "2026-12-20T10:00:00Z",
  expected_return_at: "2026-12-20T14:00:00Z",
  returned_at: "2026-12-20T13:00:00Z",
  status: "returned",
  late_minutes: late,
  duration_minutes: 180,
  out_via: "gate",
  in_via: "gate",
});

let fail = false;

beforeEach(() => {
  fail = false;
  mockBackdrop.mockClear();
  call.mockReset();
  call.mockImplementation((async (path: string) => {
    if (fail) throw new ApiError(400, "Couldn't load your outings.");
    if (path === "/outings/summary") {
      return { total: 2, returned: 2, returned_late: 1, on_time_rate: 0.5, currently: "in" };
    }
    if (path.startsWith("/outings?")) {
      return { items: [trip("o1", 0), trip("o2", 20)], next_before: null };
    }
    throw new Error(`unexpected ${path}`);
  }) as typeof api);
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
  jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(false);
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
});

let rendered: ReactTestRenderer | undefined;

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(History));
  });
  await act(async () => {
    await Promise.resolve();
  });
  return rendered!;
}

function fillOf(node: ReactTestInstance): unknown {
  for (let p: ReactTestInstance | null = node; p; p = p.parent) {
    const bg = flat(p).backgroundColor;
    if (typeof bg === "string" && bg !== "transparent") return bg;
  }
  return undefined;
}

const text = (tree: ReactTestRenderer, said: string): ReactTestInstance => {
  const found = tree.root.findAllByType(Text).find((t) => words(t).includes(said));
  if (!found) throw new Error(`no text "${said}"`);
  return found;
};

describe("History", () => {
  it("has ambient light behind it", async () => {
    await render();
    expect(mockBackdrop).toHaveBeenCalled();
    expect(mockBackdrop.mock.calls.at(-1)![0].ambient).toBe(true);
  });

  it("puts each trip on the day's L1 card", async () => {
    const tree = await render();
    expect(fillOf(text(tree, "Rajpur Road"))).toBe(c.glassPane);
    expect(fillOf(text(tree, "Paltan Bazaar"))).toBe(c.glassPane);
  });

  it("puts the red late count on a pane", async () => {
    const tree = await render();
    // "1 late": the count is a number child, so find the words in red.
    const late = tree.root
      .findAllByType(Text)
      .find((t) => words(t).includes(" late") && flat(t).color === c.danger);
    if (!late) throw new Error("no red late count");
    expect(fillOf(late)).toBe(c.glassPane);
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("keeps a failed refresh's error off the light", async () => {
    const tree = await render();
    fail = true;
    await act(async () => {
      (tree.root.findAllByType(RefreshControl)[0]!.props.onRefresh as () => void)();
      await Promise.resolve();
    });
    expect(text(tree, "Couldn't load your outings.")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("drops the panes for plain surfaces under Android's High contrast text", async () => {
    jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(true);
    const tree = await render();
    expect(fillOf(text(tree, "Rajpur Road"))).toBe(c.surface);
  });
});
