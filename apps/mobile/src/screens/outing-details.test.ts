import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, TextInput, View } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import OutingDetails from "@/app/(app)/profile/outing-details";
import { api, ApiError, issuesOf } from "@/lib/api";
import { Button, Field } from "@/ui/kit";

// The contacts form behaves like sign-up: a problem shows under its field, and typing in that
// field is fixing it, so its error goes until the next save.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/backdrop", () => ({ DotBackground: () => null }));
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
// The page shell (safe areas, dot grid) isn't what this test is about.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children }: { children: ReactNode }) => h(V, null, children),
  };
});

const mockApi = api as jest.MockedFunction<typeof api>;

const profile = {
  hostel_id: null,
  hostel: null,
  phone: "98765 43210",
  emergency_name: "Asha Sharma",
  emergency_relation: "Mother",
  emergency_phone: "12",
  emergency_email: "asha@gmail",
};

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(View, null, createElement(OutingDetails)));
  });
  return tree!;
}

const field = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((n) => n.type === Field && n.props.label === label)[0]!;

async function type(tree: ReactTestRenderer, label: string, text: string): Promise<void> {
  const input = field(tree, label).findAllByType(TextInput)[0]!;
  await act(async () => (input.props.onChangeText as (t: string) => void)(text));
}

async function save(tree: ReactTestRenderer): Promise<void> {
  const button = tree.root.findAllByType(Button).find((b) => b.props.label === "Save contacts");
  await act(async () => (button!.props.onPress as () => void)());
}

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockImplementation((path, init) => {
    if (init?.method === "PATCH") {
      return Promise.reject(
        new ApiError(
          422,
          "Invalid",
          null,
          issuesOf({
            detail: [
              {
                type: "value_error",
                loc: ["body", "contacts", "emergency_phone"],
                msg: "Value error, enter a valid phone number",
              },
            ],
          }),
        ),
      );
    }
    return Promise.resolve((path === "/profile" ? profile : []) as never);
  });
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

describe("contacts form", () => {
  it("clears a field's error as soon as the student types in that field, and only that one", async () => {
    const tree = await render();
    // The email check runs before sending.
    await save(tree);
    expect(field(tree, "Their email (optional)").props.error).toBe(
      "Enter their full email address, like name@gmail.com.",
    );
    await type(tree, "Your phone number", "98765 43211");
    expect(field(tree, "Their email (optional)").props.error).toBeDefined();
    await type(tree, "Their email (optional)", "asha@gmail.com");
    expect(field(tree, "Their email (optional)").props.error).toBeUndefined();

    // A server refusal under its field goes the same way.
    await save(tree);
    expect(field(tree, "Their phone number").props.error).toBe("Enter a valid phone number.");
    await type(tree, "Their phone number", "98765 43212");
    expect(field(tree, "Their phone number").props.error).toBeUndefined();
  });
});
