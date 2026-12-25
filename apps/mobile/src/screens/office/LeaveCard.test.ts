import { createElement } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { OfficeLeave, OfficeOuting } from "@/lib/types";
import { LeaveCard } from "@/screens/office/LeaveCard";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
// The icon font needs native modules jest doesn't have; icons carry no words anyway.
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn() } }));

let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  jest.restoreAllMocks();
  if (tree) act(() => tree!.unmount());
  tree = undefined;
});

const OUTING: OfficeOuting = {
  id: "o1",
  student_id: "s1",
  name: "Riya Sharma",
  email: null,
  roll_no: "22CS001",
  destination: null,
  left_at: "2026-12-19T18:05:00+05:30",
  expected_return_at: "2026-12-21T20:00:00+05:30",
  returned_at: null,
  status: "overdue",
  late_minutes: 45,
  out_via: "gate",
  out_gate: "Main gate",
  in_via: null,
};

function leave(over: Partial<OfficeLeave> = {}): OfficeLeave {
  return {
    id: "l1",
    student_id: "s1",
    name: "Riya Sharma",
    email: null,
    roll_no: "22CS001",
    hostel: "Hostel A",
    start_day: "2026-12-19",
    end_day: "2026-12-21",
    nights: 2,
    destination: "Dehradun",
    reason: null,
    parent_knows_at: "2026-12-17T10:00:00+05:30",
    status: "approved",
    phase: "overdue",
    called_parent: false,
    decided_by: "Warden",
    decided_at: "2026-12-17T12:00:00+05:30",
    note: null,
    created_at: "2026-12-17T10:00:00+05:30",
    outing_id: "o1",
    expected_return_at: OUTING.expected_return_at,
    emergency_name: null,
    emergency_relation: null,
    emergency_phone: null,
    original_end_day: null,
    waiting_on: null,
    outing: OUTING,
    ...over,
  };
}

function render(props: Parameters<typeof LeaveCard>[0]): ReactTestRenderer {
  act(() => {
    tree = create(createElement(LeaveCard, props));
  });
  return tree!;
}

function words(t: ReactTestRenderer): string[] {
  return t.root.findAllByType(Text).map((node: ReactTestInstance) => {
    const children = node.props.children as unknown;
    return (Array.isArray(children) ? children : [children])
      .filter((c) => typeof c === "string" || typeof c === "number")
      .join("");
  });
}

describe("the office Leave card with its outing", () => {
  it("says when they left and how late so far, with Record return and no Fix return", () => {
    const shown = words(
      render({
        leave: leave(),
        onChanged: () => undefined,
        onRecordReturn: () => undefined,
        onCorrect: () => undefined,
      }),
    );
    expect(shown).toContain("Left Sat 19 Dec, 6:05 PM · Verified at Main gate");
    expect(shown).toContain("45 min late");
    expect(shown).toContain("Record return");
    expect(shown).not.toContain("Fix return");
    expect(shown.some((w) => w.startsWith("Back "))).toBe(false);
  });

  it("says when they came back, and offers Fix return only then", () => {
    const back: OfficeOuting = {
      ...OUTING,
      status: "returned",
      returned_at: "2026-12-21T21:30:00+05:30",
      in_via: "gate",
      late_minutes: 90,
    };
    const shown = words(
      render({
        leave: leave({ phase: "back", outing: back }),
        onChanged: () => undefined,
        onCorrect: () => undefined,
      }),
    );
    expect(shown).toContain("Back Mon 21 Dec, 9:30 PM");
    expect(shown).toContain("1 h 30 min late");
    expect(shown).toContain("Fix return");
  });

  it("adds nothing before the leave starts", () => {
    const shown = words(
      render({
        leave: leave({ phase: "booked", outing: null, outing_id: null }),
        onChanged: () => undefined,
        onCorrect: () => undefined,
      }),
    );
    expect(shown.some((w) => w.startsWith("Left "))).toBe(false);
    expect(shown).not.toContain("Fix return");
  });
});
