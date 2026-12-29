import { createElement } from "react";
import * as RN from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type * as LauncherIconModule from "../../modules/launcher-icon";
import { VARIANTS } from "../../plugins/with-app-icon";

import { ICON_VARIANTS, iconVariant, useAppIconFollowsTheme } from "@/lib/app-icon";
import { setPrefs, THEME_NAMES } from "@/lib/prefs";

// As in a binary without the module (web, jest, build 6 running a newer JS update), unless a test
// hands it a native module. (jest.mock is hoisted above the imports.)
const mockNative = jest.fn((): unknown => null);
jest.mock("expo", () => ({ requireOptionalNativeModule: () => mockNative() }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));
// The hook's view of the module: active, with a recorded setIcon. The real module (with expo
// mocked as above) is still reachable through jest.requireActual.
const mockSetIcon = jest.fn(async (_variant: string) => true);
const mockGetIcon = jest.fn(async (): Promise<string | null> => null);
jest.mock("../../modules/launcher-icon", () => ({
  ...jest.requireActual("../../modules/launcher-icon"),
  LauncherIcon: { setIcon: (v: string) => mockSetIcon(v), getIcon: () => mockGetIcon() },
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
  const fake = { setIcon: jest.fn(async () => true), getIcon: jest.fn(async () => "led-dark") };

  it.each([
    ["web", fake],
    ["ios", fake],
    ["android", null],
  ] as const)("is the plain stand-in on %s (native: %p)", async (os, native) => {
    const icon = real.pickLauncherIcon(os, native);
    expect(icon).toBe(real.plainLauncherIcon);
    await expect(icon.setIcon("led-dark")).resolves.toBe(false);
    await expect(icon.getIcon()).resolves.toBeNull();
  });

  it("passes calls through to the native module on Android", async () => {
    const icon = real.pickLauncherIcon("android", fake);
    await expect(icon.setIcon("led-dark")).resolves.toBe(true);
    expect(fake.setIcon).toHaveBeenCalledWith("led-dark");
    await expect(icon.getIcon()).resolves.toBe("led-dark");
  });

  it("turns a native error into false or null", async () => {
    const broken = {
      setIcon: jest.fn(async (): Promise<boolean> => {
        throw new Error("no");
      }),
      getIcon: jest.fn(async (): Promise<string | null> => {
        throw new Error("no");
      }),
    };
    const icon = real.pickLauncherIcon("android", broken);
    await expect(icon.setIcon("gate-dark")).resolves.toBe(false);
    await expect(icon.getIcon()).resolves.toBeNull();
  });
});

describe("the module's exported LauncherIcon", () => {
  /** The real module, loaded fresh as on a phone running `os`, with `native` as the binary's. */
  function load(os: "android" | "ios", native: unknown): typeof LauncherIconModule {
    mockNative.mockReturnValue(native);
    let mod: typeof LauncherIconModule | undefined;
    jest.isolateModules(() => {
      // jest's preset is iOS; set the fresh copy's Platform before the module reads it.
      jest.requireActual<typeof RN>("react-native").Platform.OS = os;
      mod = jest.requireActual<typeof LauncherIconModule>("../../modules/launcher-icon");
    });
    return mod!;
  }

  afterEach(() => mockNative.mockReset().mockReturnValue(null));

  it("is inactive on Android in a binary without the module (build 6 on a newer update)", () => {
    const mod = load("android", null);
    expect(mockNative).toHaveBeenCalledTimes(1);
    expect(mod.LauncherIcon).toBe(mod.plainLauncherIcon);
    expect(mod.launcherIconActive).toBe(false);
  });

  it("is active on Android in a binary with the module", async () => {
    const native = { setIcon: jest.fn(async () => true), getIcon: jest.fn(async () => null) };
    const mod = load("android", native);
    expect(mod.launcherIconActive).toBe(true);
    await expect(mod.LauncherIcon.setIcon("dusk-dark")).resolves.toBe(true);
    expect(native.setIcon).toHaveBeenCalledWith("dusk-dark");
  });

  it("never looks for the module off Android", () => {
    const mod = load("ios", { setIcon: jest.fn(), getIcon: jest.fn() });
    expect(mockNative).not.toHaveBeenCalled();
    expect(mod.launcherIconActive).toBe(false);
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
    mockGetIcon.mockReset().mockResolvedValue(null);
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

  it("follows light and dark as they change while the app is open", async () => {
    // "Match phone" at sunset, or the student picking Light or Dark: useColorScheme moves.
    const scheme = jest.spyOn(RN, "useColorScheme").mockReturnValue("light");
    await act(async () => setPrefs({ onboarded: true }));
    await render({ prefsLoaded: true, signedIn: true });
    expect(mockSetIcon.mock.calls).toEqual([["led-light"]]);

    scheme.mockReturnValue("dark");
    await render({ prefsLoaded: true, signedIn: true });
    scheme.mockReturnValue("light");
    await render({ prefsLoaded: true, signedIn: true });
    expect(mockSetIcon.mock.calls).toEqual([["led-light"], ["led-dark"], ["led-light"]]);
  });

  it("asks again when a session that dropped comes back", async () => {
    await act(async () => setPrefs({ onboarded: true }));
    await render({ prefsLoaded: true, signedIn: true });
    await render({ prefsLoaded: true, signedIn: false });
    expect(mockSetIcon).toHaveBeenCalledTimes(1);

    // The same variant again: the native side sees it is already pending or current.
    await render({ prefsLoaded: true, signedIn: true });
    expect(mockSetIcon.mock.calls).toEqual([["led-dark"], ["led-dark"]]);
  });

  it("drops a switch still waiting natively when the session ends, by asking for the current icon", async () => {
    // Picked Dusk, then signed out without leaving the app: the queued switch must not fire
    // while they are away reading a sign-in code (it would remove the task mid sign-in).
    mockGetIcon.mockResolvedValue("gate-light");
    await act(async () => setPrefs({ onboarded: true }));
    await render({ prefsLoaded: true, signedIn: true });
    await render({ prefsLoaded: true, signedIn: false });
    expect(mockSetIcon.mock.calls).toEqual([["led-dark"], ["gate-light"]]);
  });

  it("never lets a late answer from that check undo a wish made after signing back in", async () => {
    let answer: (v: string | null) => void = () => undefined;
    mockGetIcon.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await act(async () => setPrefs({ onboarded: true }));
    await render({ prefsLoaded: true, signedIn: false });
    await render({ prefsLoaded: true, signedIn: true });
    await act(async () => answer("gate-light"));
    expect(mockSetIcon.mock.calls).toEqual([["led-dark"]]);
  });
});
