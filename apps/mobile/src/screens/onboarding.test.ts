import { readFileSync } from "fs";
import { join } from "path";
import { createElement } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  type ViewStyle,
} from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { router } from "expo-router";

import Onboarding from "@/app/onboarding";
import { reportCaughtError } from "@/lib/error-handler";
import { setPrefs as mockedSetPrefs } from "@/lib/prefs";
import { offL1 } from "@/screens/layers.testing";
import { DotBackground } from "@/ui/backdrop";
import { Button } from "@/ui/kit";
import { palettes } from "@/ui/theme";

// 2026-12-01, build 6 on the emulator at display density 560 (default 480): the welcome tour cut
// its first step off mid-sentence ("No register, no queue. On days that") and the top of the
// illustration card lost its rounded border. Each step was a fixed 300 dp card plus text,
// centred in a pager that could not scroll up or down, so on a shorter window (or with a larger
// font) the content spilled past both ends and was clipped. Each step now scrolls on its own,
// the card shrinks with the window and the font setting, and the buttons stay outside the scroll.

jest.mock("expo-router", () => ({ router: { replace: jest.fn() } }));
jest.mock("@/lib/prefs", () => ({
  ...jest.requireActual("@/lib/prefs"),
  setPrefs: jest.fn(() => Promise.resolve()),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock("@/lib/error-handler", () => ({ reportCaughtError: jest.fn() }));
jest.mock("@/notify/notify", () => ({ allowNotifications: jest.fn(() => Promise.resolve(true)) }));
jest.mock("@/ui/haptics", () => ({ haptic: { tap: jest.fn(), success: jest.fn() } }));
// The art is a native image; a named stand-in keeps its props for the assertions.
jest.mock("@/ui/illustration", () => ({
  Illustration: function Illustration() {
    return null;
  },
}));

/** The emulator's 1080 x 2400 screen at each setting the device run used. */
const DEFAULT = { width: 360, height: 800, fontScale: 1 }; // density 480
const DENSE = { width: 308.6, height: 685.7, fontScale: 1 }; // density 560
const LARGE_FONT = { width: 360, height: 800, fontScale: 2 }; // density 480, font size 2.0

const TITLES = ["Tap out at the gate", "Share your way back", "Nudges that matter"];

let rendered: ReactTestRenderer | undefined;

async function render(window: typeof DEFAULT): Promise<ReactTestRenderer> {
  const size = { ...window, scale: 3 };
  Dimensions.set({ window: size, screen: size });
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    // Kept before any await, so afterEach unmounts a render that timed out part way.
    tree = rendered = create(createElement(Onboarding));
  });
  return tree!;
}

beforeEach(() => {
  // Buttons ask this for their motion; never answering keeps the answer out of these tests.
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(() => {
  if (rendered) act(() => rendered!.unmount());
  rendered = undefined;
  Dimensions.set({ window: { ...DEFAULT, scale: 3 }, screen: { ...DEFAULT, scale: 3 } });
});

const flat = (node: ReactTestInstance, prop = "style"): ViewStyle =>
  (StyleSheet.flatten(node.props[prop] as ViewStyle) ?? {}) as ViewStyle;

/** The scroll views a node sits in, innermost first. */
function scrollers(node: ReactTestInstance): ReactTestInstance[] {
  const found: ReactTestInstance[] = [];
  for (let n = node.parent; n; n = n.parent) if (n.type === ScrollView) found.push(n);
  return found;
}

/** The text node that says exactly this. */
function textNode(tree: ReactTestRenderer, words: string): ReactTestInstance {
  const nodes = tree.root.findAllByType(Text).filter((n) => n.props.children === words);
  expect(nodes.length).toBeGreaterThan(0);
  return nodes[0]!;
}

/** Each step's illustration card: the bordered box around its art. */
function cards(tree: ReactTestRenderer): { card: ViewStyle; art: number }[] {
  return tree.root
    .findAll((n) => typeof n.type === "function" && n.type.name === "Illustration")
    .map((art) => {
      let n = art.parent;
      while (n && flat(n).borderWidth === undefined) n = n.parent;
      expect(n).toBeTruthy();
      return { card: flat(n!), art: art.props.size as number };
    });
}

describe("the welcome tour's layout", () => {
  it("puts every step's art and text in a vertical scroll view inside the pager", async () => {
    const tree = await render(DENSE);
    for (const title of TITLES) {
      const [inner, outer] = scrollers(textNode(tree, title));
      expect(inner).toBeTruthy();
      expect(inner!.props.horizontal).toBeFalsy();
      // Short content still centres in the page: the content grows to at least the page.
      expect(flat(inner!, "contentContainerStyle")).toMatchObject({
        flexGrow: 1,
        justifyContent: "center",
      });
      expect(outer?.props.horizontal).toBe(true);
    }
    // The full step text is there, not cut down to fit.
    expect(
      textNode(
        tree,
        "Scan the code at the gate when you leave and again when you're back. No register, no queue. On days that need approval, ask the hostel office from Today first.",
      ),
    ).toBeTruthy();
  });

  it("keeps Skip, Next and the last step's buttons outside every scroll view", async () => {
    const tree = await render(LARGE_FONT);
    const button = (label: string): ReactTestInstance =>
      tree.root.findAllByType(Button).find((b) => b.props.label === label)!;
    expect(scrollers(button("Skip"))).toHaveLength(0);
    expect(scrollers(button("Next"))).toHaveLength(0);
    for (let i = 0; i < TITLES.length - 1; i++) {
      await act(async () => (button("Next").props.onPress as () => void)());
    }
    expect(scrollers(button("Turn on notifications"))).toHaveLength(0);
    expect(scrollers(button("Not now"))).toHaveLength(0);
  });

  it("keeps the 300 dp card and its 250 dp art at the default display and font size", async () => {
    const tree = await render(DEFAULT);
    const all = cards(tree);
    expect(all).toHaveLength(TITLES.length);
    for (const { card, art } of all) {
      expect(card.height).toBe(300);
      expect(art).toBe(250);
    }
  });

  it("shrinks the card on a shorter window and with a larger font, never below a floor", async () => {
    for (const window of [DENSE, LARGE_FONT]) {
      const tree = await render(window);
      for (const { card, art } of cards(tree)) {
        expect(card.height).toBeLessThan(300);
        expect(card.height).toBeGreaterThanOrEqual(160);
        expect(art).toBeLessThan(card.height as number);
      }
      act(() => tree.unmount());
      rendered = undefined;
    }
  });

  it("is laid out from the window, not a fixed card height", () => {
    const source = readFileSync(join(__dirname, "..", "app", "onboarding.tsx"), "utf8");
    expect(source).not.toMatch(/height:\s*300\b/);
    expect(source).not.toMatch(/size=\{250\}/);
  });
});

describe("finishing the welcome tour", () => {
  it("finishing goes to Today even when saving fails", async () => {
    const fail = new Error("keystore busy");
    jest.mocked(mockedSetPrefs).mockRejectedValueOnce(fail);
    jest.mocked(router.replace).mockClear();
    const tree = await render(DEFAULT);
    const button = (label: string): ReactTestInstance =>
      tree.root.findAllByType(Button).find((b) => b.props.label === label)!;
    for (let i = 0; i < TITLES.length - 1; i++) {
      await act(async () => (button("Next").props.onPress as () => void)());
    }
    await act(async () => {
      (button("Turn on notifications").props.onPress as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockedSetPrefs).toHaveBeenCalledWith({ onboarded: true });
    expect(reportCaughtError).toHaveBeenCalledWith(fail);
    expect(router.replace).toHaveBeenCalledWith("/today");
    // The button is not left spinning for good.
    expect(button("Turn on notifications").props.busy).toBe(false);
  });
});

// Redesign Phase 2, group 5 (spec section 3, "onboarding: ambient, art card L1").
describe("the welcome tour's layers", () => {
  const c = palettes["gate/light"];
  const { setPrefs } = jest.requireActual<typeof import("@/lib/prefs")>("@/lib/prefs");

  it("has ambient light behind it and each step's art on an L1 pane", async () => {
    const tree = await render(DEFAULT);
    expect(tree.root.findAllByType(DotBackground).map((b) => b.props.ambient)).toEqual([true]);
    const all = cards(tree);
    expect(all).toHaveLength(TITLES.length);
    for (const { card } of all) {
      expect(card.backgroundColor).toBe(c.glassPane);
      expect(card.borderColor).toBe(c.line);
    }
  });

  it("keeps the art on the plain surface under solid surfaces", async () => {
    await act(async () => setPrefs({ solidSurfaces: true }));
    try {
      const tree = await render(DEFAULT);
      for (const { card } of cards(tree)) expect(card.backgroundColor).toBe(c.surface);
    } finally {
      await act(async () => setPrefs({ solidSurfaces: false }));
    }
  });

  it("leaves the light to plain words and filled buttons: nothing that needs a pane", async () => {
    const tree = await render(DEFAULT);
    expect(offL1(tree.root, c)).toEqual([]);
    // Skip is a link-coloured word; Next is filled with the accent.
    const look = (label: string): ViewStyle =>
      flat(
        tree.root.findAll(
          (n) => n.props.accessibilityLabel === label && n.props.style !== undefined,
        )[0]!,
      );
    expect(look("Skip").backgroundColor).toBe("transparent");
    expect(look("Next").backgroundColor).toBe(c.accent);
  });
});
