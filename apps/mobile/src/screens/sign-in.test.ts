import { StatusBar } from "expo-status-bar";
import { createElement, type ReactNode } from "react";
import { AccessibilityInfo, Dimensions, Image, Text, TextInput, View } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import SignIn from "@/app/(auth)/sign-in";
import { SIGNED_OUT_BY_SERVER } from "@/lib/accounts";
import { setPrefs } from "@/lib/prefs";
import { flat, offL1, words } from "@/screens/layers.testing";
import { HERO } from "@/screens/sign-in-hero";
import { Notice } from "@/ui/kit";
import { LedFigure } from "@/ui/led";
import { layout, palettes } from "@/ui/theme";

// 2026-12-07: when the server ends the session (a refused refresh), sign-in says the student
// was signed out instead of opening as if nothing happened. "Email confirmed" (arriving from
// verify) is the newer news, so it wins over that notice.

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
let mockParams: Record<string, string | string[]> = {};
let mockFocused = true;
jest.mock("expo-router", () => {
  const { createElement: h } = jest.requireActual("react");
  const { Text: RNText } = jest.requireActual("react-native");
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
    useLocalSearchParams: () => mockParams,
    useIsFocused: () => mockFocused,
    // With asChild the child is the touch target, so it renders as itself.
    Link: ({ children, asChild }: { children: ReactNode; asChild?: boolean }) =>
      asChild ? children : h(RNText, null, children),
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
// The page shell: a plain view that keeps the props sign-in gives it (ambient, scrolling),
// with the ambient context a real Screen provides.
jest.mock("@/ui/kit", () => {
  const actual = jest.requireActual("@/ui/kit");
  const { OnAmbient } = jest.requireActual("@/ui/surfaces");
  const { createElement: h } = jest.requireActual("react");
  const { View: V } = jest.requireActual("react-native");
  return {
    ...actual,
    Screen: ({ children, ...props }: { children: ReactNode; ambient?: boolean }) =>
      h(
        V,
        { testID: "screen", ...props },
        h(OnAmbient.Provider, { value: Boolean(props.ambient) }, children),
      ),
  };
});
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 32, right: 0, bottom: 24, left: 0 }),
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));

let rendered: ReactTestRenderer | undefined;

async function render(): Promise<ReactTestRenderer> {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(SignIn));
  });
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

const band = (tree: ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.type === View && n.props.testID === "hero-band");

describe("the sign-in hero band", () => {
  it("is full bleed on the hero colour, under the status bar, with ambient light below it", async () => {
    const tree = await render();
    const c = palettes["gate/light"];
    const style = flat(band(tree));
    expect(style.backgroundColor).toBe(c.hero);
    // Edge to edge: it undoes the page's gutter and starts at the very top.
    expect(style.marginHorizontal).toBe(-layout.gutter);
    expect(style.marginTop).toBe(-layout.gutter);
    const content = tree.root.find((n) => n.props.testID === "hero-content");
    // Its words clear the status bar (top inset 32) by 16 (owner, 2026-12-29: a shorter band).
    expect(flat(content)).toMatchObject({ paddingHorizontal: 16, paddingTop: 32 + 16 });
    expect(flat(content).paddingBottom).toBe(16);
    // The page under the form has ambient light.
    expect(tree.root.find((n) => n.props.testID === "screen").props.ambient).toBe(true);
  });

  it("grows with its words: a minimum height, never a fixed one (font size 2x)", async () => {
    const window = { width: 412, height: 915, scale: 2.625, fontScale: 2 };
    Dimensions.set({ window, screen: window });
    const tree = await render();
    const style = flat(band(tree));
    expect(style.height).toBeUndefined();
    expect(style.maxHeight).toBeUndefined();
    // clamp(200, 0.4 x window height, 320)
    expect(style.minHeight).toBe(320);
    const content = tree.root.find((n) => n.props.testID === "hero-content");
    // Every word in the band is in its content container, which sets the band's height.
    const inBand = band(tree).findAllByType(Text);
    const inContent = new Set(content.findAllByType(Text));
    expect(inBand.length).toBeGreaterThan(0);
    for (const t of inBand) expect(inContent.has(t)).toBe(true);
    const normal = { ...window, fontScale: 1 };
    act(() => Dimensions.set({ window: normal, screen: normal }));
  });

  it("says Lumiback and the headline in the on-hero colour", async () => {
    const tree = await render();
    const c = palettes["gate/light"];
    const texts = band(tree).findAllByType(Text);
    const lumiback = texts.find((t) => words(t) === "Lumiback")!;
    const headline = texts.find((t) => words(t) === "Head out.\nGet back safe.")!;
    expect(flat(lumiback).color).toBe(c.onHero);
    expect(flat(headline)).toMatchObject({ color: c.onHero, fontSize: 39, lineHeight: 44 });
    expect(headline.props.accessibilityRole).toBe("header");
  });

  it("shows the app icon's Seam mark in the chosen theme, hidden from screen readers", async () => {
    for (const theme of ["gate", "led", "dusk"] as const) {
      await act(async () => setPrefs({ theme }));
      const tree = await render();
      const mark = band(tree).find((n) => n.type === Image && n.props.testID === "hero-mark");
      // jest's asset transform names the file it required.
      expect(JSON.stringify(mark.props.source)).toContain(`seam-${theme}`);
      expect(flat(mark)).toMatchObject({ width: 40, height: 40 });
      expect(mark.props.importantForAccessibility).toBe("no");
      act(() => tree.unmount());
      rendered = undefined;
    }
    await act(async () => setPrefs({ theme: "gate" }));
  });

  // The band's first-screen budget (owner, 2026-12-29). Measured in the react-native-web preview
  // of a 412x915 dp phone (24 dp gesture bar): at font scale 1 the band is about 401 dp and Sign
  // in ends at about 766; at font scale 2 the email field ends at about 809. The next four pin
  // the parts that set those numbers, so a change that pushes the form down has to change a test.
  it("uses a 40 dp mark, a 48 dp LED figure and 8 dp grid spacing", async () => {
    const tree = await render();
    const content = tree.root.find((n) => n.props.testID === "hero-content");
    expect(flat(content).gap).toBe(16);
    expect(HERO).toMatchObject({ mark: 40, figure: 48, pad: 16, gap: 16 });
    for (const v of [HERO.mark, HERO.figure, HERO.pad, HERO.gap]) expect(v % 8).toBe(0);
    const figure = band(tree).find((n) => n.type === LedFigure);
    expect(figure.props.size).toBe(48);
  });

  it("keeps the countdown and Left / Back by, without the board's sharing line", async () => {
    const tree = await render();
    const board = band(tree).find((n) => n.props.testID === "hero-board");
    expect(board.findAll((n) => n.props.testID === "led-ticker")).toEqual([]);
    const texts = board.findAllByType(Text).map(words);
    expect(texts).toEqual(expect.arrayContaining(["Time left", "Left", "Back by"]));
    expect(texts.join(" ")).not.toMatch(/sharing/i);
    // Its spoken example says only what the board shows.
    expect(String(board.props.accessibilityLabel)).not.toMatch(/sharing/i);
  });

  it("lets the 39 dp headline grow to 1.5x at most; the rest of the band grows in full", async () => {
    const tree = await render();
    const texts = band(tree).findAllByType(Text);
    const headline = texts.find((t) => words(t) === "Head out.\nGet back safe.")!;
    expect(headline.props.maxFontSizeMultiplier).toBe(1.5);
    for (const t of texts.filter((x) => x !== headline)) {
      expect(t.props.maxFontSizeMultiplier).toBeUndefined();
      expect(t.props.allowFontScaling).not.toBe(false);
    }
  });

  it("puts the form 16 dp under the band, and its parts 16 dp apart", async () => {
    const tree = await render();
    // The real Screen spaces its children layout.section apart (kit.tsx); the band's negative
    // bottom margin brings the form back up to 16 dp under it, whatever layout.section is.
    expect(HERO.formGap).toBe(16);
    expect(layout.section + Number(flat(band(tree)).marginBottom)).toBe(16);
    const form = tree.root.find(
      (n) =>
        n.type === View &&
        n.findAll((t) => t.type === Text && words(t) === "Sign in with your university email.")
          .length > 0 &&
        flat(n).flex === 1,
    );
    expect(flat(form).gap).toBe(16);
  });

  it("lights the hero with two still heroAmbient fields and no photo", async () => {
    const tree = await render();
    const c = palettes["gate/light"];
    const images = band(tree).findAllByType(Image);
    const fields = images.filter((n) => String(n.props.testID).startsWith("hero-ambient"));
    expect(fields).toHaveLength(2);
    for (const f of fields) {
      expect(flat(f).tintColor).toBe(c.heroAmbient.slice(0, 7));
      expect(flat(f).opacity).toBeCloseTo(0x3d / 255, 5);
    }
    // No photo: the only other pictures are the dot grid and the mark.
    expect(images.map((n) => n.props.testID).sort()).toEqual([
      "hero-ambient-a",
      "hero-ambient-b",
      "hero-dots",
      "hero-mark",
    ]);
  });

  it("drops its ambient light under solid surfaces, keeping the hero colour", async () => {
    await act(async () => setPrefs({ solidSurfaces: true }));
    try {
      const tree = await render();
      const ids = band(tree)
        .findAllByType(Image)
        .map((n) => n.props.testID);
      expect(ids).not.toContain("hero-ambient-a");
      expect(flat(band(tree)).backgroundColor).toBe(palettes["gate/light"].hero);
    } finally {
      await act(async () => setPrefs({ solidSurfaces: false }));
    }
  });

  it("runs the live board, marked as an example, one stop for screen readers", async () => {
    const tree = await render();
    const board = band(tree).find((n) => n.props.testID === "hero-board");
    expect(board.props.accessible).toBe(true);
    expect(String(board.props.accessibilityLabel)).toMatch(/^An example of the status board/);
    expect(board.findAllByType(Text).map(words)).toContain("Example");
  });

  it("keeps light status bar icons over the band, the mode's own once it scrolls away", async () => {
    const tree = await render();
    const bar = (): string => tree.root.findAllByType(StatusBar)[0]!.props.style as string;
    expect(bar()).toBe("light");
    act(() => {
      (band(tree).props.onLayout as (e: object) => void)({
        nativeEvent: { layout: { x: 0, y: 0, width: 412, height: 400 } },
      });
    });
    // The screen's handler as of the latest render (it closes over the band's state).
    const scroll = (y: number): void =>
      (tree.root.find((n) => n.props.testID === "screen").props.onScrollY as (y: number) => void)(
        y,
      );
    // The band's bottom passes under the status bar at 400 - 32.
    act(() => scroll(300));
    expect(bar()).toBe("light");
    act(() => scroll(400));
    expect(bar()).toBe("dark");
    act(() => scroll(10));
    expect(bar()).toBe("light");
  });

  it("sets no status bar while a screen is pushed over it, so that screen's icons stay readable", async () => {
    // React Native keeps the latest mounted bar's style, and sign-in stays mounted under
    // Forgot password, Register and Verify, which set none of their own.
    mockFocused = false;
    try {
      const tree = await render();
      expect(tree.root.findAllByType(StatusBar)).toHaveLength(0);
    } finally {
      mockFocused = true;
    }
  });
});

describe("what sits on the page's ambient light", () => {
  it("is plain text only: fields and danger, warn or good words are on a card", async () => {
    mockSignedOutByServer = true;
    const tree = await render();
    const c = palettes["gate/light"];
    // Show the form's error too.
    await act(async () => {
      const button = tree.root.find(
        (n) => n.props.accessibilityLabel === "Sign in" && typeof n.props.onPress === "function",
      );
      (button.props.onPress as () => void)();
    });
    expect(offL1(tree.root, c)).toEqual([]);
    // It checks something: the email and password fields and the error.
    expect(tree.root.findAllByType(TextInput).length).toBe(2);
    expect(tree.root.findAllByType(Text).some((t) => flat(t).color === c.danger)).toBe(true);
  });
});

describe("the forgot password link", () => {
  it("is a 48 dp touch target (spec section 5), not just its line of words", async () => {
    const tree = await render();
    const link = tree.root.find(
      (n) =>
        n.props.accessibilityRole === "link" &&
        n.findAll((t) => t.type === Text && words(t) === "Forgot password?").length > 0,
    );
    expect(Number(flat(link).minHeight)).toBeGreaterThanOrEqual(48);
  });
});
