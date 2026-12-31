// The window behind React gets a dark colour when the phone is in dark mode.
//
// app.json's backgroundColor becomes the colour `activityBackground`, which AppTheme's
// android:windowBackground points at. Expo writes it to res/values/colors.xml only
// (@expo/prebuild-config, withAndroidRootViewBackgroundColor), and there is no app config key for
// a night value, so a phone in dark mode had the light page colour behind every screen: it could
// show for a moment before a screen painted, after the splash, or while the keyboard resized the
// window.
//
// This plugin writes the same colour name into res/values-night/colors.xml
// (https://docs.expo.dev/config-plugins/mods/, withAndroidColorsNight), so Android picks the dark
// value by itself. It is one colour per mode, like the splash: the default theme's dark page.
// Once JS runs, src/app/_layout.tsx sets the window to the chosen theme's page colour
// (SystemUI.setBackgroundColorAsync), which also covers the other themes and an in-app Light or
// Dark choice.
const { AndroidConfig, withAndroidColorsNight } = require("expo/config-plugins");

/** The colour AppTheme's android:windowBackground points at. */
const NAME = "activityBackground";

/** `xml` (a parsed colors.xml) with the window colour set to `color`, which must be #rrggbb. */
function setNightBackground(xml, color) {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
    throw new Error('with-night-background: pass { "color": "#rrggbb" } in app.json');
  }
  return AndroidConfig.Colors.assignColorValue(xml, { name: NAME, value: color });
}

function withNightBackground(config, { color } = {}) {
  // Checked here as well, so a missing colour fails when the config is read, not in a mod.
  setNightBackground({ resources: {} }, color);
  return withAndroidColorsNight(config, (mod) => {
    mod.modResults = setNightBackground(mod.modResults, color);
    return mod;
  });
}

module.exports = withNightBackground;
module.exports.setNightBackground = setNightBackground;
module.exports.NAME = NAME;
