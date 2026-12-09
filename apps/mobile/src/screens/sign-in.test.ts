import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import SignIn from "@/app/(auth)/sign-in";
import { SIGNED_OUT_BY_SERVER } from "@/lib/accounts";
import { Notice } from "@/ui/kit";

// 2026-12-07: when the server ends the session (a refused refresh), sign-in says the student
// was signed out instead of opening as if nothing happened. "Email confirmed" (arriving from
// verify) is the newer news, so it wins over that notice.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
let mockParams: Record<string, string | string[]> = {};
jest.mock("expo-router", () => {
  const { createElement: h } = jest.requireActual("react");
  const { Text: RNText } = jest.requireActual("react-native");
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
    useLocalSearchParams: () => mockParams,
    Link: ({ children }: { children: ReactNode }) => h(RNText, null, children),
  };
});
let mockSignedOutByServer = false;
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ signIn: jest.fn(), signedOutByServer: mockSignedOutByServer }),
}));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn(), success: jest.fn() } }));
// The art, the sheet's motion and the page shell aren't what these tests are about.
jest.mock("@/ui/illustration", () => ({ Illustration: () => null }));
jest.mock("@/ui/sheet", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? h(V, null, children) : null,
  };
});
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children }: { children: ReactNode }) => h(V, null, children),
  };
});

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = create(createElement(SignIn));
  });
  rendered = tree;
  return tree!;
}

/** The words inside each notice on screen. */
const notices = (tree: ReactTestRenderer): string[] =>
  tree.root.findAllByType(Notice).map((n) =>
    n
      .findAllByType(Text)
      .map((t) => [t.props.children].flat(Infinity).join(""))
      .join(" "),
  );

const tones = (tree: ReactTestRenderer): unknown[] =>
  tree.root.findAllByType(Notice).map((n) => n.props.tone);

beforeEach(() => {
  mockParams = {};
  mockSignedOutByServer = false;
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
});

describe("sign-in after the server ended the session", () => {
  it("says the student was signed out, as a warning", async () => {
    mockSignedOutByServer = true;
    const tree = await render();
    expect(notices(tree)).toEqual([SIGNED_OUT_BY_SERVER]);
    expect(tones(tree)).toEqual(["warn"]);
  });

  it("shows only the email-confirmed notice when the student arrives from verify", async () => {
    mockSignedOutByServer = true;
    mockParams = { verified: "student@geu.ac.in" };
    const tree = await render();
    expect(notices(tree)).toEqual(["Email confirmed. Sign in to start using Lumiback."]);
  });

  it("shows no notice after a sign-out the student chose", async () => {
    const tree = await render();
    expect(notices(tree)).toEqual([]);
  });
});
