import { createElement, type ReactNode } from "react";
import * as RN from "react-native";
import { AccessibilityInfo, Text, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import Today from "@/app/(app)/today/index";
import { api, ApiError } from "@/lib/api";
import { setPrefs } from "@/lib/prefs";
import type { BoardPost, Outing, OutingRequest, TodayRules } from "@/lib/types";
import { problemNotice } from "@/notify/plan";
import { flat, offL1, words } from "@/screens/layers.testing";
import { palettes } from "@/ui/theme";

// The redesign's Today exemplar (spec 2.4, section 3 app table): ambient light behind the
// student's Today, its cards as L1 panes, the LedBoard opaque, and nothing that needs a pane
// left on the lit page. Staff Today (the office) stays opaque, with no ambient light.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
let mockRole = "student";
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1", name: "Asha Rawat", role: mockRole } }),
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { navigate: jest.fn(), push: jest.fn() },
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@/lib/student-api", () => ({
  student: {
    board: jest.fn(async () => ({ posts: mockPosts })),
    boardSeen: jest.fn(async () => undefined),
    // Refused, so the out-of-office card shows its danger line.
    callMe: jest.fn(async () => {
      const { ApiError: Refused } = jest.requireActual("@/lib/api");
      throw new Refused(409, "You're not out.");
    }),
  },
}));
jest.mock("expo-location", () => ({}));
let mockProblem: "ask" | null = null;
jest.mock("@/notify/use-notification-problem", () => ({
  useNotificationProblem: () => ({ problem: mockProblem, fix: jest.fn() }),
}));
jest.mock("@/lib/view-as", () => ({ useViewAs: () => null }));
jest.mock("@/lib/today-cache-store", () => ({
  loadTodayCache: jest.fn(async () => null),
  saveTodayCache: jest.fn(async () => undefined),
}));
jest.mock("@/notify/notify", () => ({
  allowNotifications: jest.fn(async () => true),
  dismissStaleBoardNotifications: jest.fn(async () => undefined),
  syncReturnReminders: jest.fn(async () => undefined),
}));
jest.mock("@/notify/channels", () => ({ syncLeaveChannels: jest.fn(async () => undefined) }));
jest.mock("@/notify/late-check", () => ({ useLateCheckAnswered: () => undefined }));
jest.mock("@/location/task", () => ({ stopOutingShare: jest.fn(async () => undefined) }));
jest.mock("@/gate/intent", () => ({ setSafeReturnTicked: jest.fn() }));
// Cards with their own tests and their own calls: not what these tests are about. The
// notifications card and the out-of-office card stay real, so the layer walk sees their words.
jest.mock("@/screens/running-late", () => ({ RunningLate: () => null }));
jest.mock("@/screens/correction-sheet", () => ({ CorrectionSheet: () => null }));
jest.mock("@/screens/outing-request", () => ({ RequestSheet: () => null }));
jest.mock("@/screens/office/NoticeSheet", () => ({ NoticeSheet: () => null }));
jest.mock("@/screens/office/OfficeHome", () => ({
  OfficeHome: () => null,
  officeScope: () => "All hostels",
}));
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
// The page shell: a plain view that keeps Today's props, with the ambient context a real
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
let mockPosts: BoardPost[] = [];
let current: Outing | null = null;
let failCurrent = false;
let recent: Outing[] = [];
let request: OutingRequest | null = null;

const iso = (ms: number): string => new Date(ms).toISOString();
const HOUR = 3_600_000;

/** A form day with no hostel chosen: the rules card shows its warn-toned hostel prompt. */
const rules = (): TodayRules => ({
  day: iso(Date.now()).slice(0, 10),
  day_type: "weekday",
  label: "Weekday",
  rule_set: "Default",
  hostel: null,
  opens_at: iso(Date.now() - HOUR),
  return_by: iso(Date.now() + 3 * HOUR),
  max_minutes: null,
  needs_form: false,
});

const trip = (over: Partial<Outing> = {}): Outing => ({
  id: "o1",
  destination: "Rajpur Road",
  purpose: null,
  left_at: iso(Date.now() - HOUR),
  expected_return_at: iso(Date.now() + HOUR),
  returned_at: null,
  status: "out",
  late_minutes: 0,
  duration_minutes: null,
  out_via: "gate",
  in_via: null,
  ...over,
});

const post: BoardPost = {
  id: 1,
  category: "general",
  title: "Laundry closed",
  body: "Details.",
  from_label: "Hostel office",
  created_at: "2026-11-24T09:00:00+05:30",
  expires_at: "2026-12-01T09:00:00+05:30",
  seen: true,
};

beforeEach(() => {
  mockRole = "student";
  mockPosts = [post];
  current = null;
  failCurrent = false;
  recent = [];
  request = null;
  mockProblem = null;
  call.mockReset();
  call.mockImplementation((async (path: string, init?: { method?: string }) => {
    if (path === "/outings/current") {
      if (failCurrent) throw new ApiError(400, "Couldn't load your trip.");
      return current;
    }
    if (path === "/outings/current/return") throw new ApiError(409, "Already back.");
    if (path === "/campus") return { today: rules() };
    if (path === "/outings/summary") {
      return {
        total: recent.length,
        returned: recent.length,
        returned_late: 0,
        on_time_rate: recent.length ? 1 : null,
        currently: current ? "out" : "in",
      };
    }
    if (path.startsWith("/outings?")) return { items: recent, next_cursor: null };
    if (path === "/outings/request") return request;
    if (path === "/profile") return { emergency_email: null, emergency_name: null };
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  }) as typeof api);
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
  jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(false);
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
});

let rendered: ReactTestRenderer | undefined;

afterEach(async () => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
  await act(async () => setPrefs({ theme: "gate" }));
});

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(Today));
  });
  await act(async () => {
    await Promise.resolve();
  });
  return tree!;
}

const c = palettes["gate/light"];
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

const text = (tree: ReactTestRenderer, said: string): ReactTestInstance =>
  tree.root.findAllByType(Text).find((t) => words(t).includes(said))!;

describe("the student's Today", () => {
  it("has ambient light behind it", async () => {
    const tree = await render();
    expect(screen(tree).props.ambient).toBe(true);
  });

  it("puts its cards on L1 panes, and keeps the status board opaque", async () => {
    const tree = await render();
    // The rules card, the board card, the first-trip steps and the quick actions.
    for (const said of [
      "Choose your hostel",
      "Laundry closed",
      "Scan the code on the gate tablet",
      "Share live location",
    ]) {
      expect([said, fillOf(text(tree, said))]).toEqual([said, c.glassPane]);
    }
    expect(fillOf(text(tree, "Heading out?"))).toBe(c.board);
  });

  it("lists recent trips on L1 panes", async () => {
    recent = [trip({ id: "r1", status: "returned", returned_at: iso(Date.now() - HOUR / 2) })];
    const tree = await render();
    expect(fillOf(text(tree, "Rajpur Road"))).toBe(c.glassPane);
  });

  it("leaves nothing that needs a pane on the lit page, even after a failed refresh", async () => {
    const tree = await render();
    failCurrent = true;
    await act(async () => {
      // The page shell keeps the pull-to-refresh control as a prop.
      const refresh = screen(tree).props.refreshControl as { props: { onRefresh: () => void } };
      refresh.props.onRefresh();
      await Promise.resolve();
    });
    // It checks something: the hostel prompt (warn) and the refresh's error (danger).
    expect(text(tree, "Couldn't load your trip.")).toBeDefined();
    expect(flat(text(tree, "Choose your hostel")).color).toBe(c.warn);
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("keeps an error from the trip card on a pane too", async () => {
    current = trip();
    const tree = await render();
    await act(async () => {
      const back = tree.root.find(
        (n) =>
          n.props.accessibilityLabel === "I'm back, without scanning (self-reported)" &&
          typeof n.props.onPress === "function",
      );
      (back.props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(text(tree, "Already back.")).toBeDefined();
    expect(offL1(tree.root, c)).toEqual([]);
  });

  it("drops the panes for plain surfaces under Android's High contrast text", async () => {
    jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(true);
    const tree = await render();
    expect(fillOf(text(tree, "Share live location"))).toBe(c.surface);
  });

  it("reloads when the app comes back to the front", async () => {
    const handlers: ((state: RN.AppStateStatus) => void)[] = [];
    jest.spyOn(RN.AppState, "addEventListener").mockImplementation((_type, listener) => {
      handlers.push(listener as (state: RN.AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof RN.AppState.addEventListener>;
    });
    await render();
    const loads = (): number => call.mock.calls.filter(([p]) => p === "/outings/current").length;
    const before = loads();
    expect(before).toBeGreaterThan(0);
    await act(async () => {
      handlers.forEach((h) => h("active"));
      await Promise.resolve();
    });
    expect(loads()).toBe(before + 1);
  });

  it("puts Help before the phase strip while out, clear of the dock's Scan button", async () => {
    current = trip({ office: { hostel: "Ganga", name: null, phone: null } });
    const tree = await render();
    // Document order: findAll walks the tree depth first, top of the page to bottom.
    const all = tree.root.findAll(() => true);
    const help = all.findIndex((n) => n.props.label === "Help");
    const strip = all.findIndex(
      (n) =>
        typeof n.props.accessibilityLabel === "string" && /^Left /.test(n.props.accessibilityLabel),
    );
    expect(help).toBeGreaterThan(-1);
    expect(strip).toBeGreaterThan(-1);
    expect(help).toBeLessThan(strip);
  });

  describe("while an outing request is waiting", () => {
    const pending = (): OutingRequest => ({
      id: "q1",
      day: iso(Date.now()).slice(0, 10),
      purpose: "Shopping",
      requested_minutes: null,
      status: "pending",
      note: null,
      decided_at: null,
      created_at: iso(Date.now() - HOUR / 2),
      used: false,
      again: false,
    });
    const offCards = (tree: ReactTestRenderer): number =>
      tree.root.findAllByType(Text).filter((t) => words(t) === problemNotice("ask", false).title)
        .length;

    it("says so when notifications are off", async () => {
      request = pending();
      mockProblem = "ask";
      const tree = await render();
      expect(offCards(tree)).toBe(1);
      expect(
        text(tree, "You won't hear when the hostel office decides. Open Lumiback to check"),
      ).toBeDefined();
    });

    it("shows nothing extra when notifications work", async () => {
      request = pending();
      const tree = await render();
      expect(offCards(tree)).toBe(0);
    });

    it("shows only one notifications card while out", async () => {
      request = pending();
      current = trip();
      mockProblem = "ask";
      const tree = await render();
      expect(offCards(tree)).toBe(1);
    });
  });

  // Spec section 6 test 1 checks the tokens in all 6 palettes; the walk does too.
  for (const key of Object.keys(palettes) as (keyof typeof palettes)[]) {
    it(`keeps the out-of-office and notifications cards' words on a pane (${key})`, async () => {
      const [theme, mode] = key.split("/") as ["gate" | "led" | "dusk", "light" | "dark"];
      const p = palettes[key];
      await act(async () => setPrefs({ theme }));
      jest.spyOn(RN, "useColorScheme").mockReturnValue(mode);
      current = trip({ office: { hostel: "Ganga", name: null, phone: null } });
      mockProblem = "ask";
      const tree = await render();
      await act(async () => {
        const ask = tree.root.find(
          (n) =>
            n.props.accessibilityLabel === "Ask the office to call me" &&
            typeof n.props.onPress === "function",
        );
        (ask.props.onPress as () => void)();
        await Promise.resolve();
      });
      // It checks something: the real cards are on screen, and the refusal is in danger red.
      expect(text(tree, "Ganga hostel office")).toBeDefined();
      expect(text(tree, problemNotice("ask", false).title)).toBeDefined();
      const refused = tree.root
        .findAllByType(Text)
        .filter((t) => flat(t).color === p.danger && t.props.accessibilityRole === "alert");
      expect(refused.length).toBeGreaterThan(0);
      expect(offL1(tree.root, p)).toEqual([]);
    });
  }
});

describe("staff Today (the office)", () => {
  it("stays opaque: no ambient light", async () => {
    mockRole = "warden";
    call.mockImplementation((async () => ({})) as typeof api);
    const tree = await render();
    expect(screen(tree).props.ambient).toBeFalsy();
  });
});
