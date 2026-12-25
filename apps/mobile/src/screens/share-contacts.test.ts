import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import ShareContacts from "@/app/(app)/profile/contacts";
import { api, ApiError } from "@/lib/api";
import type { Contacts } from "@/lib/types";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("@/lib/session", () => ({}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    router: { push: jest.fn() },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
// The sheet's motion isn't what this test is about: an open sheet is its title and children.
jest.mock("@/ui/sheet", () => {
  const { createElement: h } = jest.requireActual("react");
  const { Text: Tx, View: V } = jest.requireActual("react-native");
  return {
    Sheet: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) =>
      open ? h(V, null, h(Tx, null, title), children) : null,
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

const call = api as jest.MockedFunction<typeof api>;
const at = "2026-12-20T10:00:00Z";

const lists: Contacts = {
  outgoing: [
    {
      id: "c1",
      email: "arjun.m@geu.ac.in",
      status: "accepted",
      person: { id: "u-arjun", name: "Arjun Mehta", email: "arjun.m@geu.ac.in" },
      created_at: at,
      accepted_at: at,
    },
    {
      id: "c2",
      email: "dev.k@geu.ac.in",
      status: "pending",
      person: null,
      created_at: at,
      accepted_at: null,
    },
  ],
  incoming: [
    {
      id: "i1",
      owner: { id: "u-riya", name: "Riya Sharma", email: "riya.s@geu.ac.in" },
      status: "pending",
      created_at: at,
      accepted_at: null,
    },
  ],
};

/** Answers GET /contacts with `lists`, and every write with nothing (a 202 or a 204). */
function serve(write: (path: string) => Promise<unknown> = () => Promise.resolve(undefined)) {
  call.mockImplementation(((path: string, options?: { method?: string }) =>
    (options?.method ?? "GET") === "GET" ? Promise.resolve(lists) : write(path)) as typeof api);
}

function words(tree: ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((node: ReactTestInstance) => {
      const children = node.props.children as unknown;
      return (Array.isArray(children) ? children : [children])
        .filter((c) => typeof c === "string")
        .join("");
    })
    .join("\n");
}

/** Presses the one control with this spoken name. */
async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const found = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function",
    { deep: false },
  );
  expect(found).toHaveLength(1);
  await act(async () => {
    (found[0]!.props.onPress as () => void)();
  });
}

function input(tree: ReactTestRenderer, label: string): ReactTestInstance {
  const found = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onChangeText === "function",
    { deep: false },
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

async function type(tree: ReactTestRenderer, label: string, text: string): Promise<void> {
  const field = input(tree, label);
  await act(async () => {
    (field.props.onChangeText as (t: string) => void)(text);
  });
}

const writes = (): [string, unknown][] =>
  call.mock.calls
    .filter(([, options]) => options?.method && options.method !== "GET")
    .map(([path, options]) => [`${options!.method} ${path}`, options!.body]);

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(View, null, createElement(ShareContacts)));
  });
  return rendered!;
}

beforeEach(() => {
  call.mockReset();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

describe("Share contacts", () => {
  it("shows the three sections with each row's state", async () => {
    serve();
    const tree = await render();
    const text = words(tree);
    expect(text).toContain("Invites for you");
    expect(text).toContain("Riya Sharma");
    expect(text).toContain("Accepting does not share your location with them.");
    expect(text).toContain("Arjun Mehta");
    expect(text).toContain("Can be picked when you share");
    expect(text).toContain("Invite sent. Waiting for them to accept.");
    expect(text).toContain("Nobody has added you yet.");
  });

  it("checks the address before sending, and sends nothing for a partial one", async () => {
    serve();
    const tree = await render();
    await type(tree, "Their Lumiback email", "arjun");
    await press(tree, "Send invite");
    expect(words(tree)).toContain("Enter their full email address.");
    expect(writes()).toEqual([]);
  });

  it("sends the invite, says it's saved and loads the lists again (a 202 has no body)", async () => {
    serve();
    const tree = await render();
    const loads = call.mock.calls.length;
    await type(tree, "Their Lumiback email", "  neha.r@geu.ac.in ");
    await press(tree, "Send invite");
    expect(writes()).toEqual([["POST /contacts", { email: "neha.r@geu.ac.in" }]]);
    expect(words(tree)).toContain("Invite saved. If they use Lumiback, they'll see it there.");
    expect(call.mock.calls.length).toBeGreaterThan(loads + 1);
  });

  it("shows the server's sentence under the field and keeps what was typed", async () => {
    serve(() => Promise.reject(new ApiError(429, "Too many attempts. Try again in 12 minutes.")));
    const tree = await render();
    await type(tree, "Their Lumiback email", "neha.r@geu.ac.in");
    await press(tree, "Send invite");
    expect(words(tree)).toContain("Too many attempts. Try again in 12 minutes.");
    expect(input(tree, "Their Lumiback email").props.value).toBe("neha.r@geu.ac.in");
  });

  it("accepts and declines an invite without asking", async () => {
    serve();
    const tree = await render();
    await press(tree, "Accept Riya Sharma");
    await press(tree, "Decline Riya Sharma");
    expect(writes()).toEqual([
      ["POST /contacts/i1/accept", undefined],
      ["DELETE /contacts/i1", undefined],
    ]);
  });

  it("removes a pending invite at once, and asks before removing an accepted contact", async () => {
    serve();
    const tree = await render();
    await press(tree, "Remove dev.k@geu.ac.in");
    expect(writes()).toEqual([["DELETE /contacts/c2", undefined]]);

    await press(tree, "Remove Arjun Mehta");
    expect(writes()).toHaveLength(1);
    expect(words(tree)).toContain("Remove Arjun Mehta?");
    expect(words(tree)).toContain(
      "They lose access to any share you are running now. You can invite them again later.",
    );
    await press(tree, "Keep");
    expect(writes()).toHaveLength(1);

    await press(tree, "Remove Arjun Mehta");
    await press(tree, "Remove");
    expect(writes()).toEqual([
      ["DELETE /contacts/c2", undefined],
      ["DELETE /contacts/c1", undefined],
    ]);
  });

  it("keeps a row's action busy until the lists load again, so it can't be sent twice", async () => {
    // The first load answers at once; the load after a write waits (a slow API).
    let release: () => void = () => undefined;
    let gets = 0;
    call.mockImplementation(((path: string, options?: { method?: string }) => {
      if ((options?.method ?? "GET") !== "GET") return Promise.resolve(undefined);
      gets += 1;
      if (gets === 1) return Promise.resolve(lists);
      return new Promise<Contacts>((resolve) => {
        release = () => resolve(lists);
      });
    }) as typeof api);
    const tree = await render();

    await press(tree, "Accept Riya Sharma");
    await press(tree, "Accept Riya Sharma");
    expect(writes()).toEqual([["POST /contacts/i1/accept", undefined]]);
    await press(tree, "Decline Riya Sharma");
    expect(writes()).toHaveLength(1);
    await act(async () => release());

    await press(tree, "Remove Arjun Mehta");
    await press(tree, "Remove");
    await press(tree, "Remove");
    expect(writes()).toEqual([
      ["POST /contacts/i1/accept", undefined],
      ["DELETE /contacts/c1", undefined],
    ]);
    expect(words(tree)).toContain("Remove Arjun Mehta?");
    await act(async () => release());
    expect(words(tree)).not.toContain("Remove Arjun Mehta?");
  });

  it("says when the lists couldn't load, with Try again", async () => {
    call.mockRejectedValue(
      new ApiError(0, "Can't reach Lumiback. Check your connection and try again."),
    );
    const tree = await render();
    expect(words(tree)).toContain("Couldn't load your share contacts");
    expect(words(tree)).toContain("Try again");
  });
});
