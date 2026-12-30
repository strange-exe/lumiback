import { createElement } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import Verify from "@/app/(auth)/verify";
import { Button } from "@/ui/kit";

// "Send a new code" on the verify screen: a second tap while the first send is still on its
// way (a slow or cold-starting server) must not ask for another email, or the server's
// 3 codes per 15 minutes are used up by one impatient student.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-router", () => ({
  router: { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: () => false },
  useLocalSearchParams: () => ({ email: "riya@geu.ac.in" }),
}));
const mockResend = jest.fn();
jest.mock("@/lib/auth", () => ({
  SignUpPasswordNeeded: class extends Error {},
  useAuth: () => ({
    verify: jest.fn(),
    resend: (email: string) => mockResend(email),
    hasSignUpPassword: () => true,
  }),
}));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn(), success: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(Verify));
  });
  return tree!;
}

const resendButton = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Button).find((b) => b.props.label === "Send a new code")!;

beforeEach(() => {
  mockResend.mockReset();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
});

describe("verify: send a new code", () => {
  it("is busy while a send is on its way, so a second tap sends nothing", async () => {
    let answer: () => void = () => undefined;
    mockResend.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const tree = await render();
    await act(async () => (resendButton(tree).props.onPress as () => void)());
    expect(mockResend).toHaveBeenCalledTimes(1);
    expect(resendButton(tree).props.busy).toBe(true);
    await act(async () => (resendButton(tree).props.onPress as () => void)());
    expect(mockResend).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    // Answered: no longer busy, and the short wait before another send has started.
    expect(resendButton(tree).props.busy).toBe(false);
    expect(resendButton(tree).props.disabled).toBe(true);
  });
});
