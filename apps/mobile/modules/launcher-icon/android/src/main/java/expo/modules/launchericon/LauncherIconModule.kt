package expo.modules.launchericon

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Switches the launcher icon between the six activity-alias entries that
 * plugins/with-app-icon.js declares, one per colour theme and mode. Exactly one is enabled.
 *
 * Disabling the alias that started our task removes that task from Recents and finishes the
 * activity, so a switch is never made while Lumiback is on screen. setIcon only records the wish;
 * it is applied once the student has left the app (Home, Recents or Back on the root screen, then
 * still stopped after LEAVE_DELAY_MS), and only while our own activity is on top of our task,
 * none of our foreground services (live location sharing) runs, and the tray holds no
 * notification whose tap names the old alias (the ones Firebase drew). A switch that one of
 * those holds back, or that fails, is tried again every RECHECK_MS while the app stays stopped,
 * MAX_RECHECKS times, and then on the next leave. Every write uses DONT_KILL_APP, or the system
 * would kill the process on the package-changed broadcast.
 * https://developer.android.com/reference/android/content/pm/PackageManager#DONT_KILL_APP
 *
 * Android freezes a cached app, so a delayed check can run much later than asked, at the moment
 * the process wakes, which is often the student opening it. A check that runs late therefore
 * only asks again LEAVE_DELAY_MS later, and the write itself first waits for the main thread to
 * finish whatever lifecycle work is already queued there (stillAway).
 *
 * Every switch that is not made says why in logcat (adb logcat -s LauncherIcon).
 *
 * Nothing is persisted: the JS side asks again on every launch.
 */
class LauncherIconModule : Module() {
  /** How one try ended. BLOCKED and FAILED keep the wish and are tried again. */
  private enum class Outcome { DONE, CANCELLED, BLOCKED, FAILED }

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()

  @Volatile private var pending: String? = null

  /** Bumped on every return to the foreground: a switch queued before it is void. */
  @Volatile private var foregroundCount = 0

  /** Set when the module is destroyed: nothing is scheduled after that. */
  @Volatile private var closed = false

  // Main thread only.
  private var userLeft = false
  private var rechecks = 0
  private val check = Runnable { applyIfLeft() }

  /** When `check` was asked to run (uptime ms, the clock Handler delays are counted on). */
  private var checkDueAt = 0L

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

    // onPause. Back on the root screen moves the task to the back without the hint above
    // (MainActivity.invokeDefaultOnBackPressed), so a pause soon after a Back press that left the
    // screen on is a leave too. A Back press React handled (a screen pop) is followed by no pause.
    OnActivityEntersBackground {
      val backExit = BackSignal.takeWithin(BACK_ARM_WINDOW_MS) && screenIsOn()
      if (userLeft || backExit) {
        Log.i(TAG, if (userLeft) "Armed: left by Home or Recents" else "Armed: left by Back")
        userLeft = true
        rechecks = 0
        postCheck(LEAVE_DELAY_MS)
      }
    }

    OnActivityEntersForeground {
      foregroundCount++
      userLeft = false
      main.removeCallbacks(check)
    }

    OnDestroy {
      closed = true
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

  /** Main thread: the one place `check` is scheduled, so its due time is always recorded. */
  private fun postCheck(delayMs: Long) {
    main.removeCallbacks(check)
    checkDueAt = SystemClock.uptimeMillis() + delayMs
    main.postDelayed(check, delayMs)
  }

  /** Main thread: our activity is started (on screen, or under a translucent window). */
  private fun visible(): Boolean {
    val act = appContext.currentActivity
    return act is LifecycleOwner && act.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
  }

  /** Main thread: the activity has stayed out of sight since the leave, so try the switch. */
  private fun applyIfLeft() {
    if (closed) return
    val v = pending
    if (v == null) {
      Log.i(TAG, "Skipped: no icon change is waiting")
      return
    }
    // A check that runs late ran because the process was frozen and has just woken. If the
    // student woke it, the main queue runs this overdue message ahead of the resume it has only
    // now been sent, so the activity still reads as stopped. Don't trust that: ask again. The
    // resume cancels the new check; a wake for a broadcast gets its switch LEAVE_DELAY_MS later.
    // Not counted as a re-check: nothing was tried.
    val late = SystemClock.uptimeMillis() - checkDueAt
    if (late > LATE_SLACK_MS) {
      postCheck(LEAVE_DELAY_MS)
      Log.i(TAG, "Skipped: woke late (by $late ms), checking again")
      return
    }
    if (visible()) {
      Log.i(TAG, "Skipped: still visible") // for example under a translucent window
      return
    }
    val task = appContext.currentActivity?.taskId
    if (task == null) {
      Log.i(TAG, "Skipped: no activity to read the task from")
      return
    }
    val seen = foregroundCount
    try {
      worker.execute {
        val outcome = apply(v, task, seen)
        if (outcome == Outcome.BLOCKED || outcome == Outcome.FAILED) {
          main.post { recheckLater(seen) }
        }
      }
    } catch (e: RuntimeException) {
      Log.w(TAG, "Could not queue the icon change", e)
    }
  }

  /** Main thread: try again while the student stays away, MAX_RECHECKS times at most. */
  private fun recheckLater(seen: Int) {
    if (closed || foregroundCount != seen || pending == null) return
    if (rechecks >= MAX_RECHECKS) {
      Log.i(TAG, "Gave up after $rechecks re-checks; the next leave tries again")
      return
    }
    rechecks++
    postCheck(RECHECK_MS)
  }

  /**
   * Worker thread: whether the student is still away, answered by the main thread. The question
   * is posted, so it runs behind any resume already in the main queue and sees its effect. Only
   * a resume that arrives after the answer can still slip in before the write (a binder call or
   * two, which app code cannot close). No answer within MAIN_WAIT_MS counts as back.
   */
  private fun stillAway(seen: Int): Boolean {
    val answer = FutureTask<Boolean> { !closed && foregroundCount == seen && !visible() }
    if (!main.post(answer)) return false
    return try {
      answer.get(MAIN_WAIT_MS, TimeUnit.MILLISECONDS)
    } catch (e: TimeoutException) {
      answer.cancel(false)
      false
    } catch (e: ExecutionException) {
      false
    } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()
      false
    }
  }

  /** Worker thread: PackageManager writes are IPC and persist state. */
  private fun apply(v: String, task: Int, seen: Int): Outcome {
    val ctx = context() ?: return Outcome.CANCELLED
    try {
      val am = ctx.getSystemService(ActivityManager::class.java) ?: return Outcome.CANCELLED
      // Each of these keeps the wish pending.
      if (ownForegroundServiceRunning(ctx, am)) return held("a foreground service is running")
      if (!ownActivityOnTop(ctx, am, task)) return held("another app is on top of our task")
      if (trayHasFirebaseDrawn(ctx)) return held("a Firebase-drawn notification is in the tray")
      val pm = ctx.packageManager
      if (currentVariant() == v) {
        clearPending(v)
        return Outcome.DONE
      }
      val target = component(ctx, v)
      val others = ALIASES.keys.filter { it != v }.map { component(ctx, it) }
      // Last look: the student may have come back while the checks above ran.
      if (!stillAway(seen)) {
        Log.i(TAG, "Skipped: back in the foreground")
        return Outcome.CANCELLED
      }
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
            // Disabling the old alias is the write that removes the task. If the student came
            // back during the calls above, stop: two entries show until the next leave, when
            // the still-pending wish finishes the job.
            if (!stillAway(seen)) {
              Log.i(TAG, "Skipped: back in the foreground before the old icon was turned off")
              return Outcome.CANCELLED
            }
            pm.setComponentEnabledSetting(
              cn,
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
              PackageManager.DONT_KILL_APP,
            )
          }
        }
      }
      clearPending(v)
      Log.i(TAG, "Switched to $v")
      return Outcome.DONE
    } catch (e: RuntimeException) {
      // SecurityException, IllegalArgumentException: an icon must never crash the app.
      // pending stays, so the re-checks (MAX_RECHECKS at most) and the next leave try again.
      Log.w(TAG, "Could not change the launcher icon", e)
      return Outcome.FAILED
    }
  }

  private fun held(why: String): Outcome {
    Log.i(TAG, "Held: $why")
    return Outcome.BLOCKED
  }

  private fun clearPending(v: String) {
    if (pending == v) pending = null
  }

  /**
   * False while the screen is going off: the power button stops the activity without a leave
   * hint, and that must not count as a Back exit.
   * https://developer.android.com/reference/android/os/PowerManager#isInteractive()
   */
  private fun screenIsOn(): Boolean {
    val pm = context()?.getSystemService(PowerManager::class.java) ?: return false
    return pm.isInteractive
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
   * does nothing. Wait while the tray holds such a notification.
   *
   * The ones expo-notifications drew (local ones, and pushes that arrive while the app is open)
   * do not count: their tap asks for the launch intent when it happens (ExpoHandlingDelegate).
   * They are told apart by the extra ExpoNotificationBuilder puts on everything it builds. A
   * group summary does not count either: neither Firebase nor expo-notifications posts one, so
   * it is the header Android adds over four or more notifications, and its children are checked
   * on their own. Live sharing's notification has no Expo extra, but the foreground-service
   * guard runs first.
   * https://firebase.google.com/docs/cloud-messaging/android/receive-messages
   * https://developer.android.com/reference/android/app/NotificationManager#getActiveNotifications()
   */
  private fun trayHasFirebaseDrawn(ctx: Context): Boolean {
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return true
    // Only the calling app's own notifications are returned.
    return nm.activeNotifications.any {
      val n = it.notification
      (n.flags and Notification.FLAG_GROUP_SUMMARY) == 0 &&
        !n.extras.containsKey(EXPO_REQUEST_EXTRA)
    }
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

    /** While still stopped, how often and how many times a held or failed switch is tried again. */
    private const val RECHECK_MS = 15_000L
    private const val MAX_RECHECKS = 12 // 3 minutes

    /** A check that runs more than this long after it was due woke with a frozen process. */
    private const val LATE_SLACK_MS = 1_500L

    /** How long the worker waits for the main thread's answer before the write. */
    private const val MAIN_WAIT_MS = 2_000L

    /** A Back press counts as a leave if the activity pauses within this long after it. */
    private const val BACK_ARM_WINDOW_MS = 2_000L

    /**
     * The extra expo-notifications puts on every notification it draws
     * (ExpoNotificationBuilder.EXTRAS_MARSHALLED_NOTIFICATION_REQUEST_KEY; native-config.test.ts
     * checks it is still there).
     */
    private const val EXPO_REQUEST_EXTRA = "expo.notification_request"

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
