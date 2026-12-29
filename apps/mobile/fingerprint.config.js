// Native inputs the runtime fingerprint would not see on its own
// (https://docs.expo.dev/versions/latest/sdk/fingerprint/).
//
// The fingerprint hashes the images app.json names for the icon, adaptive icon layers and splash,
// but not the monochrome layer, the notification icon, or the files a config plugin copies. An
// art-only change to any of those must still move the runtime, or an OTA update would look
// compatible with a binary that can't show the new art. Only what ships natively is listed:
// assets/app-icon/svg/ holds the generator's sources, which never reach the APK, and the rest of
// assets/ (illustrations) ships in the JS bundle and must stay OTA-able.
/** @type {import('expo/fingerprint').Config} */
module.exports = {
  extraSources: [
    // The six launcher icons plugins/with-app-icon.js copies into res/.
    { type: "dir", filePath: "assets/app-icon/android", reasons: ["launcher icons"] },
    { type: "file", filePath: "assets/app-icon/expo/monochrome.png", reasons: ["themed icon"] },
    // expo-notifications' small icon, also live sharing's foreground notification icon.
    { type: "file", filePath: "assets/notification-icon.png", reasons: ["notification icon"] },
  ],
};
