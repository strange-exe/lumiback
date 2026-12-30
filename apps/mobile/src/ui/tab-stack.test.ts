import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { TabStack } from "@/ui/tab-stack";
import { palettes, type } from "@/ui/theme";

// Pushed screens' native header (spec section 3, Profile: "native header 18 becomes headline
// 20"): its title takes the headline step from the type scale, not a literal.

const mockStack = jest.fn((_props: { screenOptions?: Record<string, unknown> }) => null);
jest.mock("expo-router", () => {
  const Stack = (props: { screenOptions?: Record<string, unknown>; children?: ReactNode }) =>
    mockStack(props);
  Stack.Screen = function Screen(): null {
    return null;
  };
  return { Stack };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));

let tree: ReactTestRenderer | undefined;

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
});

it("titles a pushed screen's header in the headline step, on the page colour", async () => {
  await act(async () => {
    tree = create(createElement(TabStack));
  });
  const options = mockStack.mock.calls.at(-1)![0].screenOptions!;
  expect(options.headerTitleStyle).toEqual({
    fontFamily: type.headline.fontFamily,
    fontSize: 20,
  });
  expect(options.headerStyle).toEqual({ backgroundColor: palettes["gate/light"].page });
});
