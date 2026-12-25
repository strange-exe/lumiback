import { createElement } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import type { Leave, LeaveList } from "@/lib/types";
import { LeaveCard } from "@/screens/leave-card";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
// The icon font needs native modules jest doesn't have; icons carry no words anyway.
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/lib/student-api", () => ({ student: {} }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn() }));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn() } }));
// The booking sheet isn't what this test is about.
jest.mock("@/screens/leave-sheet", () => ({ LeaveSheet: () => null }));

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

function leave(over: Partial<Leave> = {}): Leave {
  return {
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
    ...over,
  };
}

function render(list: LeaveList, booking: boolean): ReactTestRenderer {
  act(() => {
    tree = create(
      createElement(LeaveCard, { list, booking, out: false, onChange: async () => undefined }),
    );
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

describe("LeaveCard while bookings are closed", () => {
  it("still shows a waiting leave with Cancel, and offers no booking", () => {
    const shown = words(render({ open: leave(), past: [] }, false));
    expect(shown).toContain("Cancel leave");
    expect(shown).not.toContain("Book home leave");
    expect(shown).not.toContain("Book home leave again");
  });

  it("offers a booking while bookings are open and there is no open leave", () => {
    const shown = words(render({ open: null, past: [] }, true));
    expect(shown).toContain("Book home leave");
    expect(shown).not.toContain("Cancel leave");
  });

  it("does not show the declined news while bookings are closed", () => {
    const declined = leave({
      status: "declined",
      decided_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    });
    const shown = words(render({ open: null, past: [declined] }, false));
    expect(shown).not.toContain("Book home leave again");
    expect(shown).not.toContain("Declined");
  });
});
