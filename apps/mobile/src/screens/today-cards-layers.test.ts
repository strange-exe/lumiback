import { createElement, type ReactElement } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { Leave } from "@/lib/types";
import { problemNotice } from "@/notify/plan";
import { flat, offL1, words } from "@/screens/layers.testing";
import { LeaveCard } from "@/screens/leave-card";
import { NotificationProblemCard } from "@/screens/notification-problem";
import { OfflineTrip } from "@/screens/offline-trip";
import { SafeReturnHint } from "@/screens/safe-return";
import { OnAmbient } from "@/ui/surfaces";
import { palettes } from "@/ui/theme";

// Today's remaining cards (spec section 3 app table, "Today cards" and "offline-trip"): on
// Today's ambient light each is an L1 pane, because it holds status-tone words or buttons
// (spec 2.4); off the light (the office, the launch screen) each stays opaque.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("expo-router", () => ({ router: { navigate: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock("@/lib/student-api", () => ({ student: {} }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn() } }));
jest.mock("@/screens/leave-sheet", () => ({ LeaveSheet: () => null }));
jest.mock("@/location/task", () => ({}));
jest.mock("@/location/settings", () => ({}));
jest.mock("@/notify/use-notification-problem", () => ({
  useNotificationProblem: () => ({ problem: "ask", fix: jest.fn() }),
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

/** Renders a card on Today's ambient light (as a Screen with `ambient` does), or off it. */
async function render(card: ReactElement, ambient = true): Promise<ReactTestRenderer> {
  await act(async () => {
    tree = create(createElement(OnAmbient.Provider, { value: ambient }, card));
  });
  return tree!;
}

function fillOf(node: ReactTestInstance): unknown {
  for (let p: ReactTestInstance | null = node; p; p = p.parent) {
    const bg = flat(p).backgroundColor;
    if (typeof bg === "string" && bg !== "transparent") return bg;
  }
  return undefined;
}

const text = (t: ReactTestRenderer, said: string): ReactTestInstance => {
  const found = t.root.findAllByType(Text).find((n) => words(n).includes(said));
  if (!found) throw new Error(`no text "${said}"`);
  return found;
};

/** A booked leave, waiting: the card shows its chip and Cancel. */
const waiting: Leave = {
  id: "l1",
  start_day: "2099-12-19",
  end_day: "2099-12-21",
  nights: 2,
  destination: "Dehradun",
  reason: null,
  status: "pending",
  phase: null,
  note: null,
  decided_at: null,
  created_at: "2099-12-17T10:00:00+05:30",
  original_end_day: null,
};

const leaveCard = (): ReactElement =>
  createElement(LeaveCard, {
    list: { open: waiting, past: [] },
    booking: true,
    out: false,
    onChange: async () => undefined,
  });

const offline = (): ReactElement =>
  createElement(OfflineTrip, {
    view: { asOf: "Offline: as of 9:14 PM", state: "in", outing: null, due: null },
    onRetry: () => undefined,
  });

describe("Today's leave card", () => {
  it("is an L1 pane on the ambient light, with its chip and buttons on it", async () => {
    const t = await render(leaveCard());
    expect(fillOf(text(t, "Home leave"))).toBe(c.glassPane);
    expect(fillOf(text(t, "Cancel leave"))).toBe(c.glassPane);
    expect(offL1(t.root, c)).toEqual([]);
  });

  it("stays opaque off the ambient light", async () => {
    const t = await render(leaveCard(), false);
    expect(fillOf(text(t, "Home leave"))).toBe(c.surface);
  });
});

describe("the safe-return row", () => {
  it("sits on a flat L1 pane on the ambient light", async () => {
    const t = await render(createElement(SafeReturnHint, { offer: { kind: "hint" } }));
    const said = "Add your emergency contact";
    expect(fillOf(text(t, said))).toBe(c.glassPane);
    // Still a 48 dp target.
    const link = t.root.find((n) => n.props.accessibilityRole === "link" && Boolean(n.props.style));
    expect(flat(link).minHeight).toBe(48);
  });
});

describe("the notifications card", () => {
  it("is an L1 pane on the ambient light", async () => {
    const t = await render(createElement(NotificationProblemCard));
    expect(fillOf(text(t, problemNotice("ask", false).title))).toBe(c.glassPane);
  });
});

describe("Today offline", () => {
  it("puts the trip card's words and buttons on an L1 pane, the warn line on its opaque fill", async () => {
    const t = await render(offline());
    const footer = text(t, "Tapping out needs a connection.");
    expect(fillOf(footer)).toBe(c.glassPane);
    // The button is on the same pane as the footer.
    const pane = (n: ReactTestInstance): ReactTestInstance | null => {
      for (let p: ReactTestInstance | null = n; p; p = p.parent) {
        if (flat(p).backgroundColor === c.glassPane) return p;
      }
      return null;
    };
    expect(pane(text(t, "Try again"))).toBe(pane(footer));
    expect(fillOf(text(t, "Offline: as of 9:14 PM"))).toBe(c.warnSoft);
    expect(offL1(t.root, c)).toEqual([]);
  });

  it("is opaque on the launch screen, which has no ambient light", async () => {
    const t = await render(offline(), false);
    expect(fillOf(text(t, "Tapping out needs a connection."))).toBe(c.surface);
  });
});
