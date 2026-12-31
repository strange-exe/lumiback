import { createElement, Fragment } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { useMotionSetting, useReducedMotion } from "@/ui/motion";

// Every Press, FadeIn and Sheet asked Android for the reduce-motion setting on its own (one native
// call and one listener each) and read it as "motion on" until its own answer came. One shared
// store now asks once, tells every screen, and stops when the last one goes.

let tree: ReactTestRenderer | undefined;
/** Told, on each render, what each probe sees. */
const seen = jest.fn<void, [string, boolean]>();
const lastSeen = (name: string): boolean | undefined =>
  seen.mock.calls.filter(([who]) => who === name).at(-1)?.[1];

function Probe({ name }: { name: string }): null {
  seen(name, useReducedMotion());
  return null;
}

/** Listeners Android's "Remove animations" changes are sent to. */
let motionListeners: ((on: boolean) => void)[] = [];
const remove = jest.fn<void, []>();
let ask: jest.SpyInstance;
let listen: jest.SpyInstance;

beforeEach(() => {
  seen.mockClear();
  remove.mockClear();
  motionListeners = [];
  ask = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  listen = jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation(((
    event: string,
    listener: (on: boolean) => void,
  ) => {
    if (event === "reduceMotionChanged") motionListeners.push(listener);
    return { remove: () => remove() };
  }) as typeof AccessibilityInfo.addEventListener);
  // React Native's jest setup makes these jest.fn()s already, so spyOn hands back the same mock
  // each test: start every test from zero calls.
  ask.mockClear();
  listen.mockClear();
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

async function renderTwo(): Promise<void> {
  await act(async () => {
    tree = create(
      createElement(
        Fragment,
        null,
        createElement(Probe, { name: "a" }),
        createElement(Probe, { name: "b" }),
      ),
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("the shared reduced-motion setting", () => {
  it("asks Android once and listens once for any number of components", async () => {
    await renderTwo();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledWith("reduceMotionChanged", expect.any(Function));
    expect(lastSeen("a")).toBe(false);
    expect(lastSeen("b")).toBe(false);
  });

  it("re-renders every component when the setting changes", async () => {
    await renderTwo();
    expect(motionListeners).toHaveLength(1);
    await act(async () => motionListeners[0]!(true));
    expect(lastSeen("a")).toBe(true);
    expect(lastSeen("b")).toBe(true);
  });

  it("stops listening when the last component goes, and a new mount asks again", async () => {
    await renderTwo();
    await act(async () => motionListeners[0]!(true));
    act(() => tree!.unmount());
    tree = undefined;
    expect(remove).toHaveBeenCalledTimes(1);

    // Reset on stop: the next screen does not see the old answer before Android's new one.
    ask.mockReturnValue(new Promise<boolean>(() => undefined));
    const raw = jest.fn<void, [boolean | null]>();
    function Raw(): null {
      raw(useMotionSetting());
      return null;
    }
    await act(async () => {
      tree = create(createElement(Raw));
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledTimes(2);
    expect(raw.mock.calls.at(-1)?.[0]).toBeNull();
  });
});
