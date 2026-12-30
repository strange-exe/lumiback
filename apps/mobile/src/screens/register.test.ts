import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, TextInput } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import Register from "@/app/(auth)/register";
import { ApiError, issuesOf } from "@/lib/api";
import { Button, Field } from "@/ui/kit";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
const mockPush = jest.fn();
jest.mock("expo-router", () => {
  const { createElement: h } = jest.requireActual("react");
  const { Text: RNText } = jest.requireActual("react-native");
  return {
    router: { push: (...args: unknown[]) => mockPush(...args) },
    Link: ({ children }: { children: ReactNode }) => h(RNText, null, children),
  };
});
const mockRegister = jest.fn();
jest.mock("@/lib/auth", () => ({ useAuth: () => ({ register: mockRegister }) }));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));

let rendered: ReactTestRenderer | undefined;
/** Each text box's focus(), in the form's order. */
let focus: jest.Mock[] = [];

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(Register));
  });
  // The test TextInput's methods are shared mocks: give each box its own focus() to tell them apart.
  focus = tree!.root.findAllByType(TextInput).map((box) => {
    const mock = jest.fn();
    (box.instance as { focus: () => void }).focus = mock;
    return mock;
  });
  return tree!;
}

const field = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((n) => n.type === Field && n.props.label === label)[0]!;

async function type(tree: ReactTestRenderer, label: string, text: string): Promise<void> {
  const input = field(tree, label).findAllByType(TextInput)[0]!;
  await act(async () => (input.props.onChangeText as (t: string) => void)(text));
}

async function submit(tree: ReactTestRenderer): Promise<void> {
  const button = tree.root.findAllByType(Button).find((b) => b.props.label === "Create account");
  await act(async () => (button!.props.onPress as () => void)());
}

const words = (tree: ReactTestRenderer): string =>
  tree.root
    .findAllByType(Text)
    .map((t) => [t.props.children].flat(Infinity).join(""))
    .join(" ");

beforeEach(() => {
  mockRegister.mockReset();
  mockPush.mockReset();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

describe("sign-up form", () => {
  it("checks the fields before sending, shows each problem under its field, and focuses the first", async () => {
    const tree = await render();
    await type(tree, "University email", "riya@geu");
    await submit(tree);
    expect(mockRegister).not.toHaveBeenCalled();
    expect(field(tree, "Full name").props.error).toBe("Enter your full name.");
    expect(field(tree, "University email").props.error).toBe(
      "Enter the full email address, like student_id@geu.ac.in.",
    );
    expect(field(tree, "Password").props.error).toBe("Choose a password.");
    expect(field(tree, "Roll number (optional)").props.error).toBeUndefined();
    expect(focus[0]).toHaveBeenCalled();
    expect(focus[1]).not.toHaveBeenCalled();
    // Focus reads the first problem with its field; live regions would say it a second time.
    for (const label of ["Full name", "University email", "Password", "Roll number (optional)"]) {
      expect(field(tree, label).props.announce).toBe(false);
    }
  });

  it("chains the keyboard from field to field and sends from the last", async () => {
    const tree = await render();
    const inputs = tree.root.findAllByType(TextInput).filter((n) => n.props.onChangeText);
    expect(inputs.map((n) => n.props.returnKeyType)).toEqual(["next", "next", "next", "go"]);
    await act(async () => (inputs[0]!.props.onSubmitEditing as () => void)());
    expect(focus[1]).toHaveBeenCalled();
    await act(async () => (inputs[1]!.props.onSubmitEditing as () => void)());
    expect(focus[2]).toHaveBeenCalled();
  });

  it("clears a field's error as it's corrected", async () => {
    const tree = await render();
    await submit(tree);
    expect(field(tree, "Full name").props.error).toBe("Enter your full name.");
    await type(tree, "Full name", "Riya");
    expect(field(tree, "Full name").props.error).toBeUndefined();
  });

  it("shows a server refusal under the field it's about, not as one unlabelled line", async () => {
    mockRegister.mockRejectedValue(
      new ApiError(
        422,
        "password is too common",
        null,
        issuesOf({
          detail: [
            { type: "value_error", loc: ["body"], msg: "Value error, password is too common" },
          ],
        }),
      ),
    );
    const tree = await render();
    await type(tree, "Full name", "Riya Sharma");
    await type(tree, "University email", "riya@geu.ac.in");
    await type(tree, "Password", "qwertyuiop");
    await submit(tree);
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(field(tree, "Password").props.error).toBe("This password is too common.");
    expect(focus[2]).toHaveBeenCalled();
  });

  it("keeps a refusal that belongs to no field (taken, too many tries) above the button", async () => {
    mockRegister.mockRejectedValue(
      new ApiError(429, "Too many attempts. Try again in 15 minutes."),
    );
    const tree = await render();
    await type(tree, "Full name", "Riya Sharma");
    await type(tree, "University email", "riya@geu.ac.in");
    await type(tree, "Password", "lanterns-at-dusk");
    await submit(tree);
    expect(words(tree)).toContain("Too many attempts. Try again in 15 minutes.");
    expect(field(tree, "Password").props.error).toBeUndefined();
  });

  it("sends a valid form and opens the code screen", async () => {
    mockRegister.mockResolvedValue({ email: "riya@geu.ac.in", code_expires_in_minutes: 15 });
    const tree = await render();
    await type(tree, "Full name", "Riya Sharma");
    await type(tree, "University email", "riya@geu.ac.in");
    await type(tree, "Password", "lanterns-at-dusk");
    await submit(tree);
    expect(mockRegister).toHaveBeenCalledWith({
      name: "Riya Sharma",
      email: "riya@geu.ac.in",
      password: "lanterns-at-dusk",
      rollNo: "",
    });
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/verify",
      params: { email: "riya@geu.ac.in" },
    });
  });
});
