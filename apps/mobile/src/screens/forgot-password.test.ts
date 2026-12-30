import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { createElement } from "react";
import { AccessibilityInfo, Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import ForgotPassword from "@/app/(auth)/forgot-password";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/ui/kit";

// 2026-12-04: a forgotten password is reset with a one-time link in an email, not a 6-digit
// code. The link opens the website's set-password page; the app only asks for the email and
// says what to do next. POST /auth/reset-password is gone from the API.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
const mockBack = jest.fn();
let mockParams: Record<string, string | string[]> = {};
jest.mock("expo-router", () => ({
  router: { back: () => mockBack(), replace: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  api: jest.fn(),
}));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn(), success: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

const mockApi = api as jest.MockedFunction<typeof api>;
let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(ForgotPassword));
  });
  return tree!;
}

const button = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAllByType(Button).find((b) => b.props.label === label);

async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const b = button(tree, label);
  expect(b).toBeTruthy();
  await act(async () => (b!.props.onPress as () => void)());
}

/** The text boxes on screen. */
const inputs = (tree: ReactTestRenderer) => tree.root.findAllByType(TextInput);

async function typeEmail(tree: ReactTestRenderer, text: string): Promise<void> {
  const box = inputs(tree)[0];
  expect(box).toBeTruthy();
  await act(async () => (box!.props.onChangeText as (t: string) => void)(text));
}

/** Every word on screen, joined, so copy checks don't depend on how text is split. */
const words = (tree: ReactTestRenderer): string =>
  tree.root
    .findAllByType(Text)
    .map((t) => [t.props.children].flat(Infinity).join(""))
    .join(" ");

beforeEach(() => {
  mockApi.mockReset().mockResolvedValue(undefined as never);
  mockBack.mockReset();
  mockParams = {};
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
});

describe("forgot password", () => {
  it("asks only for the email, filled in from the sign-in screen", async () => {
    mockParams = { email: ["riya@geu.ac.in", "other@geu.ac.in"] };
    const tree = await render();
    expect(inputs(tree)).toHaveLength(1);
    expect(inputs(tree)[0]!.props.value).toBe("riya@geu.ac.in");
    expect(button(tree, "Send link")).toBeTruthy();
  });

  it("refuses something that isn't an email without asking the server", async () => {
    const tree = await render();
    await typeEmail(tree, "riya");
    await press(tree, "Send link");
    expect(mockApi).not.toHaveBeenCalled();
    expect(words(tree)).toContain("Enter your university email.");
  });

  it("sends a link, then says to open it, set the password on the web page and sign in", async () => {
    const tree = await render();
    await typeEmail(tree, "  Riya@GEU.ac.in ");
    await press(tree, "Send link");
    expect(mockApi).toHaveBeenCalledWith("/auth/forgot-password", {
      method: "POST",
      auth: false,
      body: { email: "riya@geu.ac.in" },
    });
    // No code or password to type here: the link does that on the website.
    expect(inputs(tree)).toHaveLength(0);
    const text = words(tree);
    expect(text).toContain("Check your email");
    expect(text).toContain("riya@geu.ac.in");
    expect(text).toMatch(/1 hour/);
    expect(text).toMatch(/newest link/);
    expect(text).toMatch(/come back and sign in/i);
    expect(text).not.toMatch(/code/i);
    expect(button(tree, "Back to sign in")).toBeTruthy();
  });

  it("sends another link and says only the newest works", async () => {
    const tree = await render();
    await typeEmail(tree, "riya@geu.ac.in");
    await press(tree, "Send link");
    await press(tree, "Send another link");
    expect(mockApi).toHaveBeenCalledTimes(2);
    expect(mockApi).toHaveBeenLastCalledWith("/auth/forgot-password", {
      method: "POST",
      auth: false,
      body: { email: "riya@geu.ac.in" },
    });
    expect(words(tree)).toContain("A new link is on its way. Only the newest link works.");
  });

  it("shows the server's words when sending fails, and stays on the email step", async () => {
    mockApi.mockRejectedValueOnce(new ApiError(429, "Too many requests. Try again in a minute."));
    const tree = await render();
    await typeEmail(tree, "riya@geu.ac.in");
    await press(tree, "Send link");
    expect(words(tree)).toContain("Too many requests. Try again in a minute.");
    expect(inputs(tree)).toHaveLength(1);
  });

  it("goes back to sign in", async () => {
    const tree = await render();
    await typeEmail(tree, "riya@geu.ac.in");
    await press(tree, "Send link");
    await press(tree, "Back to sign in");
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe("the removed reset endpoint", () => {
  const src = join(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
    });

  it("is called from nowhere in the app", () => {
    const callers = files(src).filter((p) =>
      readFileSync(p, "utf8").includes("/auth/reset-password"),
    );
    expect(callers).toEqual([]);
  });
});
