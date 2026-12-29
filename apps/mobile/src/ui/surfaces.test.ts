import { createElement } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { setPrefs } from "@/lib/prefs";
import { OnAmbient, useCardSurface, usePane, useSolidSurfaces } from "@/ui/surfaces";
import { palettes } from "@/ui/theme";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));

let tree: ReactTestRenderer | undefined;
type Seen = { solid: boolean; pane: ReturnType<typeof usePane> };
/** Told, on each render, what a screen sees. */
const report = jest.fn<void, [Seen]>();
const last = (): Seen => report.mock.calls.at(-1)![0];

function Probe(): null {
  report({ solid: useSolidSurfaces(), pane: usePane() });
  return null;
}

/** Listeners Android's "High contrast text" setting changes are sent to. */
let contrastListeners: ((on: boolean) => void)[] = [];

async function render({
  highContrast = false,
  reduceTransparency = false,
}: { highContrast?: boolean; reduceTransparency?: boolean } = {}): Promise<void> {
  jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(highContrast);
  jest
    .spyOn(AccessibilityInfo, "isReduceTransparencyEnabled")
    .mockResolvedValue(reduceTransparency);
  contrastListeners = [];
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation(((
    event: string,
    listener: (on: boolean) => void,
  ) => {
    if (event === "highTextContrastChanged") contrastListeners.push(listener);
    return { remove: () => undefined };
  }) as typeof AccessibilityInfo.addEventListener);
  await act(async () => {
    tree = create(createElement(Probe));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(async () => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  await act(async () => setPrefs({ solidSurfaces: false }));
});

describe("solid surfaces", () => {
  it("are off by default: panes are the glass pane over ambient light", async () => {
    await render();
    const c = palettes["gate/light"];
    expect(last().solid).toBe(false);
    expect(last().pane.backgroundColor).toBe(c.glassPane);
    // The pane's edge: the line, and a light highlight along its top.
    expect(last().pane).toMatchObject({ borderWidth: 1, borderColor: c.line });
    expect(last().pane.boxShadow).toContain(`inset 0 1px 0 ${c.glassEdge}`);
  });

  it("come on with Android's High contrast text, and follow it as it changes", async () => {
    await render({ highContrast: true });
    expect(last().solid).toBe(true);
    expect(last().pane.backgroundColor).toBe(palettes["gate/light"].surface);
    act(() => contrastListeners.forEach((l) => l(false)));
    expect(last().solid).toBe(false);
  });

  it("come on with the Solid surfaces switch (Profile > Appearance)", async () => {
    await render();
    await act(async () => setPrefs({ solidSurfaces: true }));
    expect(last().solid).toBe(true);
    expect(last().pane.backgroundColor).toBe(palettes["gate/light"].surface);
  });

  it("come on with iOS's Reduce transparency", async () => {
    await render({ reduceTransparency: true });
    expect(last().solid).toBe(true);
  });
});

describe("a card's surface", () => {
  const seen = jest.fn<void, [ReturnType<typeof useCardSurface>]>();
  function Card({ flat }: { flat?: boolean }): null {
    seen(useCardSurface({ flat }));
    return null;
  }
  const show = async (lit: boolean, flat?: boolean): Promise<ReturnType<typeof useCardSurface>> => {
    jest.spyOn(AccessibilityInfo, "isHighTextContrastEnabled").mockResolvedValue(false);
    jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
    await act(async () => {
      tree = create(
        createElement(OnAmbient.Provider, { value: lit }, createElement(Card, { flat })),
      );
    });
    return seen.mock.calls.at(-1)![0];
  };

  it("is the opaque surface off ambient light, with or without its shadow", async () => {
    const c = palettes["gate/light"];
    expect(await show(false)).toEqual({
      backgroundColor: c.surface,
      borderColor: c.line,
      borderWidth: 1,
      boxShadow: c.shadow,
    });
    act(() => tree?.unmount());
    expect((await show(false, true)).boxShadow).toBeUndefined();
  });

  it("is the L1 pane on ambient light", async () => {
    const c = palettes["gate/light"];
    const lit = await show(true, true);
    expect(lit.backgroundColor).toBe(c.glassPane);
    expect(lit.boxShadow).toBe(`inset 0 1px 0 ${c.glassEdge}`);
  });
});
