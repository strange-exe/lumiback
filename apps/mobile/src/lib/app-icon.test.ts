import { createElement } from "react";
import * as RN from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type * as LauncherIconModule from "../../modules/launcher-icon";
import { VARIANTS } from "../../plugins/with-app-icon";

import { ICON_VARIANTS, iconVariant, useAppIconFollowsTheme } from "@/lib/app-icon";
import { setPrefs, THEME_NAMES } from "@/lib/prefs";

// As in a binary without the module (web, jest, build 6 running a newer JS update).
// (jest.mock is hoisted above the imports.)
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
// The hook's view of the module: active, with a recorded setIcon. The real module (with expo
// mocked as above) is still reachable through jest.requireActual.
const mockSetIcon = jest.fn(async (_variant: string) => true);
jest.mock("../../modules/launcher-icon", () => ({
  ...jest.requireActual("../../modules/launcher-icon"),
  LauncherIcon: { setIcon: (v: string) => mockSetIcon(v), getIcon: () => null },
  launcherIconActive: true,
}));

const real = jest.requireActual<typeof LauncherIconModule>("../../modules/launcher-icon");

describe("iconVariant", () => {
  it.each(THEME_NAMES)("%s: dark is dark; light, null and undefined are light", (theme) => {
    expect(iconVariant(theme, "dark")).toBe(`${theme}-dark`);
    expect(iconVariant(theme, "light")).toBe(`${theme}-light`);
    expect(iconVariant(theme, null)).toBe(`${theme}-light`);
    expect(iconVariant(theme, undefined)).toBe(`${theme}-light`);
  });

  it("lists the same six variants, in the same order, as the plugin", () => {
    expect(ICON_VARIANTS).toEqual(VARIANTS.map((v) => v.id));
  });
});

describe("pickLauncherIcon", () => {
  const fake = { setIcon: jest.fn(async () => true), getIcon: jest.fn(() => "led-dark") };

  it.each([
    ["web", fake],
    ["ios", fake],
    ["android", null],
  ] as const)("is the plain stand-in on %s (native: %p)", async (os, native) => {
    const icon = real.pickLauncherIcon(os, native);
    expect(icon).toBe(real.plainLauncherIcon);
    await expect(icon.setIcon("led-dark")).resolves.toBe(false);
    expect(icon.getIcon()).toBeNull();
  });

  it("passes calls through to the native module on Android", async () => {
    const icon = real.pickLauncherIcon("android", fake);
    await expect(icon.setIcon("led-dark")).resolves.toBe(true);
    expect(fake.setIcon).toHaveBeenCalledWith("led-dark");
    expect(icon.getIcon()).toBe("led-dark");
  });

  it("turns a native error into false or null", async () => {
    const broken = {
      setIcon: jest.fn(async (): Promise<boolean> => {
        throw new Error("no");
      }),
      getIcon: jest.fn((): string | null => {
        throw new Error("no");
      }),
    };
    const icon = real.pickLauncherIcon("android", broken);
    await expect(icon.setIcon("gate-dark")).resolves.toBe(false);
    expect(icon.getIcon()).toBeNull();
  });

  it("is inactive in a binary without the module", () => {
    expect(real.LauncherIcon).toBe(real.plainLauncherIcon);
    expect(real.launcherIconActive).toBe(false);
  });
});

describe("useAppIconFollowsTheme", () => {
  let tree: ReactTestRenderer | undefined;
  type Props = { prefsLoaded: boolean; signedIn: boolean };
  function Probe({ prefsLoaded, signedIn }: Props): null {
    useAppIconFollowsTheme(prefsLoaded, signedIn);
    return null;
  }
  const render = async (props: Props) => {
    await act(async () => {
      if (tree) tree.update(createElement(Probe, props));
      else tree = create(createElement(Probe, props));
    });
  };

  beforeEach(async () => {
    mockSetIcon.mockClear();
    jest.spyOn(RN, "useColorScheme").mockReturnValue("dark");
    await act(async () => setPrefs({ theme: "led", onboarded: false }));
  });

  afterEach(async () => {
    if (tree) act(() => tree!.unmount());
    tree = undefined;
    jest.restoreAllMocks();
    await act(async () => setPrefs({ theme: "gate", onboarded: false }));
  });

  it("asks only once prefs are loaded, signed in and onboarded", async () => {
    await render({ prefsLoaded: false, signedIn: true });
    await render({ prefsLoaded: true, signedIn: false });
    await render({ prefsLoaded: true, signedIn: true });
    expect(mockSetIcon).not.toHaveBeenCalled();

    await act(async () => setPrefs({ onboarded: true }));
    expect(mockSetIcon).toHaveBeenCalledTimes(1);
    expect(mockSetIcon).toHaveBeenCalledWith("led-dark");
  });

  it("asks again only when the variant changes", async () => {
    await act(async () => setPrefs({ onboarded: true }));
    await render({ prefsLoaded: true, signedIn: true });
    await render({ prefsLoaded: true, signedIn: true });
    expect(mockSetIcon).toHaveBeenCalledTimes(1);

    await act(async () => setPrefs({ theme: "dusk" }));
    expect(mockSetIcon).toHaveBeenCalledTimes(2);
    expect(mockSetIcon).toHaveBeenLastCalledWith("dusk-dark");
  });
});
