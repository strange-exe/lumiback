import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { api, ApiError } from "@/lib/api";
import type { ShareSession, Viewer } from "@/lib/types";
import { flat, offL1, words } from "@/screens/layers.testing";
import { SharePanel } from "@/screens/share-panel";
import { palettes } from "@/ui/theme";

// The redesign's Share exemplar (spec 2.4, section 3 app table: "Live: share and follow
// panels"): ambient light behind the Share panel, its cards as L1 panes, the LED board and the
// map opaque, and nothing that needs a pane left on the lit page.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("@/lib/session", () => ({}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
let mockStart = "started";
jest.mock("@/location/task", () => ({
  isSending: jest.fn(async () => true),
  sendingShareIds: jest.fn(async () => ["s1"]),
  sendProblem: jest.fn(async () => null),
  startSending: jest.fn(async () => mockStart),
  stopSending: jest.fn(async () => undefined),
}));
jest.mock("@/location/settings", () => ({
  openLocationSettings: jest.fn(),
  settingsLabel: () => "Open settings",
}));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn(async () => true) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { push: jest.fn() },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
jest.mock("@/ui/LiveMap", () => ({ LiveMap: () => null }));
jest.mock("@/ui/illustration", () => ({ Illustration: () => null }));
// The page shell: a plain view that keeps the panel's props, with the ambient context a real
// Screen provides.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { OnAmbient } = jest.requireActual("@/ui/surfaces");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children, ...props }: { children: ReactNode; ambient?: boolean }) =>
      h(
        V,
        { testID: "screen", ...props },
        h(OnAmbient.Provider, { value: Boolean(props.ambient) }, children),
      ),
  };
});

const call = api as jest.MockedFunction<typeof api>;
const at = "2026-12-20T10:00:00Z";
const c = palettes["gate/light"];

const viewer = (id: string, name: string, status: Viewer["status"]): Viewer => ({
  id,
  kind: "user",
  name,
  contact: false,
  status,
  requested_at: at,
  granted_at: status === "granted" ? at : null,
  revoked_at: null,
});

const running = (): ShareSession =>
  ({
    id: "s1",
    source: "app",
    ends_when: "time",
    status: "active",
    ends_at: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    created_at: at,
    ended_at: null,
    ended_reason: null,
    viewers: [viewer("v1", "Ananya Rao", "granted"), viewer("v2", "Dad", "pending")],
  }) as ShareSession;

let mine: () => Promise<ShareSession[]> = async () => [];

beforeEach(() => {
  mockStart = "started";
  mine = async () => [];
  call.mockReset();
  call.mockImplementation((async (path: string, options?: { method?: string }) => {
    const method = options?.method ?? "GET";
    if (path === "/sessions/mine") return mine();
    if (path === "/contacts") return { outgoing: [], incoming: [] };
    if (path.endsWith("/location")) return { location: null };
    if (path.endsWith("/access-log")) return [];
    if (method === "POST" && path === "/sessions") return { ...running(), viewers: [] };
    if (method === "POST" && path.endsWith("/stop")) throw new ApiError(409, "Already ended.");
    return undefined;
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
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(SharePanel, { header: null }));
  });
  await act(async () => {
    await Promise.resolve();
  });
  return tree!;
}

const screen = (tree: ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.type === View && n.props.testID === "screen");

/** The nearest ancestor (or the node) with a fill, and that fill. */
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

const press = async (tree: ReactTestRenderer, label: string): Promise<void> => {
  await act(async () => {
    const node = tree.root.find(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function",
    );
    (node.props.onPress as () => void)();
    await Promise.resolve();
  });
};

describe("the Share panel", () => {
  it("has ambient light behind it", async () => {
    const tree = await render();
    expect(screen(tree).props.ambient).toBe(true);
  });

  it("puts the Start card on an L1 pane, and a section inside it on the plain surface", async () => {
    // One accepted contact, so the "Share with" section shows inside the card.
    call.mockImplementation((async (path: string) => {
      if (path === "/sessions/mine") return [];
      if (path === "/contacts") {
        return {
          outgoing: [
            {
              id: "c1",
              email: "a@geu.ac.in",
              status: "accepted",
              person: { id: "p1", name: "Arjun Mehta", email: "a@geu.ac.in" },
              created_at: at,
              accepted_at: at,
            },
          ],
          incoming: [],
        };
      }
      return undefined;
    }) as typeof api);
    const tree = await render();
    expect(fillOf(text(tree, "It ends when time runs out"))).toBe(c.glassPane);
    // Never glass on glass: the pane is the only see-through layer.
    expect(fillOf(text(tree, "Arjun Mehta"))).toBe(c.surface);
  });

  it("keeps a failed start's error on the pane", async () => {
    mockStart = "denied";
    const tree = await render();
    await press(tree, "Start sharing");
    expect(text(tree, "Lumiback needs location access")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("puts a running share's lists on L1 panes and keeps the board opaque", async () => {
    mine = async () => [running()];
    const tree = await render();
    expect(fillOf(text(tree, "Ananya Rao"))).toBe(c.glassPane);
    expect(fillOf(text(tree, "Dad"))).toBe(c.glassPane);
    expect(fillOf(text(tree, "can see you"))).toBe(c.board);
  });

  it("leaves nothing that needs a pane on the lit page when stopping fails", async () => {
    mine = async () => [running()];
    const tree = await render();
    await press(tree, "Stop sharing");
    expect(text(tree, "Already ended.")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("keeps a failed refresh's error off the lit page too", async () => {
    const tree = await render();
    mine = async () => {
      throw new ApiError(400, "Couldn't load your sharing.");
    };
    await act(async () => {
      const refresh = screen(tree).props.refreshControl as { props: { onRefresh: () => void } };
      refresh.props.onRefresh();
      await Promise.resolve();
    });
    expect(text(tree, "Couldn't load your sharing.")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });
});
