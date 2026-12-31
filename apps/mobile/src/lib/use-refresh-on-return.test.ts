import { createElement } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { notificationOpened, useRefreshOnReturn } from "@/lib/use-refresh-on-return";

jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    // Focused from mount to unmount, as a screen on top is.
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});

let handler: ((state: AppStateStatus) => void) | undefined;
let remove: jest.Mock;
let now = 1_000_000;
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  handler = undefined;
  remove = jest.fn();
  now = 1_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    handler = listener as (state: AppStateStatus) => void;
    return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

function Probe({ refresh }: { refresh: () => void }): null {
  useRefreshOnReturn(refresh);
  return null;
}

function render(refresh: () => void): void {
  act(() => {
    tree = create(createElement(Probe, { refresh }));
  });
}

describe("useRefreshOnReturn", () => {
  it("refreshes once when the app comes back to the front", () => {
    const refresh = jest.fn();
    render(refresh);
    expect(refresh).not.toHaveBeenCalled(); // the first load stays with useData
    act(() => handler!("active"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when the app goes to the background", () => {
    const refresh = jest.fn();
    render(refresh);
    act(() => handler!("background"));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes when a notification is tapped", () => {
    const refresh = jest.fn();
    render(refresh);
    act(() => notificationOpened());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("skips a second call within a second (a tap that also brought the app back)", () => {
    const refresh = jest.fn();
    render(refresh);
    act(() => handler!("active"));
    now += 300;
    act(() => notificationOpened());
    expect(refresh).toHaveBeenCalledTimes(1);
    now += 1_500;
    act(() => notificationOpened());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("uses the latest refresh it was given", () => {
    const first = jest.fn();
    const second = jest.fn();
    render(first);
    act(() => tree!.update(createElement(Probe, { refresh: second })));
    act(() => handler!("active"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops listening after unmount", () => {
    const refresh = jest.fn();
    render(refresh);
    act(() => tree!.unmount());
    tree = undefined;
    expect(remove).toHaveBeenCalledTimes(1);
    notificationOpened();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("never lets one screen's failing refresh stop the others", () => {
    const broken = jest.fn(() => {
      throw new Error("boom");
    });
    render(broken);
    const other = jest.fn();
    let second: ReactTestRenderer | undefined;
    act(() => {
      second = create(createElement(Probe, { refresh: other }));
    });
    expect(() => notificationOpened()).not.toThrow();
    expect(other).toHaveBeenCalledTimes(1);
    act(() => second!.unmount());
  });
});
