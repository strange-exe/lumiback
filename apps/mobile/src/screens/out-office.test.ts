import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Linking, Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { telHref } from "@/lib/alerts";
import { ApiError } from "@/lib/api";
import { student } from "@/lib/student-api";
import type { HelpSent, OfficeContact } from "@/lib/types";
import { OutOffice } from "@/screens/out-office";
import { Button } from "@/ui/kit";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
// The icon font needs native modules jest doesn't have; icons carry no words anyway.
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
// No location: the help alert goes without one, straight to sending.
jest.mock("@/location/help-fix", () => ({ helpFix: jest.fn(async () => null) }));
jest.mock("@/lib/student-api", () => ({ student: { help: jest.fn(), callMe: jest.fn() } }));
// The sheet's motion isn't what this test is about: a plain View, marked so the sheet's buttons
// can be told apart from the card's own call button under it.
jest.mock("@/ui/sheet", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? h(V, { testID: "sheet" }, children) : null,
  };
});

const help = student.help as jest.MockedFunction<typeof student.help>;

const OFFICE: OfficeContact = { hostel: "Ganga", name: null, phone: "+91 98765 43210" };
const NO_NUMBER: OfficeContact = { hostel: "Ganga", name: null, phone: null };

let tree: ReactTestRenderer | undefined;
let openURL: jest.SpyInstance;

beforeEach(() => {
  // Press asks this for its motion; never answering keeps the answer out of this test.
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => undefined);
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  help.mockReset();
});

afterEach(() => {
  jest.restoreAllMocks();
  if (tree) act(() => tree!.unmount());
  tree = undefined;
});

function render(office: OfficeContact | null): ReactTestRenderer {
  act(() => {
    tree = create(createElement(OutOffice, { office }));
  });
  return tree!;
}

function words(root: ReactTestInstance): string[] {
  return root.findAllByType(Text).map((node: ReactTestInstance) => {
    const children = node.props.children as unknown;
    return (Array.isArray(children) ? children : [children])
      .filter((c) => typeof c === "string" || typeof c === "number")
      .join("");
  });
}

function sheet(t: ReactTestRenderer): ReactTestInstance | null {
  return t.root.findAll((n) => n.props.testID === "sheet" && typeof n.type !== "string")[0] ?? null;
}

/** The Buttons under `root` whose accessible name starts with `name`. */
function buttons(root: ReactTestInstance, name: string): ReactTestInstance[] {
  return root.findAllByType(Button).filter((b) => {
    const props = b.props as { label: string; accessibilityLabel?: string };
    return (props.accessibilityLabel ?? props.label).startsWith(name);
  });
}

async function press(button: ReactTestInstance | undefined): Promise<void> {
  if (!button) throw new Error("No such button on screen");
  await act(async () => {
    (button.props as { onPress: () => void }).onPress();
  });
}

async function openAndSend(t: ReactTestRenderer): Promise<ReactTestInstance> {
  await press(buttons(t.root, "Help: send a help alert")[0]);
  await press(buttons(sheet(t)!, "Send help alert")[0]);
  return sheet(t)!;
}

const SENT: HelpSent = { office: OFFICE, office_told: 1, followers_told: 0, contact_told: false };

describe("Help sheet before sending", () => {
  it("offers a call to the hostel office when it has a number", async () => {
    const t = render(OFFICE);
    await press(buttons(t.root, "Help: send a help alert")[0]);
    expect(buttons(sheet(t)!, "Call the hostel office")).toHaveLength(1);
  });

  it("says the office has no number when it has none", async () => {
    const t = render(NO_NUMBER);
    await press(buttons(t.root, "Help: send a help alert")[0]);
    expect(buttons(sheet(t)!, "Call the hostel office")).toHaveLength(0);
    expect(words(sheet(t)!)).toContain("Your hostel office has no number in Lumiback yet.");
  });
});

describe("Help sheet while the alert is sending", () => {
  it("keeps the call button, and it dials the office", async () => {
    help.mockReturnValue(new Promise<HelpSent>(() => undefined));
    const t = render(OFFICE);
    const open = await openAndSend(t);
    expect(words(open)).toContain("Sending…");
    expect(words(open)).toContain(
      "Still sending. If it is urgent, call now: the alert keeps going.",
    );
    const call = buttons(open, "Call the hostel office");
    expect(call).toHaveLength(1);
    await press(call[0]);
    expect(openURL).toHaveBeenCalledWith(telHref(OFFICE.phone!));
  });

  it("can be closed, and the card then shows the result once it arrives", async () => {
    let answer: (sent: HelpSent) => void = () => undefined;
    help.mockReturnValue(
      new Promise<HelpSent>((resolve) => {
        answer = resolve;
      }),
    );
    const t = render(OFFICE);
    const open = await openAndSend(t);
    await press(buttons(open, "Close")[0]);
    expect(sheet(t)).toBeNull();
    expect(words(t.root)).toContain("Sending your help alert…");

    await act(async () => answer(SENT));
    expect(sheet(t)).toBeNull();
    expect(words(t.root)).toContain("Help is on its way to the hostel office");
    expect(words(t.root)).not.toContain("Sending your help alert…");

    // Help opens the sheet again on the result, not a fresh "Send a help alert?".
    await press(buttons(t.root, "Help: send a help alert")[0]);
    expect(buttons(sheet(t)!, "Done")).toHaveLength(1);
  });
});

describe("Help sheet after a failure", () => {
  it("shows the error and the call button together", async () => {
    help.mockRejectedValue(new ApiError(0, "Couldn't reach Lumiback. Check your connection."));
    const t = render(OFFICE);
    const open = await openAndSend(t);
    expect(words(open)).toContain("Couldn't reach Lumiback. Check your connection.");
    expect(buttons(open, "Call the hostel office")).toHaveLength(1);
    expect(buttons(open, "Send help alert")).toHaveLength(1);
  });
});
