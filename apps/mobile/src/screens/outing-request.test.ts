import { createElement, type ReactNode } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { api } from "@/lib/api";
import type { TodayRules } from "@/lib/types";
import { allowNotifications } from "@/notify/notify";
import { RequestSheet } from "@/screens/outing-request";
import { Button, Field } from "@/ui/kit";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn(async () => true) }));
jest.mock("@/ui/haptics", () => ({ haptic: { success: jest.fn(), warning: jest.fn() } }));
// The sheet's motion isn't what this test is about: a plain View.
jest.mock("@/ui/sheet", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? h(V, null, children) : null,
  };
});

const call = api as jest.MockedFunction<typeof api>;
const allow = allowNotifications as jest.MockedFunction<typeof allowNotifications>;

const HOUR = 3_600_000;
const rules = (): TodayRules => ({
  day: new Date().toISOString().slice(0, 10),
  day_type: "sunday",
  label: "Sunday",
  rule_set: "Default",
  hostel: "Ganga",
  opens_at: new Date(Date.now() - HOUR).toISOString(),
  return_by: new Date(Date.now() + 3 * HOUR).toISOString(),
  max_minutes: null,
  needs_form: true,
});

let tree: ReactTestRenderer | undefined;
let order: string[];

beforeEach(() => {
  order = [];
  call.mockReset();
  call.mockImplementation((async (path: string, init?: { method?: string }) => {
    if (path === "/profile") return {};
    if (path === "/outings/request" && init?.method === "POST") {
      order.push("api");
      return { status: "pending" };
    }
    throw new Error(`unexpected ${path}`);
  }) as typeof api);
  allow.mockReset();
  allow.mockImplementation(async () => {
    order.push("allow");
    return true;
  });
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

async function sendRequest(): Promise<{ onClose: jest.Mock; onSent: jest.Mock }> {
  const onClose = jest.fn(() => void order.push("close"));
  const onSent = jest.fn(async () => void order.push("sent"));
  await act(async () => {
    tree = create(createElement(RequestSheet, { open: true, rules: rules(), onClose, onSent }));
  });
  const purpose = tree!.root.findAllByType(Field).find((f) => f.props.label === "Where and why")!;
  act(() => (purpose.props.onChangeText as (v: string) => void)("Shopping at Pacific Mall"));
  const send = tree!.root.findAllByType(Button).find((b) => b.props.label === "Send for approval")!;
  await act(async () => {
    (send.props.onPress as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { onClose, onSent };
}

describe("RequestSheet asks for notification permission", () => {
  it("after the sheet closes and before Today reloads", async () => {
    const { onSent } = await sendRequest();
    expect(allow).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["api", "close", "allow", "sent"]);
  });

  it("not when the request was refused", async () => {
    call.mockImplementation((async (path: string, init?: { method?: string }) => {
      if (path === "/profile") return {};
      if (init?.method === "POST") {
        const { ApiError } = jest.requireActual("@/lib/api");
        throw new ApiError(409, "You already asked.");
      }
      throw new Error(`unexpected ${path}`);
    }) as typeof api);
    const { onSent } = await sendRequest();
    expect(allow).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });

  it("still reloads Today when asking fails", async () => {
    allow.mockImplementation(async () => {
      throw new Error("no prompt");
    });
    const { onSent } = await sendRequest();
    expect(onSent).toHaveBeenCalledTimes(1);
  });
});
