import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { api, ApiError } from "@/lib/api";
import type { Contacts } from "@/lib/types";
import { SharePanel } from "@/screens/share-panel";

// The Start card's "Share with" block: share contacts load beside the form and never hold up
// the Start button; picked people are sent as viewer ids, and nobody is ticked to begin with.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("@/lib/session", () => ({}));
jest.mock("@/lib/api", () => ({ ...jest.requireActual("@/lib/api"), api: jest.fn() }));
jest.mock("@/location/task", () => ({
  isSending: jest.fn(() => Promise.resolve(false)),
  sendingShareIds: jest.fn(() => Promise.resolve([])),
  sendProblem: jest.fn(() => Promise.resolve(null)),
  startSending: jest.fn(() => Promise.resolve("started")),
  stopSending: jest.fn(() => Promise.resolve()),
}));
jest.mock("@/location/settings", () => ({
  openLocationSettings: jest.fn(),
  settingsLabel: () => "Open settings",
}));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn(() => Promise.resolve(true)) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  // Each focus effect runs on mount, as on a focused screen; __refocus() runs them all again,
  // as when the student comes back to the tab.
  const refocus = new Set<() => void>();
  return {
    router: { push: jest.fn() },
    useFocusEffect: (effect: () => void | (() => void)) =>
      useEffect(() => {
        let cleanup = effect();
        const again = (): void => {
          cleanup?.();
          cleanup = effect();
        };
        refocus.add(again);
        return () => {
          refocus.delete(again);
          cleanup?.();
        };
      }, [effect]),
    __refocus: () => refocus.forEach((again) => again()),
  };
});
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@/ui/haptics", () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock("@/ui/backdrop", () => ({ DotBackground: () => null }));
jest.mock("@/ui/sheet", () => ({ Sheet: () => null }));
jest.mock("@/ui/LiveMap", () => ({ LiveMap: () => null }));
jest.mock("@/ui/illustration", () => ({ Illustration: () => null }));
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
const { __refocus: refocus } = jest.requireMock<{ __refocus: () => void }>("expo-router");
const at = "2026-12-20T10:00:00Z";
const arjun = {
  id: "0b8f4a52-8d1e-4f3c-9a51-3f1e2d4c5b6a",
  name: "Arjun Mehta",
  email: "a@geu.ac.in",
};

const lists: Contacts = {
  outgoing: [
    {
      id: "c1",
      email: arjun.email,
      status: "accepted",
      person: arjun,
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

const share = {
  id: "5f0c2a1e-0000-4000-8000-000000000001",
  source: "app",
  ends_when: "time",
  status: "active",
  ends_at: "2026-12-20T12:00:00Z",
  created_at: at,
  ended_at: null,
  ended_reason: null,
  viewers: [],
};

/** Serves the Share tab: no share running, `contacts` for GET /contacts, `start` for a start. */
function serve({
  contacts = () => Promise.resolve(lists),
  start = () => Promise.resolve(share),
}: {
  contacts?: () => Promise<unknown>;
  start?: () => Promise<unknown>;
} = {}): void {
  call.mockImplementation(((path: string, options?: { method?: string }) => {
    const method = options?.method ?? "GET";
    if (path === "/sessions/mine") return Promise.resolve([]);
    if (path === "/contacts") return contacts();
    if (method === "POST" && path === "/sessions") return start();
    return Promise.resolve(undefined);
  }) as typeof api);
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

function control(tree: ReactTestRenderer, label: string): ReactTestInstance {
  const found = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function",
    { deep: false },
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

async function press(tree: ReactTestRenderer, label: string): Promise<void> {
  const node = control(tree, label);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
}

const ticked = (tree: ReactTestRenderer, name: string): boolean =>
  Boolean((control(tree, name).props.accessibilityState as { checked?: boolean }).checked);

const starts = (): unknown[] =>
  call.mock.calls
    .filter(([path, options]) => path === "/sessions" && options?.method === "POST")
    .map(([, options]) => options!.body);

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(View, null, createElement(SharePanel, { header: null })));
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

describe("Start card, Share with", () => {
  it("never waits for the contact list: Start is there while it loads", async () => {
    serve({ contacts: () => new Promise(() => undefined) });
    const tree = await render();
    expect(words(tree)).toContain("Loading your share contacts…");
    expect(control(tree, "Start sharing")).toBeTruthy();
    // Spec 2.2: the legend and the link are there in every state.
    expect(words(tree)).toContain("Share with (optional)");
    expect(control(tree, "Manage share contacts")).toBeTruthy();
  });

  it("says a failed list still leaves sharing with a code", async () => {
    serve({ contacts: () => Promise.reject(new ApiError(0, "Can't reach Lumiback.")) });
    const tree = await render();
    expect(words(tree)).toContain(
      "Couldn't load your share contacts. You can still share with a code.",
    );
    expect(control(tree, "Start sharing")).toBeTruthy();
    expect(words(tree)).toContain("Share with (optional)");
    expect(control(tree, "Manage share contacts")).toBeTruthy();
  });

  it("offers to add one when there are no accepted contacts", async () => {
    serve({ contacts: () => Promise.resolve({ outgoing: [lists.outgoing[1]], incoming: [] }) });
    const tree = await render();
    expect(words(tree)).toContain("Share with (optional)");
    expect(words(tree)).toContain("No share contacts yet.");
    expect(control(tree, "Add one")).toBeTruthy();
    // "Add one" already opens Share contacts; no second link to the same place.
    expect(words(tree)).not.toContain("Manage share contacts");
  });

  it("with no accepted contacts but invites waiting, still links to them with the count", async () => {
    serve({
      contacts: () => Promise.resolve({ outgoing: [lists.outgoing[1]], incoming: lists.incoming }),
    });
    const tree = await render();
    expect(words(tree)).toContain("Share with (optional)");
    expect(words(tree)).toContain("No share contacts yet.");
    expect(control(tree, "Manage share contacts · 1 invite waiting")).toBeTruthy();
  });

  it("starts with nobody ticked each time the tab comes back (spec 12 Q4)", async () => {
    serve();
    const tree = await render();
    await press(tree, "Arjun Mehta");
    expect(ticked(tree, "Arjun Mehta")).toBe(true);
    await act(async () => refocus());
    expect(ticked(tree, "Arjun Mehta")).toBe(false);
  });

  it("drops the too-many message with the ticks when the tab comes back", async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      id: `m${i}`,
      email: `p${i}@geu.ac.in`,
      status: "accepted" as const,
      person: { id: `u-${i}`, name: `Person ${i}`, email: `p${i}@geu.ac.in` },
      created_at: at,
      accepted_at: at,
    }));
    serve({ contacts: () => Promise.resolve({ outgoing: many, incoming: [] }) });
    const tree = await render();
    for (let i = 0; i < 21; i++) await press(tree, `Person ${i}`);
    expect(words(tree)).toContain("You can pick up to 20 people.");
    await act(async () => refocus());
    expect(ticked(tree, "Person 0")).toBe(false);
    expect(words(tree)).not.toContain("You can pick up to 20 people.");
  });

  it("keeps the ticks when the start fails for another reason, such as offline (spec 9.10)", async () => {
    const offline = "Can't reach Lumiback. Check your connection and try again.";
    serve({ start: () => Promise.reject(new ApiError(0, offline)) });
    const tree = await render();
    await press(tree, "Arjun Mehta");
    const loads = call.mock.calls.filter(([path]) => path === "/contacts").length;
    await press(tree, "Start sharing");
    expect(words(tree)).toContain(offline);
    expect(ticked(tree, "Arjun Mehta")).toBe(true);
    expect(call.mock.calls.filter(([path]) => path === "/contacts").length).toBe(loads);
  });

  it("lists accepted contacts, none ticked, and starts with no viewer ids", async () => {
    serve();
    const tree = await render();
    expect(words(tree)).toContain("Share with (optional)");
    expect(words(tree)).toContain(
      "They can see you as soon as you start. Anyone else needs a code and your approval.",
    );
    expect(words(tree)).toContain("Manage share contacts · 1 invite waiting");
    expect(words(tree)).not.toContain("dev.k@geu.ac.in");
    expect(ticked(tree, "Arjun Mehta")).toBe(false);
    await press(tree, "Start sharing");
    expect(starts()).toEqual([{ source: "app", duration_minutes: 120 }]);
  });

  it("says who can see you: picked contacts or approved code holders", async () => {
    serve();
    const tree = await render();
    expect(words(tree)).toContain(
      "Pick a share contact or send a code, so a friend or family member can follow you home.",
    );
    expect(words(tree)).toContain(
      "Only people you choose can see you: contacts you tick here, or someone with a code whom you approve. The hostel office can see your last position only if you're very late and don't answer.",
    );
    expect(words(tree)).not.toContain("You approve every person before they see anything.");
  });

  it("sends the people ticked", async () => {
    serve();
    const tree = await render();
    await press(tree, "Arjun Mehta");
    expect(ticked(tree, "Arjun Mehta")).toBe(true);
    await press(tree, "Start sharing");
    expect(starts()).toEqual([
      { source: "app", duration_minutes: 120, viewer_user_ids: [arjun.id] },
    ]);
  });

  it("unticks everyone and loads the list again when a pick is no longer a contact", async () => {
    serve({
      start: () =>
        Promise.reject(new ApiError(422, "You can only share with your accepted contacts")),
    });
    const tree = await render();
    await press(tree, "Arjun Mehta");
    const loads = call.mock.calls.filter(([path]) => path === "/contacts").length;
    await press(tree, "Start sharing");
    expect(words(tree)).toContain("You can only share with your accepted contacts");
    expect(ticked(tree, "Arjun Mehta")).toBe(false);
    expect(call.mock.calls.filter(([path]) => path === "/contacts").length).toBe(loads + 1);
  });
});
