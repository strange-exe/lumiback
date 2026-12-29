import { existsSync, readFileSync } from "fs";
import { join } from "path";

import fingerprintConfig from "../fingerprint.config";
import withAppIcon, {
  adaptiveIconXml,
  moveLauncherToAliases,
  VARIANTS,
} from "../plugins/with-app-icon";
import withConfigChanges, { mergeConfigChanges } from "../plugins/with-config-changes";

import { DEFAULT_THEME, notificationColour, themes } from "@/ui/theme";

// app.json and the config plugins only reach phones with a new native build (they change the
// runtime fingerprint), so mistakes here are expensive: these checks run before every build.
const root = join(__dirname, "..");
type Plugin = string | [string, Record<string, unknown>];
const expo = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo as {
  backgroundColor: string;
  icon: string;
  android: { package: string; adaptiveIcon: Record<string, string> };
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

describe("launcher icons", () => {
  type Node = { $: Record<string, string> };
  type Filter = { action?: Node[]; category?: Node[]; data?: Node[] };
  type Component = Node & { "intent-filter"?: Filter[] };
  type Manifest = {
    manifest: {
      $: Record<string, string>;
      application: ({ $: Record<string, string>; activity: Component[] } & Record<
        string,
        unknown
      >)[];
    };
  };
  const launcherFilter = (): Filter => ({
    action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
    category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
  });
  const viewFilter = (): Filter => ({
    action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
    category: [
      { $: { "android:name": "android.intent.category.DEFAULT" } },
      { $: { "android:name": "android.intent.category.BROWSABLE" } },
    ],
    data: [{ $: { "android:scheme": "lumiback" } }],
  });
  /** The shape xml2js gives Expo's template manifest, cut down to what matters here. */
  const fixture = (filters: Filter[] = [launcherFilter(), viewFilter()]): Manifest => ({
    manifest: {
      $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
      application: [
        {
          $: { "android:name": ".MainApplication", "android:icon": "@mipmap/ic_launcher" },
          activity: [
            {
              $: { "android:name": ".MainActivity", "android:launchMode": "singleTask" },
              "intent-filter": filters,
            },
          ],
        },
      ],
    },
  });
  const app = (m: Manifest) => m.manifest.application[0]!;
  const aliases = (m: Manifest) => (app(m)["activity-alias"] ?? []) as Component[];
  const ours = (m: Manifest) =>
    aliases(m).filter((a) => VARIANTS.some((v) => v.alias === a.$["android:name"]));

  /** Width, height and colour type from a PNG's IHDR chunk (no image library). */
  function pngHeader(file: string): { width: number; height: number; colourType: number } {
    const bytes = readFileSync(file);
    expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect(bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
      colourType: bytes[25]!,
    };
  }
  const RGBA = 6;

  it("is a plugin app.json runs, on the new icon layers", () => {
    expect(typeof withAppIcon).toBe("function");
    expect(plugin("./plugins/with-app-icon")).toBeDefined();
    expect(expo.icon).toBe("./assets/icon.png");
    expect(expo.android.adaptiveIcon).toEqual({
      backgroundColor: themes.gate.light.page,
      foregroundImage: "./assets/app-icon/expo/foreground.png",
      backgroundImage: "./assets/app-icon/expo/background.png",
      monochromeImage: "./assets/app-icon/expo/monochrome.png",
    });
    expect(existsSync(join(root, "assets/android-icon-foreground.png"))).toBe(false);
    expect(existsSync(join(root, "assets/android-icon-monochrome.png"))).toBe(false);
  });

  it("moves MAIN/LAUNCHER from MainActivity to six aliases, only Gate light enabled", () => {
    const m = moveLauncherToAliases(fixture()) as Manifest;
    const main = app(m).activity[0]!;
    expect(main["intent-filter"]).toEqual([viewFilter()]);
    expect(main.$["android:launchMode"]).toBe("singleTask");
    expect(ours(m).map((a) => a.$["android:name"])).toEqual([
      ".AppIconGateLight",
      ".AppIconGateDark",
      ".AppIconLedLight",
      ".AppIconLedDark",
      ".AppIconDuskLight",
      ".AppIconDuskDark",
    ]);
    for (const [i, alias] of ours(m).entries()) {
      const v = VARIANTS[i]!;
      expect(alias.$).toEqual({
        "android:name": v.alias,
        "android:targetActivity": ".MainActivity",
        "android:enabled": v.id === "gate-light" ? "true" : "false",
        "android:exported": "true",
        "android:label": "@string/app_name",
        "android:icon": `@mipmap/${v.res}`,
        "android:roundIcon": `@mipmap/${v.res}_round`,
      });
      expect(alias["intent-filter"]).toEqual([launcherFilter()]);
    }
    // Serialised in key order: an alias must come after its target activity.
    const keys = Object.keys(app(m));
    expect(keys.indexOf("activity")).toBeLessThan(keys.indexOf("activity-alias"));
  });

  it("gives the same manifest when run twice, and keeps other aliases", () => {
    const start = fixture();
    app(start)["activity-alias"] = [{ $: { "android:name": ".Other" } }];
    const once = JSON.stringify(moveLauncherToAliases(start));
    const twice = JSON.stringify(moveLauncherToAliases(JSON.parse(once)));
    expect(twice).toBe(once);
    const m = JSON.parse(twice) as Manifest;
    expect(aliases(m)[0]!.$["android:name"]).toBe(".Other");
    expect(ours(m)).toHaveLength(6);
  });

  it("fails the build rather than leave the app without a launcher entry", () => {
    expect(() => moveLauncherToAliases(fixture([viewFilter()]))).toThrow(/with-app-icon/);
    expect(() => moveLauncherToAliases(fixture(), VARIANTS, "gate-sepia")).toThrow(/with-app-icon/);
  });

  it("builds each adaptive icon from its own layers and the shared monochrome", () => {
    const xml = adaptiveIconXml("led-dark");
    expect(xml).toContain('android:drawable="@mipmap/app_icon_led_dark_background"');
    expect(xml).toContain('android:drawable="@mipmap/app_icon_led_dark_foreground"');
    expect(xml).toContain('android:drawable="@drawable/app_icon_monochrome"');
    expect(xml).not.toContain("ic_launcher");
  });

  it("has the notification, splash and app icons at the sizes Expo expects", () => {
    // https://docs.expo.dev/versions/latest/sdk/notifications/: 96x96, white on transparent.
    expect(pngHeader(join(root, "assets/notification-icon.png"))).toEqual({
      width: 96,
      height: 96,
      colourType: RGBA,
    });
    for (const f of ["icon.png", "splash-icon.png", "splash-icon-dark.png"]) {
      const png = pngHeader(join(root, "assets", f));
      expect([f, png.width, png.height]).toEqual([f, 1024, 1024]);
    }
    // Expo makes the API 24-25 ic_launcher from icon.png as it is: it keeps an alpha channel for
    // the rounded corners the aliases' legacy icons have (render.js).
    expect(pngHeader(join(root, "assets/icon.png")).colourType).toBe(RGBA);
  });

  it("switches natively with the same aliases, without killing the app", () => {
    const kt = readFileSync(
      join(
        root,
        "modules/launcher-icon/android/src/main/java/expo/modules/launchericon/LauncherIconModule.kt",
      ),
      "utf8",
    );
    for (const v of VARIANTS) expect(kt).toContain(`"${v.id}" to "${v.alias.slice(1)}"`);
    expect(kt).toContain("DONT_KILL_APP");
    expect(kt).toContain("appTasks");
  });

  describe("LauncherIconModule.kt", () => {
    const kt = readFileSync(
      join(
        root,
        "modules/launcher-icon/android/src/main/java/expo/modules/launchericon/LauncherIconModule.kt",
      ),
      "utf8",
    );
    /** The body of a Kotlin function, up to the next member at the same indent. */
    const body = (name: string): string => {
      const start = kt.indexOf(`private fun ${name}(`);
      expect(start).toBeGreaterThan(-1);
      const end = kt.indexOf("\n  private fun ", start + 1);
      return kt.slice(start, end === -1 ? undefined : end);
    };

    it("keeps the switch pending while our notifications are in the tray", () => {
      // Firebase draws a backgrounded push with an explicit intent for the alias enabled then;
      // after a switch that alias is disabled and the tap does nothing.
      expect(body("trayHasOurNotifications")).toContain("activeNotifications.isNotEmpty()");
      const apply = body("apply");
      const guard = apply.indexOf("if (trayHasOurNotifications(ctx)) return");
      expect(guard).toBeGreaterThan(-1);
      // Before any write, and the early return leaves `pending` alone.
      expect(guard).toBeLessThan(apply.indexOf("setComponentEnabledSetting"));
      expect(guard).toBeLessThan(apply.indexOf("clearPending"));
    });

    it("names the aliases by the manifest namespace, which is app.json's package", () => {
      // Relative ".AppIconX" names resolve against the namespace, not the applicationId.
      expect(kt).toContain(`private const val NAMESPACE = "${expo.android.package}"`);
      expect(body("component")).toContain('"$NAMESPACE.${ALIASES.getValue(variant)}"');
    });

    it("reads the current icon off the JS thread", () => {
      expect(kt).toContain('AsyncFunction("getIcon")');
      expect(kt).not.toMatch(/^\s*Function\("getIcon"\)/m);
    });
  });

  it("puts the natively shipped art, and only that, in the runtime fingerprint", () => {
    expect(fingerprintConfig.extraSources).toEqual([
      { type: "dir", filePath: "assets/app-icon/android", reasons: ["launcher icons"] },
      { type: "file", filePath: "assets/app-icon/expo/monochrome.png", reasons: ["themed icon"] },
      { type: "file", filePath: "assets/notification-icon.png", reasons: ["notification icon"] },
    ]);
    for (const s of fingerprintConfig.extraSources ?? []) {
      expect("filePath" in s ? s.filePath : "").not.toMatch(/app-icon\/svg/);
    }
  });
});
