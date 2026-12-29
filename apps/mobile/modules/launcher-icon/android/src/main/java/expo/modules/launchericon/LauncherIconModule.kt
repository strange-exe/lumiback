package expo.modules.launchericon

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/**
 * Switches the launcher icon between the six activity-alias entries that
 * plugins/with-app-icon.js declares, one per colour theme and mode. Exactly one is enabled.
 *
 * Disabling the alias that started our task removes that task from Recents and finishes the
 * activity, so a switch is never made while Lumiback is on screen. setIcon only records the wish;
 * it is applied once the student has left the app (onUserLeaveHint, then still stopped after
 * LEAVE_DELAY_MS), and only while our own activity is on top of our task, none of our
 * foreground services (live location sharing) runs, and none of our notifications is in the
 * tray (a tap on one drawn before the switch would name a disabled alias). Every write uses
 * DONT_KILL_APP, or the system would kill the process on the package-changed broadcast.
 * https://developer.android.com/reference/android/content/pm/PackageManager#DONT_KILL_APP
 *
 * Nothing is persisted: the JS side asks again on every launch.
 */
class LauncherIconModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()

  @Volatile private var pending: String? = null

  // Main thread only.
  private var userLeft = false
  private val check = Runnable { applyIfLeft() }

  override fun definition() = ModuleDefinition {
    Name("LauncherIcon")

    // Up to 12 PackageManager binder calls: an AsyncFunction runs them off the JS thread.
    // https://docs.expo.dev/modules/module-api/#asyncfunction
    AsyncFunction("getIcon") { currentVariant() }

    AsyncFunction("setIcon") { variant: String ->
      if (variant !in ALIASES) return@AsyncFunction false
      pending = if (currentVariant() == variant) null else variant
      true
    }

    // onUserLeaveHint: Home or Recents, called before onPause; not for an incoming call.
    // https://developer.android.com/reference/android/app/Activity#onUserLeaveHint()
    OnUserLeavesActivity { userLeft = true }

    OnActivityEntersBackground {
      if (userLeft) {
        main.removeCallbacks(check)
        main.postDelayed(check, LEAVE_DELAY_MS)
      }
    }

    OnActivityEntersForeground {
      userLeft = false
      main.removeCallbacks(check)
    }

    OnDestroy {
      main.removeCallbacks(check)
      worker.shutdown()
    }
  }

  private fun context(): Context? = appContext.reactContext

  /**
   * The package part is the applicationId (ctx.packageName); the class name is the manifest's
   * relative ".AppIconX", which resolves against the namespace, not the applicationId. They are
   * the same today, but an applicationIdSuffix or flavor would split them.
   */
  private fun component(ctx: Context, variant: String): ComponentName =
    ComponentName(ctx.packageName, "$NAMESPACE.${ALIASES.getValue(variant)}")

  /** Main thread: the activity has stayed out of sight since the leave, so try the switch. */
  private fun applyIfLeft() {
    val act = appContext.currentActivity
    if (act is LifecycleOwner && act.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
      return // still visible, for example under a translucent window
    }
    val v = pending ?: return
    val task = act?.taskId ?: return
    try {
      worker.execute { apply(v, task) }
    } catch (e: RuntimeException) {
      Log.w(TAG, "Could not queue the icon change", e)
    }
  }

  /** Worker thread: PackageManager writes are IPC and persist state. */
  private fun apply(v: String, task: Int) {
    val ctx = context() ?: return
    try {
      val am = ctx.getSystemService(ActivityManager::class.java) ?: return
      if (ownForegroundServiceRunning(ctx, am)) return // keep pending: live sharing (spec 7.2)
      if (!ownActivityOnTop(ctx, am, task)) return // keep pending: another app in our task
      if (trayHasOurNotifications(ctx)) return // keep pending: their taps name the old alias
      val pm = ctx.packageManager
      if (currentVariant() == v) {
        clearPending(v)
        return
      }
      val target = component(ctx, v)
      val others = ALIASES.keys.filter { it != v }.map { component(ctx, it) }
      if (Build.VERSION.SDK_INT >= 33) {
        // https://developer.android.com/reference/android/content/pm/PackageManager#setComponentEnabledSettings(java.util.List%3Candroid.content.pm.PackageManager.ComponentEnabledSetting%3E)
        val settings = buildList {
          add(
            PackageManager.ComponentEnabledSetting(
              target,
              PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
              PackageManager.DONT_KILL_APP,
            ),
          )
          for (cn in others) {
            add(
              PackageManager.ComponentEnabledSetting(
                cn,
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP,
              ),
            )
          }
        }
        pm.setComponentEnabledSettings(settings)
      } else {
        // Enable first, so there is never a moment without a launcher entry.
        pm.setComponentEnabledSetting(
          target,
          PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
          PackageManager.DONT_KILL_APP,
        )
        for (cn in others) {
          if (isOn(pm, cn)) {
            pm.setComponentEnabledSetting(
              cn,
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
              PackageManager.DONT_KILL_APP,
            )
          }
        }
      }
      clearPending(v)
    } catch (e: RuntimeException) {
      // SecurityException, IllegalArgumentException: an icon must never crash the app.
      Log.w(TAG, "Could not change the launcher icon", e)
      clearPending(v)
    }
  }

  private fun clearPending(v: String) {
    if (pending == v) pending = null
  }

  /** getRunningServices still returns the caller's own services on Android 8+. */
  @Suppress("DEPRECATION")
  private fun ownForegroundServiceRunning(ctx: Context, am: ActivityManager): Boolean =
    am.getRunningServices(Int.MAX_VALUE).any {
      it.service.packageName == ctx.packageName && it.foreground
    }

  /**
   * Sharing and links open other apps' activities in our task; removing the task would close
   * them (a composer with its draft). Our package must be on top of the task the student left.
   * https://developer.android.com/reference/android/app/ActivityManager#getAppTasks()
   */
  @Suppress("DEPRECATION")
  private fun ownActivityOnTop(ctx: Context, am: ActivityManager, task: Int): Boolean {
    for (appTask in am.appTasks) {
      val info = appTask.taskInfo ?: continue
      val id = if (Build.VERSION.SDK_INT >= 29) info.taskId else info.id
      if (id != task) continue
      if (Build.VERSION.SDK_INT >= 29 && !info.isRunning) return false
      return info.topActivity?.packageName == ctx.packageName
    }
    return false
  }

  /**
   * A push that arrives while Lumiback is in the background or closed is drawn by Firebase, which
   * builds its tap intent from getLaunchIntentForPackage() at that moment: an explicit intent for
   * the alias enabled then. Once that alias is disabled the system will not start it, so the tap
   * does nothing. Wait until the tray holds none of our notifications (any of them, to keep it
   * simple); the next leave tries again.
   * https://firebase.google.com/docs/cloud-messaging/android/receive-messages
   * https://developer.android.com/reference/android/app/NotificationManager#getActiveNotifications()
   */
  private fun trayHasOurNotifications(ctx: Context): Boolean {
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return true
    return nm.activeNotifications.isNotEmpty() // only the calling app's own notifications
  }

  private fun isOn(pm: PackageManager, cn: ComponentName): Boolean =
    when (pm.getComponentEnabledSetting(cn)) {
      PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
      PackageManager.COMPONENT_ENABLED_STATE_DEFAULT ->
        try {
          pm.getActivityInfo(cn, PackageManager.MATCH_DISABLED_COMPONENTS).enabled
        } catch (e: PackageManager.NameNotFoundException) {
          false
        }
      else -> false
    }

  /** The variant whose alias is enabled now, or null if not exactly one is. */
  private fun currentVariant(): String? {
    val ctx = context() ?: return null
    return try {
      val pm = ctx.packageManager
      val on = ALIASES.keys.filter { isOn(pm, component(ctx, it)) }
      on.singleOrNull()
    } catch (e: RuntimeException) {
      Log.w(TAG, "Could not read the launcher icon", e)
      null
    }
  }

  companion object {
    private const val TAG = "LauncherIcon"

    /** After a leave, how long the activity must stay stopped before the switch (spec Q12). */
    private const val LEAVE_DELAY_MS = 6_000L

    /**
     * The manifest namespace that the aliases' relative names resolve against: app.json
     * android.package, which Expo prebuild writes as the namespace (native-config.test.ts checks).
     */
    private const val NAMESPACE = "codes.abhinesh.lumiback"

    /** Variant id to alias class name: the same six as plugins/with-app-icon.js, permanent. */
    private val ALIASES =
      linkedMapOf(
        "gate-light" to "AppIconGateLight",
        "gate-dark" to "AppIconGateDark",
        "led-light" to "AppIconLedLight",
        "led-dark" to "AppIconLedDark",
        "dusk-light" to "AppIconDuskLight",
        "dusk-dark" to "AppIconDuskDark",
      )
  }
}
