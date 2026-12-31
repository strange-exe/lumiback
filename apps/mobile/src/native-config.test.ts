import { existsSync, readFileSync } from "fs";
import { join } from "path";

import fingerprintConfig from "../fingerprint.config";
import withAppIcon, {
  adaptiveIconXml,
  moveLauncherToAliases,
  VARIANTS,
} from "../plugins/with-app-icon";
import withConfigChanges, { mergeConfigChanges } from "../plugins/with-config-changes";
import withNightBackground, { NAME, setNightBackground } from "../plugins/with-night-background";

import { safeIncomingPath } from "@/lib/incoming-link";
import { WEB_URL } from "@/lib/web-url";
import { DEFAULT_THEME, notificationColour, themes } from "@/ui/theme";
import { CHANGELOG, compareVersions } from "@/updates/changelog";

// app.json and the config plugins only reach phones with a new native build (they change the
// runtime fingerprint), so mistakes here are expensive: these checks run before every build.
const root = join(__dirname, "..");
type Plugin = string | [string, Record<string, unknown>];
const expo = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo as {
  version: string;
  scheme: string;
  backgroundColor: string;
  icon: string;
  android: {
    package: string;
    adaptiveIcon: Record<string, string>;
    permissions: string[];
    blockedPermissions: string[];
    allowBackup?: boolean;
    intentFilters: {
      autoVerify?: boolean;
      action: string;
      data: Record<string, string>[];
      category: string[];
    }[];
  };
  plugins: Plugin[];
};
const plugin = (name: string): Plugin | undefined =>
  expo.plugins.find((p) => (Array.isArray(p) ? p[0] : p) === name);
const options = (name: string): Record<string, unknown> => {
  const p = plugin(name);
  if (!Array.isArray(p)) throw new Error(`${name} has no options in app.json`);
  return p[1];
};

type ManifestNode = { $: Record<string, string | undefined> };
type ManifestComponent = ManifestNode & {
  "intent-filter"?: {
    $?: Record<string, string | undefined>;
    action: ManifestNode[];
    category?: ManifestNode[];
    data?: ManifestNode[];
  }[];
};
type BuiltManifest = {
  manifest: {
    application: { activity: ManifestComponent[]; "activity-alias"?: ManifestComponent[] }[];
  };
};

/**
 * AndroidManifest.xml as a build would generate it: Expo's template run through every plugin,
 * app.json's and Expo's own, the way `npx expo config --type introspect` does it
 * (node_modules/@expo/cli/build/src/config/configAsync.js). Nothing is written to disk.
 */
async function introspectedManifest(): Promise<BuiltManifest> {
  const { getPrebuildConfigAsync } = jest.requireActual<{
    getPrebuildConfigAsync: (
      projectRoot: string,
      props: { platforms: string[] },
    ) => Promise<{ exp: IntrospectedConfig }>;
  }>("@expo/prebuild-config");
  const { compileModsAsync } = jest.requireActual<{
    compileModsAsync: (config: IntrospectedConfig, props: object) => Promise<IntrospectedConfig>;
  }>("expo/config-plugins");
  const { exp } = await getPrebuildConfigAsync(root, { platforms: ["android"] });
  const compiled = await compileModsAsync(exp, {
    projectRoot: root,
    introspect: true,
    platforms: ["android"],
    assertMissingModProviders: false,
  });
  return compiled._internal.modResults.android.manifest;
}
type IntrospectedConfig = {
  _internal: { modResults: { android: { manifest: BuiltManifest } } };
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

describe("release manifest", () => {
  it("asks for nothing it does not use", () => {
    // Expo's template manifest asks for "display over other apps" and, with expo-file-system,
    // for shared storage up to Android 12L. Lumiback uses neither: update APKs go to the app's
    // own cache and reach the installer as a content URI (src/updates/apk.ts), the crash report
    // to the app's own documents (src/lib/error-handler.ts). A blocked name is written with
    // tools:node="remove", which also strips the copy a library declares.
    expect(expo.android.blockedPermissions).toEqual([
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.RECORD_AUDIO",
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ]);
    const asked = new Set(expo.android.permissions);
    expect(expo.android.blockedPermissions.filter((name) => asked.has(name))).toEqual([]);
    // The in-app update needs this one (it opens the system installer).
    expect(asked.has("android.permission.REQUEST_INSTALL_PACKAGES")).toBe(true);
  });

  it("keeps app data out of Android's backups", () => {
    // Expo's default is true. expo-secure-store's rules then back up every shared preference
    // except SecureStore: the scheduled notifications, the background task registrations and
    // expo-updates' state. None of that belongs in a cloud copy or on another phone. The session
    // was never restored (SecureStore is excluded), so a new phone signs in again either way.
    expect(expo.android.allowBackup).toBe(false);
  });

  it("opens for lumiback:// links only, not the dev client's exp+lumiback://", () => {
    // expo-dev-client is applied automatically and adds its own scheme to every build, release
    // builds included. Listing it with addGeneratedScheme off (withDevClient.ts) stops that; a
    // plugin runs once, so the automatic pass is then skipped. The option is the same for every
    // profile: a per-profile config would give development and release builds different
    // runtimes. Development builds are opened with --scheme lumiback instead (package.json).
    expect(options("expo-dev-client")).toEqual({ addGeneratedScheme: false });
    expect(expo.scheme).toBe("lumiback");
    const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts as Record<
      string,
      string
    >;
    expect(scripts.start).toBe(`expo start --dev-client --scheme ${expo.scheme}`);
    // The option still exists in the installed plugin.
    const devClient = readFileSync(
      join(root, "node_modules/expo-dev-client/plugin/build/withDevClient.js"),
      "utf8",
    );
    expect(devClient).toContain("if (mySchemeProps.addGeneratedScheme) {");
  });

  it("asks Android to verify one kind of web link: the site's gate codes", () => {
    // A gate QR is https://<site>/g/<gate>.<window>.<code> (backend gate_codes.py, qr_payload).
    // One verified filter (Android App Links) for exactly that host and prefix, so the phone's
    // camera can hand a gate code to the app. Nothing else on the site opens the app.
    expect(expo.android.intentFilters).toEqual([
      {
        autoVerify: true,
        action: "VIEW",
        data: [{ scheme: "https", host: "lumiback.abhinesh.codes", pathPrefix: "/g/" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ]);
    const [{ scheme, host, pathPrefix }] = expo.android.intentFilters[0]!.data as [
      Record<string, string>,
    ];
    // The link the app turns into the scan screen's code is the one the filter lets in.
    expect(`${scheme}://${host}`).toBe(WEB_URL);
    const link = `${WEB_URL}${pathPrefix}61c6a6d7-178a-4cee-ac83-b5c43bb6f783.89570238.MMTP1QMYEA`;
    expect(safeIncomingPath(link)).toBe(`/scan?qr=${encodeURIComponent(link)}`);
    // The site says the same package may open its links (apps/web, served at
    // /.well-known/assetlinks.json); Android compares the two when the app is installed.
    const statements = JSON.parse(
      readFileSync(join(root, "../web/public/.well-known/assetlinks.json"), "utf8"),
    ) as { relation: string[]; target: { package_name: string } }[];
    expect(statements.map((s) => s.target.package_name)).toEqual([expo.android.package]);
    expect(statements[0]!.relation).toEqual(["delegate_permission/common.handle_all_urls"]);
  });

  it("builds a manifest with that filter beside lumiback://, never merged into it", async () => {
    // The whole plugin chain, as `expo config --type introspect` runs it. Expo adds the app's
    // scheme to VIEW filters already in the manifest; if it ever reached the verified one,
    // lumiback://scan?qr=... would have to match the https host and path too and would stop
    // opening the app. So: exactly two VIEW filters on MainActivity, each with one data entry.
    const manifest = await introspectedManifest();
    const application = manifest.manifest.application[0]!;
    const main = application.activity.filter((a) => a.$["android:name"] === ".MainActivity");
    expect(main).toHaveLength(1);
    expect(main[0]!.$["android:launchMode"]).toBe("singleTask");
    const filters = (main[0]!["intent-filter"] ?? []).map((f) => ({
      autoVerify: f.$?.["android:autoVerify"],
      actions: f.action.map((a) => a.$["android:name"]),
      categories: (f.category ?? []).map((c) => c.$["android:name"]).sort(),
      data: (f.data ?? []).map((d) => d.$),
    }));
    const categories = ["android.intent.category.BROWSABLE", "android.intent.category.DEFAULT"];
    expect(filters).toEqual([
      {
        autoVerify: undefined,
        actions: ["android.intent.action.VIEW"],
        categories,
        data: [{ "android:scheme": "lumiback" }],
      },
      {
        autoVerify: "true",
        actions: ["android.intent.action.VIEW"],
        categories,
        data: [
          {
            "android:scheme": "https",
            "android:host": "lumiback.abhinesh.codes",
            "android:pathPrefix": "/g/",
          },
        ],
      },
    ]);
    // The launcher entries are untouched: six aliases, one enabled, MAIN/LAUNCHER only.
    const launchers = application["activity-alias"] ?? [];
    expect(launchers.map((a) => a.$["android:name"])).toEqual(VARIANTS.map((v) => v.alias));
    expect(launchers.filter((a) => a.$["android:enabled"] === "true")).toHaveLength(1);
    for (const alias of launchers) {
      expect(alias.$["android:targetActivity"]).toBe(".MainActivity");
      expect(alias["intent-filter"]).toEqual([
        {
          action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
          category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
        },
      ]);
    }
  }, 60_000);

  it("names the version of a build's own release", () => {
    // expo.version becomes Android's versionName: what Settings > Apps and the installer show.
    // It is set to the version of the build's "Install build N:" changelog entry, and stays
    // there until the next build: it is part of the runtime fingerprint, so an over-the-air
    // release must never move it (CURRENT.version does move, which is why it isn't compared).
    expect(expo.version).toMatch(/^\d+\.\d+\.\d+$/);
    const builds = CHANGELOG.filter((release) =>
      /^Install build \d+\b/.test(release.summary ?? ""),
    );
    expect(builds.length).toBeGreaterThan(0);
    // "At least": the version is set before the build's runtime is known, and so before its
    // changelog entry can be written. Once that entry is in, the two are equal.
    expect(compareVersions(expo.version, builds[0]!.version)).toBeGreaterThanOrEqual(0);
  });

  it("keeps over-the-air releases below the next build's version until that build is listed", () => {
    // Between the commit that sets expo.version for a build and the commit that lists the
    // build, an over-the-air release must not take that version or a later one. Versions are
    // unique and newest first (changelog.test.ts), so the build's entry would then need a higher
    // version than app.json has, in a commit that may not touch app.json: the version is in the
    // runtime fingerprint, and the hash just listed would stop matching.
    /** The releases that are in the way, newest first. None once the build's entry is in. */
    const inTheWay = (
      appVersion: string,
      log: readonly { version: string; summary?: string }[],
    ) => {
      const newestBuild = log.find((r) => /^Install build \d+\b/.test(r.summary ?? ""));
      if (newestBuild?.version === appVersion) return [];
      return log.filter((r) => compareVersions(r.version, appVersion) >= 0).map((r) => r.version);
    };
    const build7 = { version: "1.28.0", summary: "Install build 7: new icons." };
    const ota = (version: string) => ({ version, summary: "A fix." });
    // Waiting for build 8 at 1.29.0: releases below it are fine, 1.29.0 or later is the trap.
    expect(inTheWay("1.29.0", [ota("1.28.9"), build7])).toEqual([]);
    expect(inTheWay("1.29.0", [ota("1.29.0"), ota("1.28.9"), build7])).toEqual(["1.29.0"]);
    expect(inTheWay("1.29.0", [ota("1.30.0"), build7])).toEqual(["1.30.0"]);
    // Once the build is listed under its version, later releases move on freely.
    const build8 = { version: "1.29.0", summary: "Install build 8: a calmer icon switch." };
    expect(inTheWay("1.29.0", [ota("1.29.1"), build8, ota("1.28.9"), build7])).toEqual([]);

    const taken = inTheWay(expo.version, CHANGELOG);
    if (taken.length > 0) {
      throw new Error(
        `changelog.json has ${taken.join(", ")}, but app.json's version ${expo.version} is kept ` +
          "for the next build's own entry. Number this release below it. If that can't be, " +
          "raise app.json's version in a native change before the build's runtime is read.",
      );
    }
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

describe("window background in dark mode", () => {
  type Colors = { resources: { color?: { $: { name: string }; _: string }[] } };
  const night = (): Colors => ({
    resources: { color: [{ $: { name: "splashscreen_background" }, _: "#090e10" }] },
  });

  it("is the default theme's dark page, like the dark splash", () => {
    expect(typeof withNightBackground).toBe("function");
    expect(options("./plugins/with-night-background")).toEqual({ color: themes.gate.dark.page });
    // The light value stays app.json's backgroundColor.
    expect(expo.backgroundColor).toBe(themes.gate.light.page);
  });

  it("writes the colour AppTheme's windowBackground points at, keeping the others", () => {
    // Expo names it in withAndroidRootViewBackgroundColor (@expo/prebuild-config); if an SDK
    // upgrade renames it, this plugin would write a colour nothing reads.
    const expoPlugin = readFileSync(
      join(
        root,
        "node_modules/@expo/prebuild-config/build/plugins/unversioned/expo-system-ui",
        "withAndroidRootViewBackgroundColor.js",
      ),
      "utf8",
    );
    expect(expoPlugin).toContain(`const WINDOW_BACKGROUND_COLOR = '${NAME}'`);
    const xml = setNightBackground(night(), "#090e10") as Colors;
    expect(xml.resources.color).toEqual([
      { $: { name: "splashscreen_background" }, _: "#090e10" },
      { $: { name: "activityBackground" }, _: "#090e10" },
    ]);
    // Run again with another colour: replaced, not repeated.
    const again = setNightBackground(xml, "#101418") as Colors;
    expect(again.resources.color?.filter((c) => c.$.name === NAME)).toEqual([
      { $: { name: NAME }, _: "#101418" },
    ]);
    // An empty or missing values-night/colors.xml.
    expect((setNightBackground({ resources: {} }, "#090e10") as Colors).resources.color).toEqual([
      { $: { name: NAME }, _: "#090e10" },
    ]);
  });

  it("fails the build without a #rrggbb colour", () => {
    const config = { name: "Lumiback", slug: "lumiback" };
    expect(() => withNightBackground(config)).toThrow(/with-night-background/);
    expect(() => withNightBackground(config, {})).toThrow(/with-night-background/);
    expect(() => withNightBackground(config, { color: "black" })).toThrow(/with-night-background/);
    expect(() => withNightBackground(config, { color: "#090e10" })).not.toThrow();
  });
});

describe("TouchGuard", () => {
  const dir = join(root, "modules/touch-guard/android/src/main/java/expo/modules/touchguard");

  it("tells JS whether this phone reports partly covering windows (Android 10 on)", () => {
    // FLAG_WINDOW_IS_PARTIALLY_OBSCURED exists from API 29; minSdk is 24. The module must say
    // so itself, and with Constant: Constants(...) is deprecated in expo-modules-core.
    const module = readFileSync(join(dir, "TouchGuardModule.kt"), "utf8");
    expect(module).toContain(
      'Constant("seesPartialOverlays") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }',
    );
    expect(module).toMatch(/^import android\.os\.Build$/m);
    expect(module).not.toMatch(/\bConstants\(/);
  });

  it("still refuses a tap under either kind of overlay", () => {
    const view = readFileSync(join(dir, "TouchGuardView.kt"), "utf8");
    expect(view).toMatch(
      /OBSCURED_FLAGS =\s+MotionEvent\.FLAG_WINDOW_IS_OBSCURED or MotionEvent\.FLAG_WINDOW_IS_PARTIALLY_OBSCURED/,
    );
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

    const TRAY_GUARD = "if (trayHasFirebaseDrawn(ctx)) return held(";
    const LAST_LOOK = "if (!stillAway(seen)) {";

    it("keeps the switch pending while a Firebase-drawn notification is in the tray", () => {
      // Firebase draws a backgrounded push with an explicit intent for the alias enabled then;
      // after a switch that alias is disabled and the tap does nothing. The ones
      // expo-notifications drew resolve the launch intent at tap time and carry its extra.
      expect(kt).toContain('private const val EXPO_REQUEST_EXTRA = "expo.notification_request"');
      const tray = body("trayHasFirebaseDrawn");
      expect(tray).toContain("activeNotifications.any {");
      expect(tray).toContain("!n.extras.containsKey(EXPO_REQUEST_EXTRA)");
      // No NotificationManager: assume the worst and wait.
      expect(tray).toContain("?: return true");
      const apply = body("apply");
      const guard = apply.indexOf(TRAY_GUARD);
      expect(guard).toBeGreaterThan(-1);
      // Before any write, and the early return leaves `pending` alone.
      expect(guard).toBeLessThan(apply.indexOf("setComponentEnabledSetting"));
      expect(guard).toBeLessThan(apply.indexOf("clearPending"));
      expect(body("held")).not.toContain("clearPending");
    });

    it("tells expo-notifications' own notifications by an extra that still exists upstream", () => {
      // If an SDK upgrade renames it, every notification would look Firebase-drawn and the guard
      // would silently hold every switch.
      const builder = readFileSync(
        join(
          root,
          "node_modules/expo-notifications/android/src/main/java/expo/modules/notifications",
          "notifications/presentation/builders/ExpoNotificationBuilder.kt",
        ),
        "utf8",
      );
      expect(builder).toContain('"expo.notification_request"');
    });

    it("keeps the foreground-service and other-app guards, in front of the tray guard", () => {
      const apply = body("apply");
      const service = apply.indexOf("if (ownForegroundServiceRunning(ctx, am)) return held(");
      const onTop = apply.indexOf("if (!ownActivityOnTop(ctx, am, task)) return held(");
      expect(service).toBeGreaterThan(-1);
      expect(onTop).toBeGreaterThan(service);
      // Live sharing's notification has no Expo extra: its guard must run before the tray's.
      expect(apply.indexOf(TRAY_GUARD)).toBeGreaterThan(onTop);
    });

    it("looks again before the write, and before turning the old icon off", () => {
      const apply = body("apply");
      const look = apply.indexOf(LAST_LOOK);
      expect(look).toBeGreaterThan(apply.indexOf(TRAY_GUARD));
      expect(look).toBeLessThan(apply.indexOf("setComponentEnabledSetting"));
      // Below API 33 the writes are separate calls: the one that disables the old alias (and so
      // removes the task) gets its own look.
      const disable = apply.lastIndexOf("pm.setComponentEnabledSetting(");
      const second = apply.lastIndexOf(LAST_LOOK);
      expect(second).toBeGreaterThan(look);
      expect(second).toBeLessThan(disable);
      expect(apply.slice(second, disable)).toContain("return Outcome.CANCELLED");
      // The count moves on every return to the foreground.
      expect(kt).toMatch(/OnActivityEntersForeground \{\n\s+foregroundCount\+\+/);
      // The look is answered on the main thread, behind any resume already queued there, and it
      // reads both the count and the activity's state. No answer in time counts as back.
      const look2 = body("stillAway");
      expect(look2).toContain(
        "FutureTask<Boolean> { !closed && foregroundCount == seen && !visible() }",
      );
      expect(look2).toContain("if (!main.post(answer)) return false");
      expect(look2).toContain("answer.get(MAIN_WAIT_MS, TimeUnit.MILLISECONDS)");
      expect(look2).toMatch(
        /catch \(e: TimeoutException\) \{\n\s+answer\.cancel\(false\)\n\s+false/,
      );
      // Nothing else in the module decides from the count alone on the worker.
      expect(apply).not.toContain("foregroundCount");
    });

    it("does nothing but ask again when a check runs late, as it does after a process freeze", () => {
      // An overdue message runs ahead of the resume that woke the process, so the activity
      // still reads as stopped. Every post of the check records when it is due...
      const post = body("postCheck");
      expect(post).toContain("checkDueAt = SystemClock.uptimeMillis() + delayMs");
      expect(post).toContain("main.postDelayed(check, delayMs)");
      expect(kt.match(/main\.postDelayed\(/g)).toHaveLength(1);
      expect(kt).toMatch(/rechecks = 0\n\s+postCheck\(LEAVE_DELAY_MS\)/);
      // ...and the check compares against it before anything is read or queued.
      const queue = body("applyIfLeft");
      const late = queue.indexOf("if (late > LATE_SLACK_MS) {");
      expect(queue).toContain("val late = SystemClock.uptimeMillis() - checkDueAt");
      expect(late).toBeGreaterThan(-1);
      expect(late).toBeLessThan(queue.indexOf("if (visible()) {"));
      expect(late).toBeLessThan(queue.indexOf("worker.execute"));
      // It asks again after the leave delay, without spending a re-check.
      const skipped = queue.slice(late, queue.indexOf("if (visible()) {"));
      expect(skipped).toContain("postCheck(LEAVE_DELAY_MS)");
      expect(skipped).toMatch(/Log\.i\(TAG, "Skipped: woke late[^\n]*\n\s+return\n/);
      expect(skipped).not.toContain("rechecks");
      expect(kt).toMatch(/private const val LATE_SLACK_MS = [\d_]+L/);
      expect(kt).toMatch(/private const val MAIN_WAIT_MS = [\d_]+L/);
    });

    it("keeps the wish after an error, so it is tried again", () => {
      const apply = body("apply");
      const caught = apply.indexOf("catch (e: RuntimeException)");
      expect(caught).toBeGreaterThan(-1);
      expect(apply.slice(caught)).not.toContain("clearPending");
      expect(apply.slice(caught)).toContain("return Outcome.FAILED");
    });

    it("tries a held or failed switch again while the app stays stopped, a bounded number of times", () => {
      const queue = body("applyIfLeft");
      expect(queue).toContain("outcome == Outcome.BLOCKED || outcome == Outcome.FAILED");
      expect(queue).toContain("main.post { recheckLater(seen) }");
      const again = body("recheckLater");
      // Not after a return to the foreground, and not for ever.
      expect(again).toContain("foregroundCount != seen");
      expect(again).toContain("if (rechecks >= MAX_RECHECKS)");
      expect(again).toContain("postCheck(RECHECK_MS)");
      expect(kt).toMatch(/private const val RECHECK_MS = [\d_]+L/);
      expect(kt).toMatch(/private const val MAX_RECHECKS = \d+/);
    });

    it("never switches while the activity is visible", () => {
      const queue = body("applyIfLeft");
      const visible = queue.indexOf("if (visible()) {");
      expect(visible).toBeGreaterThan(-1);
      expect(visible).toBeLessThan(queue.indexOf("worker.execute"));
      expect(body("visible")).toContain("isAtLeast(Lifecycle.State.STARTED)");
    });

    it("says why in logcat whenever a switch is not made, under one tag", () => {
      expect(kt).toContain('private const val TAG = "LauncherIcon"');
      expect(body("held")).toContain('Log.i(TAG, "Held: $why")');
      // Every early return in the two functions that decide is a logged one, except a missing
      // context or ActivityManager (the process is going away) and the switch already made.
      for (const name of ["applyIfLeft", "apply"]) {
        const lines = body(name).split("\n");
        for (const [i, line] of lines.entries()) {
          if (!/^\s*return( Outcome\.(CANCELLED|BLOCKED))?$/.test(line)) continue;
          expect([name, lines[i - 1]]).toEqual([name, expect.stringMatching(/Log\.i\(TAG, "/)]);
        }
      }
      // Every Log call in the module uses the tag.
      expect(kt.match(/Log\.[a-z]\(/g)).toHaveLength(kt.match(/Log\.[a-z]\(TAG, /g)!.length);
    });

    it("arms on a root Back press as well as Home and Recents", () => {
      const file = join(
        root,
        "modules/launcher-icon/android/src/main/java/expo/modules/launchericon/LauncherIconPackage.kt",
      );
      expect(existsSync(file)).toBe(true);
      const pkg = readFileSync(file, "utf8");
      // What Expo autolinking looks for in a *Package.kt before it registers the class.
      expect(pkg).toMatch(/^import expo\.modules\.core\.interfaces\.Package$/m);
      expect(pkg).toMatch(/^package expo\.modules\.launchericon$/m);
      expect(pkg).toContain("class LauncherIconPackage : Package");
      // The listener only notes the press: it must never consume Back.
      const pressed = pkg.slice(pkg.indexOf("override fun onBackPressed(): Boolean {"));
      expect(pressed.slice(0, pressed.indexOf("\n        }"))).toMatch(
        /BackSignal\.mark\(\)\n\s+return false/,
      );
      expect(kt).toContain("BackSignal.takeWithin(BACK_ARM_WINDOW_MS)");
      expect(kt).toContain("OnUserLeavesActivity { userLeft = true }");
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
