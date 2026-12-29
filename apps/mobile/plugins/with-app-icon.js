// The launcher icon follows the colour theme: six launcher entries, one per theme and mode, of
// which exactly one is enabled at a time.
//
// Android shows an app's launcher icon from the component that has the MAIN/LAUNCHER intent
// filter. This plugin moves that filter from MainActivity to six <activity-alias> entries that
// all open MainActivity, each with its own icon. Only Gate light is enabled in the manifest; the
// LauncherIcon module (modules/launcher-icon) switches the enabled alias after the student leaves
// the app. MainActivity keeps singleTask and its lumiback:// deep-link filter, and is never
// disabled. https://developer.android.com/guide/topics/manifest/activity-alias-element
//
// Alias names are permanent: Android keeps a component's enabled state across updates by its
// name, so renaming or removing one can leave a phone with no launcher entry. To retire a look,
// keep the alias and point it at new art.
//
// The icon resources are named app_icon_*, never ic_launcher* or @color/iconBackground: Expo's own
// icon mod writes and deletes those fixed names (the application icon, Gate light, from app.json)
// and can't touch these. The PNG layers are rendered by scripts/app-icon/render.js into
// assets/app-icon/android/, which mirrors android/app/src/main/res/; the dangerous mod copies it
// file for file (file writes belong in dangerous mods, https://docs.expo.dev/config-plugins/mods/)
// and writes one adaptive-icon XML per variant
// (https://developer.android.com/develop/ui/views/launch/icon_design_adaptive). API 24-25 have no
// adaptive icons and use the legacy 192 px PNG in mipmap-xxxhdpi
// (https://developer.android.com/training/multiscreen/screendensities#mipmap).
//
// Mods run in reverse registration order, so this manifest mod runs before the plugins listed
// earlier in app.json. None of them depends on MainActivity keeping MAIN/LAUNCHER.
const fs = require("fs");
const path = require("path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

/** The six variants, in this order everywhere (Kotlin map, src/lib/app-icon.ts). */
const VARIANTS = [
  { id: "gate-light", alias: ".AppIconGateLight", res: "app_icon_gate_light" },
  { id: "gate-dark", alias: ".AppIconGateDark", res: "app_icon_gate_dark" },
  { id: "led-light", alias: ".AppIconLedLight", res: "app_icon_led_light" },
  { id: "led-dark", alias: ".AppIconLedDark", res: "app_icon_led_dark" },
  { id: "dusk-light", alias: ".AppIconDuskLight", res: "app_icon_dusk_light" },
  { id: "dusk-dark", alias: ".AppIconDuskDark", res: "app_icon_dusk_dark" },
];

/** The one alias enabled in the manifest: the default theme in light, like app.json's icon. */
const DEFAULT_VARIANT = "gate-light";

/** Density buckets and their scale over mdpi. */
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

/** Adaptive layers are 108 dp; a legacy icon is 48 dp. */
const LAYER_DP = 108;
const LEGACY_PX = 192;

/** Where the rendered resources live, relative to the app's project root. */
const ASSET_DIR = "assets/app-icon/android";
const MONOCHROME = "drawable/app_icon_monochrome.xml";

const MAIN = "android.intent.action.MAIN";
const LAUNCHER = "android.intent.category.LAUNCHER";

/**
 * Every file the plugin copies, as paths relative to ASSET_DIR (and to res/), sorted, each with
 * its pixel size (width = height), or null for the VectorDrawable.
 */
function androidFiles(variants = VARIANTS) {
  const files = [{ path: MONOCHROME, size: null }];
  for (const { res } of variants) {
    for (const [dpi, scale] of Object.entries(DENSITIES)) {
      const size = LAYER_DP * scale;
      files.push({ path: `mipmap-${dpi}/${res}_foreground.png`, size });
      files.push({ path: `mipmap-${dpi}/${res}_background.png`, size });
    }
    files.push({ path: `mipmap-xxxhdpi/${res}.png`, size: LEGACY_PX });
    files.push({ path: `mipmap-xxxhdpi/${res}_round.png`, size: LEGACY_PX });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The adaptive icon (and round icon) for one variant, res/mipmap-anydpi-v26/<res>.xml. */
function adaptiveIconXml(variant) {
  const v = typeof variant === "string" ? VARIANTS.find((x) => x.id === variant) : variant;
  if (!v) throw new Error(`with-app-icon: unknown variant ${String(variant)}`);
  return `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@mipmap/${v.res}_background"/>
  <foreground android:drawable="@mipmap/${v.res}_foreground"/>
  <monochrome android:drawable="@drawable/app_icon_monochrome"/>
</adaptive-icon>
`;
}

const nameOf = (node) => node?.$?.["android:name"];
const isLauncherFilter = (filter) =>
  (filter.action ?? []).some((a) => nameOf(a) === MAIN) &&
  (filter.category ?? []).some((c) => nameOf(c) === LAUNCHER);

/**
 * Moves the MAIN/LAUNCHER entry from MainActivity to one alias per variant. Takes the
 * xml2js-shaped manifest and returns it changed; running it again gives the same manifest.
 */
function moveLauncherToAliases(manifest, variants = VARIANTS, defaultId = DEFAULT_VARIANT) {
  if (!variants.some((v) => v.id === defaultId)) {
    throw new Error(`with-app-icon: the default icon ${defaultId} is not one of the variants`);
  }
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const ours = new Set(variants.map((v) => v.alias));

  const filters = activity["intent-filter"] ?? [];
  const kept = filters.filter((f) => !isLauncherFilter(f));
  const existing = application["activity-alias"] ?? [];
  if (kept.length === filters.length && !existing.some((a) => ours.has(nameOf(a)))) {
    throw new Error(
      "with-app-icon: MainActivity has no MAIN/LAUNCHER intent filter and no launcher alias " +
        "exists, so the app would have no launcher entry (did the Expo template change?)",
    );
  }
  activity["intent-filter"] = kept;

  const target = nameOf(activity);
  const aliases = variants.map((v) => ({
    $: {
      "android:name": v.alias,
      "android:targetActivity": target,
      "android:enabled": v.id === defaultId ? "true" : "false",
      "android:exported": "true",
      "android:label": "@string/app_name",
      "android:icon": `@mipmap/${v.res}`,
      "android:roundIcon": `@mipmap/${v.res}_round`,
    },
    "intent-filter": [
      {
        action: [{ $: { "android:name": MAIN } }],
        category: [{ $: { "android:name": LAUNCHER } }],
      },
    ],
  }));
  // Re-added as the last key, so every alias serialises after its target activity.
  delete application["activity-alias"];
  application["activity-alias"] = [...existing.filter((a) => !ours.has(nameOf(a))), ...aliases];

  const enabled = application["activity-alias"].filter(
    (a) => ours.has(nameOf(a)) && a.$["android:enabled"] === "true",
  );
  if (enabled.length !== 1) {
    throw new Error(`with-app-icon: ${enabled.length} launcher aliases are enabled, not 1`);
  }
  return manifest;
}

/** Copies the rendered resources into res/ and writes the adaptive-icon XMLs. */
function writeResources(projectRoot, platformProjectRoot) {
  const from = path.join(projectRoot, ASSET_DIR);
  const res = path.join(platformProjectRoot, "app/src/main/res");
  const files = androidFiles();
  const missing = files.filter((file) => !fs.existsSync(path.join(from, file.path)));
  if (missing.length > 0) {
    throw new Error(
      `with-app-icon: missing icon files in ${ASSET_DIR} (run scripts/app-icon/render.js): ` +
        missing.map((file) => file.path).join(", "),
    );
  }
  for (const file of files) {
    const dest = path.join(res, file.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(from, file.path), dest);
  }
  const anydpi = path.join(res, "mipmap-anydpi-v26");
  fs.mkdirSync(anydpi, { recursive: true });
  for (const v of VARIANTS) {
    const xml = adaptiveIconXml(v);
    fs.writeFileSync(path.join(anydpi, `${v.res}.xml`), xml);
    fs.writeFileSync(path.join(anydpi, `${v.res}_round.xml`), xml);
  }
}

function withAppIcon(config) {
  config = withAndroidManifest(config, (mod) => {
    mod.modResults = moveLauncherToAliases(mod.modResults);
    return mod;
  });
  return withDangerousMod(config, [
    "android",
    (mod) => {
      writeResources(mod.modRequest.projectRoot, mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);
}

module.exports = withAppIcon;
module.exports.VARIANTS = VARIANTS;
module.exports.DEFAULT_VARIANT = DEFAULT_VARIANT;
module.exports.DENSITIES = DENSITIES;
module.exports.ASSET_DIR = ASSET_DIR;
module.exports.androidFiles = androidFiles;
module.exports.adaptiveIconXml = adaptiveIconXml;
module.exports.moveLauncherToAliases = moveLauncherToAliases;
