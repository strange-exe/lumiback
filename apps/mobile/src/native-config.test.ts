import { readFileSync } from "fs";
import { join } from "path";

import withConfigChanges, { mergeConfigChanges } from "../plugins/with-config-changes";

import { DEFAULT_THEME, notificationColour, themes } from "@/ui/theme";

// app.json and the config plugins only reach phones with a new native build (they change the
// runtime fingerprint), so mistakes here are expensive: these checks run before every build.
const root = join(__dirname, "..");
type Plugin = string | [string, Record<string, unknown>];
const expo = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo as {
  backgroundColor: string;
  android: { adaptiveIcon: { backgroundColor: string } };
  plugins: Plugin[];
};
const plugin = (name: string): Plugin | undefined =>
  expo.plugins.find((p) => (Array.isArray(p) ? p[0] : p) === name);
const options = (name: string): Record<string, unknown> => {
  const p = plugin(name);
  if (!Array.isArray(p)) throw new Error(`${name} has no options in app.json`);
  return p[1];
};

describe("MainActivity configChanges", () => {
  it("adds density and fontScale to the template's list, keeping its entries", () => {
    expect(
      mergeConfigChanges(
        "keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize",
      ),
    ).toBe(
      "keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize|density|fontScale",
    );
  });

  it("doesn't repeat an entry that is already there", () => {
    expect(mergeConfigChanges("fontScale|uiMode")).toBe("fontScale|uiMode|density");
    expect(mergeConfigChanges("density|fontScale")).toBe("density|fontScale");
  });

  it("works when the attribute is missing", () => {
    expect(mergeConfigChanges(undefined)).toBe("density|fontScale");
  });

  it("is a plugin app.json runs", () => {
    expect(typeof withConfigChanges).toBe("function");
    expect(plugin("./plugins/with-config-changes")).toBeDefined();
  });
});

describe("build 6 colours", () => {
  const gate = themes.gate;

  it("tints server pushes with the default theme's notification colour", () => {
    // Local notifications follow the chosen theme (notify.ts); a server push can't (the Expo
    // push message has no colour field), so it takes the default theme's.
    expect(DEFAULT_THEME).toBe("gate");
    expect(options("expo-notifications").color).toBe(notificationColour(DEFAULT_THEME));
  });

  it("puts the icon and splash on Gate glass's page colours", () => {
    expect(expo.android.adaptiveIcon.backgroundColor).toBe(gate.light.page);
    expect(expo.backgroundColor).toBe(gate.light.page);
    const splash = options("expo-splash-screen") as {
      backgroundColor: string;
      dark: { backgroundColor: string };
    };
    expect(splash.backgroundColor).toBe(gate.light.page);
    expect(splash.dark.backgroundColor).toBe(gate.dark.page);
  });
});
