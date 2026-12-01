// Font size and display size changes reach the running app instead of restarting it.
//
// Android restarts an activity for any configuration change it doesn't list in
// android:configChanges. Expo's template lists keyboard, orientation, screen size and layout,
// uiMode and smallestScreenSize, but not `fontScale` (Settings > Font size) or `density`
// (Settings > Display size). Without them, changing either while Lumiback is open recreated
// MainActivity and the app came back on Today. React Native already follows both at run time
// (useWindowDimensions and PixelRatio update on the configuration change), so the activity
// doesn't need to restart for them.
//
// There is no app config key for configChanges, so this plugin edits the generated
// AndroidManifest.xml (https://docs.expo.dev/config-plugins/mods/). It only adds what is missing,
// keeps the template's own entries, and fails the build if MainActivity can't be found.
// https://developer.android.com/guide/topics/manifest/activity-element#config
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const REQUIRED = ["density", "fontScale"];

/** `current` ("a|b") plus each of `required` it lacks, in order; existing entries stay first. */
function mergeConfigChanges(current, required = REQUIRED) {
  const have = (current ?? "")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const want of required) if (!have.includes(want)) have.push(want);
  return have.join("|");
}

function withConfigChanges(config) {
  return withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    activity.$["android:configChanges"] = mergeConfigChanges(activity.$["android:configChanges"]);
    return mod;
  });
}

module.exports = withConfigChanges;
module.exports.mergeConfigChanges = mergeConfigChanges;
