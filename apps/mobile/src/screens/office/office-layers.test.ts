import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import OfficeLayout from "@/app/office/_layout";
import OfficeBoard from "@/app/office/board/index";
import StudentHistory from "@/app/office/student/[id]";
import { office } from "@/lib/office-api";
import { flat } from "@/screens/layers.testing";
import { headerTitle } from "@/ui/tab-stack";
import { palettes, type } from "@/ui/theme";

// Redesign Phase 2, app office (spec section 3: "Office (staff): no ambient, opaque surface, type
// and grid only, tabs 48"; "office/student and office/board routes: none, opaque"). A staff
// screen stays plain: no ambient light, no glass panes, 48 dp tabs, and the native header's
// title on the headline step like every other pushed screen.

const STUDENT_ID = "6f1c1c1e-8f7a-4a51-9a39-3c3b1b7f0a11";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test", WEB_URL: "https://web.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
const mockStack = jest.fn((_props: { screenOptions?: Record<string, unknown> }) => null);
jest.mock("expo-router", () => {
  const Stack = (props: { screenOptions?: Record<string, unknown>; children?: ReactNode }) =>
    mockStack(props);
  Stack.Screen = function Screen(): null {
    return null;
  };
  const { useEffect } = jest.requireActual("react");
  return {
    Stack,
    Redirect: function Redirect(): null {
      return null;
    },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    router: { push: jest.fn() },
    useLocalSearchParams: () => ({ id: "6f1c1c1e-8f7a-4a51-9a39-3c3b1b7f0a11" }),
  };
});
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ status: "signedIn", user: { id: "w1", name: "Meena", role: "warden" } }),
}));
jest.mock("@/lib/office-api", () => ({
  office: {
    overview: jest.fn(),
    studentRecord: jest.fn(),
    recordOutings: jest.fn(),
    board: jest.fn(),
    withdrawBoardPost: jest.fn(),
  },
}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
// The View as frame (its own safe-area provider) is view-as-banner.test.ts's subject.
jest.mock("@/ui/view-as-banner", () => ({
  ViewAsFrame: ({ children }: { children: ReactNode }) => children,
}));
const mockBackdrop = jest.fn((_props: { ambient?: boolean }) => null);
jest.mock("@/ui/backdrop", () => ({
  DotBackground: (props: { ambient?: boolean }) => mockBackdrop(props),
}));
jest.mock("react-native-safe-area-context", () => {
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("react-native-safe-area-context"),
    SafeAreaView: ({ children }: { children: ReactNode }) => h(V, null, children),
    useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
  };
});

const c = palettes["gate/light"];
const api = office as jest.Mocked<typeof office>;
let rendered: ReactTestRenderer | undefined;

beforeEach(() => {
  mockBackdrop.mockClear();
  api.overview.mockResolvedValue({
    out_now: 0,
    overdue: 0,
    open_escalations: 0,
    pending_requests: 0,
    corrections: 0,
    leave_enabled: false,
  } as Awaited<ReturnType<typeof office.overview>>);
  api.studentRecord.mockResolvedValue({
    student: {
      id: STUDENT_ID,
      name: "Riya Sharma",
      email: "riya@example.com",
      roll_no: "21CS001",
      role: "student",
      hostel_id: "h1",
      hostel: "Ganga",
      phone: "98765 43210",
      emergency_name: "Asha Sharma",
      emergency_relation: "Mother",
      emergency_phone: "98765 43211",
      status: "overdue",
      account: "active",
    },
    outings: 4,
    late: 1,
    open_escalations: 1,
    requests: 0,
  } as Awaited<ReturnType<typeof office.studentRecord>>);
  api.recordOutings.mockResolvedValue({ items: [], next_before: null });
  api.board.mockResolvedValue({ posts: [] });
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  jest.restoreAllMocks();
});

async function render(screen: () => ReactNode): Promise<ReactTestRenderer> {
  await act(async () => {
    rendered = create(createElement(screen));
  });
  return rendered!;
}

/** Every fill drawn on the screen. */
const fills = (tree: ReactTestRenderer): unknown[] =>
  tree.root
    .findAll((n: ReactTestInstance) => n.type === View)
    .map((n) => flat(n).backgroundColor)
    .filter((bg) => typeof bg === "string");

function expectPlain(tree: ReactTestRenderer): void {
  expect(mockBackdrop).toHaveBeenCalled();
  for (const [props] of mockBackdrop.mock.calls) expect(props.ambient ?? false).toBe(false);
  expect(fills(tree)).not.toContain(c.glassPane);
  // It checks something: the screen has opaque surfaces.
  expect(fills(tree)).toContain(c.surface);
}

describe("the hostel office stays plain", () => {
  it("a student's history: no ambient light, opaque surfaces, 48 dp tabs", async () => {
    const tree = await render(StudentHistory);
    expect(api.studentRecord).toHaveBeenCalledWith(STUDENT_ID);
    expectPlain(tree);
    // The History tabs (a Segmented): each pressable tab, by its role.
    const tabs = tree.root.findAll(
      (n) => n.props.accessibilityRole === "tab" && typeof n.props.onPress === "function",
    );
    expect(tabs.length).toBeGreaterThan(1);
    for (const t of tabs) expect(flat(t).minHeight).toBeGreaterThanOrEqual(48);
    // The counts take the headline step, not a literal.
    const count = tree.root.findAll((n) => n.props.accessibilityLabel === "Outings: 4")[0]!;
    const figure = count.findAll((n) => flat(n).fontSize !== undefined)[0]!;
    expect(flat(figure).fontSize).toBe(type.headline.fontSize);
  });

  it("the office board: no ambient light and no glass", async () => {
    const tree = await render(OfficeBoard);
    expect(api.board).toHaveBeenCalled();
    expect(mockBackdrop).toHaveBeenCalled();
    for (const [props] of mockBackdrop.mock.calls) expect(props.ambient ?? false).toBe(false);
    expect(fills(tree)).not.toContain(c.glassPane);
  });

  it("titles the office's native header in the headline step, as the tabs' stacks do", async () => {
    await render(OfficeLayout);
    const options = mockStack.mock.calls.at(-1)![0].screenOptions!;
    expect(options.headerTitleStyle).toEqual(headerTitle);
    expect(headerTitle.fontSize).toBe(type.headline.fontSize);
    expect(options.headerStyle).toEqual({ backgroundColor: c.page });
  });
});
