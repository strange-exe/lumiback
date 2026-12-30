import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, TextInput } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import ForgotPassword from "@/app/(auth)/forgot-password";
import Register from "@/app/(auth)/register";
import Verify from "@/app/(auth)/verify";
import { flat, offL1, words } from "@/screens/layers.testing";
import { DotBackground } from "@/ui/backdrop";
import { Button, Field } from "@/ui/kit";
import { palettes } from "@/ui/theme";

// Redesign Phase 2, app auth (spec section 3: "register, verify, forgot-password: ambient, form
// card L1"). Each screen has ambient light behind it; its fields, buttons and red words sit on
// one L1 pane, and only plain text sits on the light itself (spec 2.4).

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("expo-router", () => {
  const { createElement: h } = jest.requireActual("react");
  const { Text: RNText } = jest.requireActual("react-native");
  return {
    router: { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: () => false },
    useLocalSearchParams: () => ({ email: "riya@geu.ac.in" }),
    Link: ({ children }: { children: unknown }) => h(RNText, null, children),
  };
});
jest.mock("@/lib/auth", () => ({
  SignUpPasswordNeeded: class extends Error {},
  useAuth: () => ({
    register: jest.fn(),
    verify: jest.fn(),
    resend: jest.fn(),
    // No kept password: verify also asks for it, so both its fields are on screen.
    hasSignUpPassword: () => false,
  }),
}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn(), success: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

const c = palettes["gate/light"];
let rendered: ReactTestRenderer | undefined;

async function render(screen: () => ReactNode): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(screen));
  });
  return rendered!;
}

async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const b = tree.root.findAllByType(Button).find((n) => n.props.label === label);
  expect(b).toBeTruthy();
  await act(async () => (b!.props.onPress as () => void)());
}

/** The first fill behind a node: the colour it is drawn on. */
function fillUnder(node: ReactTestInstance): unknown {
  for (let p = node.parent; p; p = p.parent) {
    const bg = flat(p).backgroundColor;
    if (typeof bg === "string" && bg !== "transparent") return bg;
  }
  return undefined;
}

/** Every field and button on screen with what it sits on, by its label. (A field's text box is
 * inside its own raised box, so it is the whole field that is placed.) */
const controls = (tree: ReactTestRenderer): [string, unknown][] => [
  ...tree.root
    .findAll((n) => n.type === Field)
    .map((n): [string, unknown] => [String(n.props.label), fillUnder(n)]),
  ...tree.root
    .findAllByType(Button)
    .map((n): [string, unknown] => [String(n.props.label), fillUnder(n)]),
];

/** Expect ambient light, every control on the L1 pane, and nothing that needs a pane off one. */
function expectFormOnPane(tree: ReactTestRenderer, fields: number, buttons: number): void {
  const backdrops = tree.root.findAllByType(DotBackground);
  expect(backdrops.map((b) => b.props.ambient)).toEqual([true]);
  const found = controls(tree);
  // It checks something: the screen's fields and buttons are all there.
  expect(tree.root.findAllByType(TextInput)).toHaveLength(fields);
  expect(tree.root.findAllByType(Button)).toHaveLength(buttons);
  for (const [label, fill] of found) expect([label, fill]).toEqual([label, c.glassPane]);
  expect(offL1(tree.root, c)).toEqual([]);
}

/** Whether some words in the danger colour are on screen (a form error is showing). */
const showsDanger = (tree: ReactTestRenderer): boolean =>
  tree.root.findAllByType(Text).some((t) => flat(t).color === c.danger && words(t).length > 0);

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

describe("auth screens on ambient light", () => {
  it("register: the four fields, their errors and the button are on the pane", async () => {
    const tree = await render(Register);
    await press(tree, "Create account");
    expect(showsDanger(tree)).toBe(true);
    expectFormOnPane(tree, 4, 1);
  });

  it("verify: the code, the password, the error and both buttons are on the pane", async () => {
    const tree = await render(Verify);
    await press(tree, "Verify email");
    expect(showsDanger(tree)).toBe(true);
    expectFormOnPane(tree, 2, 2);
  });

  it("forgot password: the email, its error and both buttons are on the pane", async () => {
    const tree = await render(ForgotPassword);
    const box = tree.root.findAllByType(TextInput)[0]!;
    await act(async () => (box.props.onChangeText as (t: string) => void)("riya"));
    await press(tree, "Send link");
    expect(showsDanger(tree)).toBe(true);
    expectFormOnPane(tree, 1, 2);
  });

  it("forgot password, once sent: the steps are on the light, the buttons on the pane", async () => {
    const tree = await render(ForgotPassword);
    await press(tree, "Send link");
    expect(words(tree.root.findAllByType(Text).find((t) => words(t).startsWith("1. "))!)).toMatch(
      /^1\. Open the link/,
    );
    expectFormOnPane(tree, 0, 2);
  });
});
