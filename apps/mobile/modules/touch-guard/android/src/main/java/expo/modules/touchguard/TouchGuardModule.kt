package expo.modules.touchguard

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A view that refuses taps on what it wraps while another app's window covers the screen.
 * The JS side reaches it with requireNativeView("TouchGuard").
 */
class TouchGuardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TouchGuard")

    // Android sets FLAG_WINDOW_IS_PARTIALLY_OBSCURED from API 29 (Android 10). On Android 7 to 9
    // the guard sees only an overlay at the touch point (FLAG_WINDOW_IS_OBSCURED), and the JS
    // side must not claim more (modules/touch-guard/index.tsx).
    Constant("seesPartialOverlays") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }

    View(TouchGuardView::class) {
      Events("onBlockedTouch")
    }
  }
}
