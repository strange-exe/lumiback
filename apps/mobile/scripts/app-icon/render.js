// Renders the launcher, splash, notification and website icons from the SVGs build.js writes.
//
// Each output is drawn straight from its SVG at its own pixel size in Chromium (vector every
// time, never a bitmap resize), so no image library is needed. The Android resource list comes
// from plugins/with-app-icon.js, so the renderer and the plugin can't disagree.
//
// Not run in CI (no browser there): run it by hand after build.js and commit the PNGs.
//   node apps/mobile/scripts/app-icon/build.js && node apps/mobile/scripts/app-icon/render.js
// or only some outputs, by path under apps/mobile: render.js assets/mark
// Sign-in's mark (assets/mark) is drawn from the <theme>-dark/foreground.svg files: whenever
// those change, render assets/mark too, not only assets/app-icon, or sign-in shows the old mark.
// Playwright comes from apps/web's dev dependencies. One-time setup:
//   cd apps/web && npx playwright install chromium
//
// Sizes: adaptive layers 108x108 dp (https://developer.android.com/develop/ui/views/launch/icon_design_adaptive),
// legacy icons 48 dp, 192 px at xxxhdpi (https://developer.android.com/training/multiscreen/screendensities#mipmap),
// Expo's notification icon 96x96, white on transparent (https://docs.expo.dev/versions/latest/sdk/notifications/).
/* global __dirname */
const fs = require("fs");
const path = require("path");

const { androidFiles, ASSET_DIR, DEFAULT_VARIANT } = require("../../plugins/with-app-icon");

const MOBILE = path.join(__dirname, "../..");
const WEB = path.join(MOBILE, "../web");
const SVG = path.join(MOBILE, "assets/app-icon/svg");

function loadPlaywright() {
  try {
    return require(require.resolve("playwright", { paths: [WEB] }));
  } catch {
    // apps/web not installed: a global Playwright (NODE_PATH) works too.
    return require("playwright");
  }
}

const FULL = "0 0 108 108";
const SHOWN = "18 18 72 72";
/** The mark alone, cropped close: its drawn pixels span about 27.4 to 80.6 of the canvas. */
const MARK = "26 26 56 56";

/**
 * One output: source SVG (relative to svg/), crop (viewBox), size in px, shape of the corners
 * ("square", "circle" or a border-radius like "10%") and whether the PNG keeps transparency.
 */
const job = (out, src, crop, px, shape, alpha) => ({ out, src, crop, px, shape, alpha });

function jobs() {
  const list = [];
  for (const { path: rel, size } of androidFiles()) {
    if (size == null) continue; // the VectorDrawable comes from build.js
    const out = path.join(MOBILE, ASSET_DIR, rel);
    const base = path.basename(rel, ".png");
    const m = /^app_icon_(\w+?)(_foreground|_background|_round)?$/.exec(base);
    if (!m) throw new Error(`render.js: unexpected resource ${rel}`);
    const id = m[1].replace("_", "-");
    if (m[2] === "_foreground")
      list.push(job(out, `${id}/foreground.svg`, FULL, size, "square", true));
    else if (m[2] === "_background")
      list.push(job(out, `${id}/background.svg`, FULL, size, "square", false));
    else if (m[2] === "_round") list.push(job(out, `${id}.svg`, SHOWN, size, "circle", true));
    else list.push(job(out, `${id}.svg`, SHOWN, size, "10%", true));
  }
  const def = DEFAULT_VARIANT;
  const expo = path.join(MOBILE, "assets/app-icon/expo");
  const assets = path.join(MOBILE, "assets");
  list.push(
    job(path.join(expo, "foreground.png"), `${def}/foreground.svg`, FULL, 1024, "square", true),
    job(path.join(expo, "background.png"), `${def}/background.svg`, FULL, 1024, "square", false),
    job(path.join(expo, "monochrome.png"), "monochrome.svg", FULL, 1024, "square", true),
    // Expo makes the API 24-25 ic_launcher (also App info's icon there) from this, as is: the
    // same 10% corners as the aliases' legacy icons, so both look alike.
    job(path.join(assets, "icon.png"), `${def}.svg`, SHOWN, 1024, "10%", true),
    job(
      path.join(assets, "splash-icon.png"),
      "gate-light/foreground.svg",
      SHOWN,
      1024,
      "square",
      true,
    ),
    job(
      path.join(assets, "splash-icon-dark.png"),
      "gate-dark/foreground.svg",
      SHOWN,
      1024,
      "square",
      true,
    ),
    job(
      path.join(assets, "notification-icon.png"),
      "notification.svg",
      "0 0 24 24",
      96,
      "square",
      true,
    ),
    job(path.join(WEB, "src/app/apple-icon.png"), `${def}.svg`, SHOWN, 180, "square", false),
    job(path.join(WEB, "public/icons/seam-192.png"), `${def}.svg`, SHOWN, 192, "22%", true),
    job(path.join(WEB, "public/icons/seam-512.png"), `${def}.svg`, SHOWN, 512, "22%", true),
    job(
      path.join(WEB, "public/icons/seam-maskable-512.png"),
      `${def}.svg`,
      FULL,
      512,
      "square",
      false,
    ),
  );
  // Sign-in's hero band (src/screens/sign-in-hero.tsx): the mark on its own, one per theme. The
  // band is always dark, so each uses its theme's dark foreground. Shown at 40 dp: 160 px covers
  // xxxhdpi. JS-bundled art under assets/mark/, outside fingerprint.config.js's native list.
  for (const theme of ["gate", "led", "dusk"])
    list.push(
      job(
        path.join(assets, `mark/seam-${theme}.png`),
        `${theme}-dark/foreground.svg`,
        MARK,
        160,
        "square",
        true,
      ),
    );
  return list;
}

/** The SVG resized to px with its viewBox set to the crop. */
function sized(text, crop, px) {
  return text.replace(
    /<svg ([^>]*?)width="[^"]*" height="[^"]*" viewBox="[^"]*"/,
    `<svg $1width="${px}" height="${px}" viewBox="${crop}" style="display:block"`,
  );
}

async function main() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  // Optional path prefixes (relative to apps/mobile): render only those outputs, so new art
  // doesn't re-encode the native icons (any byte change there moves the runtime fingerprint).
  const only = process.argv.slice(2).map((p) => path.join(MOBILE, p));
  const picked = jobs().filter((j) => only.length === 0 || only.some((p) => j.out.startsWith(p)));
  for (const j of picked) {
    const text = sized(fs.readFileSync(path.join(SVG, j.src), "utf8"), j.crop, j.px);
    const radius = j.shape === "circle" ? "50%" : j.shape === "square" ? "0" : j.shape;
    await page.setViewportSize({ width: j.px, height: j.px });
    await page.setContent(
      `<html><body style="margin:0;background:transparent"><div style="width:${j.px}px;height:${j.px}px;overflow:hidden;border-radius:${radius}">${text}</div></body></html>`,
    );
    fs.mkdirSync(path.dirname(j.out), { recursive: true });
    await page.screenshot({
      path: j.out,
      omitBackground: j.alpha,
      clip: { x: 0, y: 0, width: j.px, height: j.px },
    });
  }
  await browser.close();
}

module.exports = { jobs };

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
