import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import Watch from "@/app/(app)/live/[id]";
import { api, ApiError } from "@/lib/api";
import type { Watching } from "@/lib/types";
import { flat, offL1, words } from "@/screens/layers.testing";
import { FollowPanel } from "@/screens/follow-panel";
import { MockNotice } from "@/ui/MockNotice";
import { OnAmbient } from "@/ui/surfaces";
import { palettes } from "@/ui/theme";

// The Live tab (spec 2.4, section 3 app table, "Live"): ambient light behind the Follow panel as
// behind Share, its join card and sharers as L1 panes; a followed share's page (live/[id]) has
// no ambient light, because the map is the page; MockNotice is opaque wherever it shows.

const ID = "0b8f4a52-8d1e-4f3c-9a51-3f1e2d4c5b6a";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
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
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@/ui/LiveMap", () => ({ LiveMap: () => null }));
jest.mock("@/ui/illustration", () => ({ Illustration: () => null }));
// live/[id] draws its own page: keep the backdrop's props to see whether it asks for light.
const mockBackdrop = jest.fn((_props: { ambient?: boolean; scan?: boolean }) => null);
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
// The page shell: a plain view that keeps the panel's props, with the ambient context a real
// Screen provides.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { OnAmbient: Lit } = jest.requireActual("@/ui/surfaces");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children, ...props }: { children: ReactNode; ambient?: boolean }) =>
      h(
        V,
        { testID: "screen", ...props },
        h(Lit.Provider, { value: Boolean(props.ambient) }, children),
      ),
  };
});

const call = api as jest.MockedFunction<typeof api>;
const c = palettes["gate/light"];

const sharer: Watching = {
  id: ID,
  sharer: { id: "p1", name: "Ananya Rao" },
  source: "app",
  ends_at: new Date(Date.now() + 2 * 3_600_000).toISOString(),
};

let watching: () => Promise<Watching[]> = async () => [sharer];

beforeEach(() => {
  watching = async () => [sharer];
  mockBackdrop.mockClear();
  call.mockReset();
  call.mockImplementation((async (path: string) => {
    if (path === "/sessions/watching") return watching();
    if (path === `/sessions/${ID}`) return sharer;
    if (path === `/sessions/${ID}/location`) {
      return {
        location: {
          lat: 30.3,
          lng: 78.0,
          accuracy_m: 12,
          recorded_at: new Date().toISOString(),
          stale: false,
        },
      };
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

async function render(element: ReturnType<typeof createElement>): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(element);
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

const follow = (): ReturnType<typeof createElement> => createElement(FollowPanel, { header: null });

describe("the Follow panel", () => {
  it("has ambient light behind it", async () => {
    const tree = await render(follow());
    expect(tree.root.find((n) => n.props.testID === "screen").props.ambient).toBe(true);
  });

  it("puts the join card and each sharer on an L1 pane", async () => {
    const tree = await render(follow());
    expect(fillOf(text(tree, "Join code"))).toBe(c.glassPane);
    expect(fillOf(text(tree, "Ananya Rao"))).toBe(c.glassPane);
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("draws a sharer's picture at 48 dp", async () => {
    const tree = await render(follow());
    // The initial's circle: the nearest view around the "A" with a fill.
    const initial = tree.root.findAllByType(Text).find((t) => words(t) === "A")!;
    let avatar: ReactTestInstance = initial;
    while (flat(avatar).backgroundColor !== c.accentSoft) avatar = avatar.parent!;
    expect(flat(avatar).width).toBe(48);
    expect(flat(avatar).height).toBe(48);
  });

  it("keeps a failed refresh's error and a bad code's error on panes", async () => {
    const tree = await render(follow());
    watching = async () => {
      throw new ApiError(400, "Couldn't load who's sharing.");
    };
    await act(async () => {
      const screen = tree.root.find((n) => n.props.testID === "screen");
      const refresh = screen.props.refreshControl as { props: { onRefresh: () => void } };
      refresh.props.onRefresh();
      await Promise.resolve();
    });
    await act(async () => {
      const join = tree.root.find(
        (n) => n.props.accessibilityLabel === "Join" && typeof n.props.onPress === "function",
      );
      (join.props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(text(tree, "Couldn't load who's sharing.")).toBeDefined();
    expect(text(tree, "That doesn't look like a join code.")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });
});

describe("a followed share (live/[id])", () => {
  it("has no ambient light over the map, and its card stays opaque", async () => {
    const tree = await render(createElement(Watch));
    expect(text(tree, "Ananya's way back")).toBeDefined();
    expect(mockBackdrop).toHaveBeenCalled();
    for (const [props] of mockBackdrop.mock.calls) expect(props.ambient).toBeFalsy();
    expect(fillOf(text(tree, "Accuracy"))).toBe(c.surface);
  });
});

describe("MockNotice", () => {
  const at = "2026-12-20T10:00:00Z";
  it("is opaque on the Share panel's ambient light, for an earlier mock app too", async () => {
    const tree = await render(
      createElement(
        OnAmbient.Provider,
        { value: true },
        createElement(View, null, createElement(MockNotice, { state: { kind: "earlier", at } })),
      ),
    );
    expect(fillOf(text(tree, "used a mock-location app"))).toBe(c.surface);
  });

  it("keeps a faked location's red words on their opaque fill", async () => {
    const fake = { lat: 1, lng: 1, accuracy_m: 5, recorded_at: at, stale: false };
    const tree = await render(
      createElement(
        OnAmbient.Provider,
        { value: true },
        createElement(MockNotice, {
          state: { kind: "now", fake, real: null, apartM: null },
        }),
      ),
    );
    expect(fillOf(text(tree, "A mock-location app is on"))).toBe(c.dangerSoft);
    expect(offL1(tree.root, c)).toEqual([]);
  });
});
