package expo.modules.launchericon

import android.content.Context
import android.os.SystemClock
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/**
 * When Back was last pressed. LauncherIconModule reads it on the next pause: a Back press on the
 * root screen moves the task to the back without onUserLeaveHint, so the hint alone would never
 * arm a switch for a student who leaves with Back.
 */
internal object BackSignal {
  // Uptime ms; 0 means no press is waiting. Written and read on the main thread.
  @Volatile private var at = 0L

  fun mark() {
    at = SystemClock.uptimeMillis()
  }

  /** Whether Back was pressed within the last [ms]. Each press is used once. */
  fun takeWithin(ms: Long): Boolean {
    val pressed = at
    at = 0L
    return pressed != 0L && SystemClock.uptimeMillis() - pressed < ms
  }
}

/**
 * Expo autolinking registers a *Package.kt in a module's android directory when it imports
 * expo.modules.core.interfaces.Package, and ReactActivityDelegateWrapper then calls every
 * listener's onBackPressed for every Back press, before React Native sees it.
 */
class LauncherIconPackage : Package {
  override fun createReactActivityLifecycleListeners(
    activityContext: Context?,
  ): List<ReactActivityLifecycleListener> =
    listOf(
      object : ReactActivityLifecycleListener {
        override fun onBackPressed(): Boolean {
          BackSignal.mark()
          return false // never consume: React Native and the activity handle Back as before
        }
      },
    )
}
