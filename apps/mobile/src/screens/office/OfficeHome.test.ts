import { createElement } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { OfficeOverview } from "@/lib/types";
import { OfficeHome } from "@/screens/office/OfficeHome";

jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
// The icon font needs native modules jest doesn't have; icons carry no words anyway.
jest.mock("@expo/vector-icons/Ionicons", () => () => null);

beforeEach(() => {
  // The LED board's loops wait for this answer; never giving one keeps them (and their timers)
  // out of these tests, which are about words. src/ui/led.test.ts covers the motion.
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

const OVERVIEW: OfficeOverview = {
  out_now: 3,
  overdue: 1,
  open_escalations: 2,
  pending_requests: 4,
  corrections: 5,
};

// What the Today rows say when there's nothing to do: only true when the overview really loaded.
const ZERO_STATE = [
  "Late students who don't answer or aren't back",
  "Today's forms",
  "Students' asks and return times to fix",
];

/** A row is read as "title, detail": does this element's spoken name start with the title? */
const named = (n: ReactTestInstance, title: string): boolean => {
  const label = n.props.accessibilityLabel;
  return typeof label === "string" && (label === title || label.startsWith(`${title}, `));
};

function render(props: Parameters<typeof OfficeHome>[0]): ReactTestRenderer {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = create(createElement(OfficeHome, props));
  });
  return tree!;
}

function words(tree: ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((node: ReactTestInstance) => {
    const children = node.props.children as unknown;
    return (Array.isArray(children) ? children : [children])
      .filter((c) => typeof c === "string" || typeof c === "number")
      .join("");
  });
}

const base = {
  role: "warden" as const,
  refreshing: false,
  onRetry: () => Promise.resolve(),
  onSendNotice: () => undefined,
};

describe("OfficeHome", () => {
  it("shows the error and a retry when the overview didn't load, never zero counts", () => {
    const shown = words(
      render({ ...base, overview: undefined, loading: false, error: "You're offline." }),
    );
    expect(shown.join("\n")).toContain("You're offline.");
    expect(shown).toContain("Try again");
    for (const zero of ZERO_STATE) expect(shown).not.toContain(zero);
    expect(shown.some((s) => /^\d+ out/.test(s) || s === "0")).toBe(false);
    // The rest of the office still opens.
    expect(shown).toContain("Students");
  });

  it("shows no counts while the first load is running", () => {
    const shown = words(render({ ...base, overview: undefined, loading: true, error: null }));
    for (const zero of ZERO_STATE) expect(shown).not.toContain(zero);
    expect(shown).not.toContain("Escalations");
    expect(shown).not.toContain("Try again");
  });

  it("puts who's out on the LED board, in words for screen readers, only once loaded", () => {
    const labels = (tree: ReactTestRenderer): unknown[] =>
      tree.root
        .findAll((n) => typeof n.type !== "string" && n.props.accessible === true)
        .map((n) => n.props.accessibilityLabel);
    const loaded = labels(render({ ...base, overview: OVERVIEW, loading: false, error: null }));
    expect(loaded).toContain("4 students out");
    expect(loaded).toContain("1 late");
    const failed = labels(
      render({ ...base, overview: undefined, loading: false, error: "You're offline." }),
    );
    // Counts only ("4 students out", "1 late"): "Message students who are out" is a row.
    expect(failed.some((l) => typeof l === "string" && /^\d+ .*(out|late)$/.test(l))).toBe(false);
  });

  it("shows the real counts once the overview loaded", () => {
    const shown = words(render({ ...base, overview: OVERVIEW, loading: false, error: null }));
    expect(shown).toContain("2 late students need follow-up");
    expect(shown).toContain("4 waiting for you");
    expect(shown).toContain("4 out, 1 late");
    expect(shown).toContain("5 to look at");
    expect(shown).not.toContain("Try again");
  });

  it("says what Corrections is for when there's nothing to fix", () => {
    const shown = words(
      render({ ...base, overview: { ...OVERVIEW, corrections: 0 }, loading: false, error: null }),
    );
    expect(shown).toContain("Students' asks and return times to fix");
    expect(shown).not.toContain("0");
  });

  it("puts students who pressed Help first, only while someone is waiting", () => {
    const waiting = words(
      render({ ...base, overview: { ...OVERVIEW, open_help: 2 }, loading: false, error: null }),
    );
    expect(waiting).toContain("Asked for help");
    expect(waiting).toContain("2 students pressed Help");
    expect(waiting.indexOf("Asked for help")).toBeLessThan(waiting.indexOf("Escalations"));
    for (const help of [0, undefined]) {
      const none = words(
        render({
          ...base,
          overview: { ...OVERVIEW, open_help: help },
          loading: false,
          error: null,
        }),
      );
      expect(none).not.toContain("Asked for help");
    }
    const failed = words(
      render({ ...base, overview: undefined, loading: false, error: "You're offline." }),
    );
    expect(failed).not.toContain("Asked for help");
  });

  it("opens Late today and the warden contact, like the website's register and My hostel", () => {
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
    router.push.mockClear();
    const tree = render({ ...base, overview: OVERVIEW, loading: false, error: null });
    const press = (label: string): void => {
      const [row] = tree.root.findAll(
        (n) =>
          typeof n.type !== "string" && named(n, label) && typeof n.props.onPress === "function",
      );
      const onPress = row?.props.onPress as (() => void) | undefined;
      if (!onPress) throw new Error(`No row named ${label}`);
      act(() => onPress());
    };
    press("Late today");
    press("Warden contact");
    expect(router.push.mock.calls).toEqual([["/office/late"], ["/office/hostel"]]);
    // Head wardens and admins look after every hostel: the row says so.
    const admin = words(
      render({ ...base, role: "admin", overview: OVERVIEW, loading: false, error: null }),
    );
    expect(admin).toContain("Hostel contacts");
  });

  it("offers a message to the students who are out, named by its audience", () => {
    const shown = words(render({ ...base, overview: OVERVIEW, loading: false, error: null }));
    expect(shown).toContain("Message students who are out");
    expect(shown).toContain(
      "Urgent: a notification now (or email). For things every student should see, post to the hostel board.",
    );
    expect(shown).not.toContain("Send a notice");
  });

  it("offers the hostel board in a section that shows even when the counts didn't load", () => {
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
    for (const overview of [OVERVIEW, undefined]) {
      router.push.mockClear();
      const tree = render({
        ...base,
        overview,
        loading: false,
        error: overview ? null : "You're offline.",
        boardActive: 3,
      });
      const shown = words(tree);
      expect(shown).toContain("Post to the hostel board");
      expect(shown).toContain("3 active posts");
      expect(shown).toContain("Message students who are out");
      const [row] = tree.root.findAll(
        (n) =>
          typeof n.type !== "string" &&
          named(n, "Post to the hostel board") &&
          typeof n.props.onPress === "function",
      );
      act(() => (row!.props.onPress as () => void)());
      expect(router.push.mock.calls).toEqual([["/office/board"]]);
    }
  });

  it("says what the board is for while its count is unknown", () => {
    const shown = words(render({ ...base, overview: OVERVIEW, loading: false, error: null }));
    expect(shown).toContain("Timings, mess, laundry: every student in your hostels sees it");
  });

  it("offers the board to a developer, who has everything any role has (owner, 2026-11-27)", () => {
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
    router.push.mockClear();
    const tree = render({
      ...base,
      role: "developer",
      overview: OVERVIEW,
      loading: false,
      error: null,
      boardActive: 2,
    });
    const shown = words(tree);
    expect(shown).toContain("Post to the hostel board");
    expect(shown).toContain("2 active posts");
    expect(shown).toContain("Message students who are out");
    const [row] = tree.root.findAll(
      (n) =>
        typeof n.type !== "string" &&
        named(n, "Post to the hostel board") &&
        typeof n.props.onPress === "function",
    );
    act(() => (row!.props.onPress as () => void)());
    expect(router.push.mock.calls).toEqual([["/office/board"]]);
  });

  it("shows Home leave only while leave is switched on, with the waiting count", () => {
    for (const leave_enabled of [false, undefined]) {
      const off = words(
        render({
          ...base,
          overview: { ...OVERVIEW, leave_enabled, pending_leave: 2 },
          loading: false,
          error: null,
        }),
      );
      expect(off).not.toContain("Home leave");
    }
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
    router.push.mockClear();
    const tree = render({
      ...base,
      overview: { ...OVERVIEW, leave_enabled: true, pending_leave: 2, on_leave: 3 },
      loading: false,
      error: null,
    });
    const shown = words(tree);
    expect(shown).toContain("Home leave");
    expect(shown).toContain("2 waiting for you, 3 away");
    // The waiting count is a chip with its number as text.
    expect(shown).toContain("2");
    const [row] = tree.root.findAll(
      (n) =>
        typeof n.type !== "string" &&
        named(n, "Home leave") &&
        typeof n.props.onPress === "function",
    );
    act(() => (row!.props.onPress as () => void)());
    expect(router.push.mock.calls).toEqual([
      [{ pathname: "/office/[section]", params: { section: "leave" } }],
    ]);
    const quiet = words(
      render({
        ...base,
        overview: { ...OVERVIEW, leave_enabled: true, pending_leave: 0, on_leave: 0 },
        loading: false,
        error: null,
      }),
    );
    expect(quiet).toContain("Requests to decide, and students away");
  });

  it("keeps the last real counts and says a refresh failed", () => {
    const shown = words(
      render({ ...base, overview: OVERVIEW, loading: false, error: "You're offline." }),
    );
    expect(shown).toContain("2 late students need follow-up");
    expect(shown.join("\n")).toContain("You're offline.");
  });

  it("names a gate whose tablet went silent first, and opens Gates (admins get the list)", () => {
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>("expo-router");
    router.push.mockClear();
    const stale = [{ name: "Main Gate", seen_at: "2026-12-07T19:42:00+05:30" }];
    const tree = render({
      ...base,
      role: "admin",
      overview: { ...OVERVIEW, open_help: 1, stale_kiosks: stale },
      loading: false,
      error: null,
    });
    const shown = words(tree);
    expect(shown).toContain("Main Gate tablet is silent");
    expect(shown).toContain("Not seen since Mon 7 Dec, 7:42 PM");
    // Above Help: no student can scan at that gate until it's back.
    expect(shown.indexOf("Main Gate tablet is silent")).toBeLessThan(
      shown.indexOf("Asked for help"),
    );
    const [row] = tree.root.findAll(
      (n) =>
        typeof n.type !== "string" &&
        // The row reads its detail with its title.
        n.props.accessibilityLabel ===
          "Main Gate tablet is silent, Not seen since Mon 7 Dec, 7:42 PM" &&
        typeof n.props.onPress === "function",
    );
    act(() => (row!.props.onPress as () => void)());
    expect(router.push.mock.calls).toEqual([["/office/gates"]]);

    for (const stale_kiosks of [[], undefined]) {
      const none = words(
        render({ ...base, overview: { ...OVERVIEW, stale_kiosks }, loading: false, error: null }),
      );
      expect(none.join("\n")).not.toContain("tablet is silent");
    }
  });
});
