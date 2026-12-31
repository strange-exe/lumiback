import Ionicons from "@expo/vector-icons/Ionicons";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { router } from "expo-router";
import { AppState, Linking, View } from "react-native";

import { telHref } from "@/lib/alerts";
import { WEB_URL } from "@/lib/config";
import { formatPhone } from "@/lib/office";
import { loadTodayCache } from "@/lib/today-cache-store";
import { haptic } from "@/ui/haptics";
import { Button, FormError, T } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { radius, space, useColors } from "@/ui/theme";

import { onAnnouncedUpdate, WHATS_NEW } from "./announced";
import { apkState, canSelfUpdate, downloadAndInstall, openInstaller, subscribeApk } from "./apk";
import { NATIVE_BUILDS } from "./changelog";
import { megabytes, nativeUpdateFor, type NativeUpdate } from "./native-build";
import {
  announcedUpdateStep,
  overTheAirProgress,
  promptAllowed,
  requiredSheetPhone,
  shouldCheck,
  shouldPrompt,
  type Snooze,
} from "./prompt-rules";

/**
 * Two kinds of update, one prompt:
 * - over the air (most changes): "Update available: Update now / Remind me later";
 * - a new app build (native changes, which over-the-air updates can't deliver): "New app
 *   version: Download". The website publishes the latest build at /app/android.json.
 *
 * Both are checked at launch and whenever the app comes back to the foreground (at most every
 * few minutes; Expo advises against polling in a loop). "Remind me later" hides it for a few
 * hours or until the next launch; a required build can't be put off.
 */
const reopeners = new Set<() => void>();

/** Show the prompt again even after "Remind me later" (Profile's "Update available" badge). */
export function showUpdatePrompt(): void {
  for (const reopen of reopeners) reopen();
}
// The newest app build to download, if any, shared with Profile's badge.
let latestNative: NativeUpdate | null = null;
const nativeListeners = new Set<() => void>();
function publishNative(next: NativeUpdate | null): void {
  latestNative = next;
  for (const listener of nativeListeners) listener();
}

/** A newer app build waiting to be downloaded (null: none, or not known yet). */
export function useNativeUpdate(): NativeUpdate | null {
  return useSyncExternalStore(
    (listener) => {
      nativeListeners.add(listener);
      return () => void nativeListeners.delete(listener);
    },
    () => latestNative,
  );
}

interface Where {
  signedIn: boolean;
  /** The current route: the sheet stays away from some (see promptAllowed). */
  pathname: string;
}

/**
 * `signedIn`/`pathname` only decide whether the sheet may show; the checks keep running, so it
 * appears as soon as the student is somewhere it's welcome.
 */
export function UpdatePrompt(where: Where): ReactNode {
  // Dev builds and Expo Go have no updates; the hook would never report one anyway.
  if (!Updates.isEnabled) return null;
  return <Prompt {...where} />;
}

const BUILD_FILE = `${WEB_URL}/app/android.json`;

/** The build to offer; null: none; undefined: couldn't check (keep what we knew). */
async function latestBuild(): Promise<NativeUpdate | null | undefined> {
  const installed = Updates.runtimeVersion ? NATIVE_BUILDS[Updates.runtimeVersion] : undefined;
  if (!Updates.channel || installed === undefined) return null;
  const res = await fetch(BUILD_FILE, { cache: "no-store" });
  // A server hiccup mustn't close the sheet mid-download.
  if (!res.ok) return undefined;
  // The phone's processor types, preferred first, so it gets the smallest APK that runs on it.
  return nativeUpdateFor(
    await res.json(),
    Updates.channel,
    installed,
    Device.supportedCpuArchitectures,
  );
}

function Prompt({ signedIn, pathname }: Where): ReactNode {
  const { isUpdateAvailable, isUpdatePending, availableUpdate, downloadedUpdate } =
    Updates.useUpdates();
  const native = useNativeUpdate();
  const [snooze, setSnooze] = useState<Snooze | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastCheck = useRef<number | null>(null);

  const check = useCallback(async (): Promise<void> => {
    const at = Date.now();
    if (!shouldCheck(lastCheck.current, at)) return;
    lastCheck.current = at;
    // Each check stands alone: offline or unreachable just means "try on a later foreground".
    await Promise.all([
      // Sets isUpdateAvailable / availableUpdate in useUpdates().
      Updates.checkForUpdateAsync().catch(() => undefined),
      latestBuild()
        .then((next) => {
          if (next !== undefined) publishNative(next);
        })
        .catch(() => undefined),
    ]);
  }, []);

  useEffect(() => {
    const reopen = (): void => setSnooze(null);
    reopeners.add(reopen);
    return () => void reopeners.delete(reopen);
  }, []);

  // Set when an "app updated" notification was tapped and an update is waiting: the sheet
  // opens already downloading it, whatever "Remind me later" said.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => {
    const listener = (): void => {
      void (async () => {
        // Counts as this foreground's check, so the two don't ask the server at once.
        lastCheck.current = Date.now();
        const result = await Updates.checkForUpdateAsync().catch(() => null);
        const step = announcedUpdateStep({
          enabled: Updates.isEnabled,
          dev: __DEV__,
          check: result,
        });
        if (step === "update") {
          setSnooze(null);
          setAnnounced(true);
        } else {
          router.navigate(WHATS_NEW);
        }
      })();
    };
    return onAnnouncedUpdate(listener);
  }, []);

  useEffect(() => {
    void check(); // at launch
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      setNow(Date.now()); // a "remind me later" that has run out shows the prompt again
      void check();
    });
    return () => sub.remove();
  }, [check]);

  // A tapped announcement installs the over-the-air update it was about, even when a newer app
  // build is also offered (that sheet comes back on the next foreground check).
  if (native && !announced) {
    const id = `build-${native.build}`;
    const open = native.required || shouldPrompt({ available: true, id, snooze, now });
    const allowed = promptAllowed({ signedIn, pathname, required: native.required });
    return (
      <DownloadSheet
        open={open && allowed}
        update={native}
        onLater={() => setSnooze({ id, at: Date.now() })}
      />
    );
  }
  const id = downloadedUpdate?.updateId ?? availableUpdate?.updateId ?? null;
  return (
    <OverTheAirSheet
      available={isUpdateAvailable || isUpdatePending}
      pending={isUpdatePending}
      open={
        promptAllowed({ signedIn, pathname }) &&
        shouldPrompt({ available: isUpdateAvailable || isUpdatePending, id, snooze, now })
      }
      autoStart={announced}
      onLater={() => {
        setAnnounced(false);
        setSnooze({ id, at: Date.now() });
      }}
    />
  );
}

function Lead({ icon, children }: { icon: "sparkles" | "download"; children: string }): ReactNode {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", gap: space(4), alignItems: "flex-start" }}>
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: radius.control,
          backgroundColor: c.accentSoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Ionicons name={icon} size={20} color={c.accentText} />
      </View>
      <T tone="muted" style={{ flex: 1 }}>
        {children}
      </T>
    </View>
  );
}

function OverTheAirSheet({
  available,
  pending,
  open,
  autoStart,
  onLater,
}: {
  available: boolean;
  pending: boolean;
  open: boolean;
  /** Start downloading at once (an "app updated" notification was tapped). */
  autoStart: boolean;
  onLater: () => void;
}): ReactNode {
  const c = useColors();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Progress of fetchUpdateAsync's download; once the update is on the phone, it restarts.
  const { isDownloading, downloadProgress } = Updates.useUpdates();
  const progress = overTheAirProgress({
    updating,
    pending,
    downloading: isDownloading,
    progress: downloadProgress,
  });

  const update = async (): Promise<void> => {
    haptic.tap();
    setUpdating(true);
    setError(null);
    try {
      if (!pending) await Updates.fetchUpdateAsync();
      await Updates.reloadAsync({ reloadScreenOptions: { backgroundColor: c.page, fade: true } });
    } catch {
      setUpdating(false);
      setError("Couldn't download the update. Check your connection and try again.");
    }
  };

  // Once per tap: a failed download shows its error and waits for "Update now" again.
  const started = useRef(false);
  useEffect(() => {
    if (!autoStart) {
      started.current = false;
      return;
    }
    if (started.current) return;
    started.current = true;
    void update();
    // update() reads the latest state when it runs; the tap is what starts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  return (
    <Sheet
      open={(available && open) || updating || (autoStart && error !== null)}
      onClose={() => (updating ? undefined : onLater())}
      title="Update available"
    >
      <Lead icon="sparkles">
        A new version of Lumiback is ready. Updating takes a few seconds, and you stay signed in.
      </Lead>
      {progress.bar ? <Progress percent={progress.percent} /> : null}
      <FormError message={error} />
      <View style={{ gap: space(2) }}>
        <Button
          label="Update now"
          busy={updating}
          busyLabel={progress.label}
          onPress={() => void update()}
        />
        {updating ? null : <Button label="Remind me later" variant="secondary" onPress={onLater} />}
      </View>
    </Sheet>
  );
}

function DownloadSheet({
  open,
  update,
  onLater,
}: {
  open: boolean;
  update: NativeUpdate;
  onLater: () => void;
}): ReactNode {
  const [error, setError] = useState<string | null>(null);
  const apk = useSyncExternalStore(subscribeApk, apkState);
  const mine = apk.kind !== "idle" && apk.build === update.build ? apk : null;
  const selfUpdate = canSelfUpdate(update);

  // A required build can't be put off, so a student who is out gets the hostel office number
  // from the trip Today kept offline (the server no longer answers this build). Read afresh each
  // time the sheet opens, so a copy that went stale or was cleared drops the number.
  const [phone, setPhone] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !update.required) return;
    let live = true;
    void loadTodayCache().then((cache) => {
      if (live) setPhone(requiredSheetPhone(cache, Date.now()));
    });
    return () => {
      live = false;
    };
  }, [open, update.required]);

  // The browser route: older Android quirks, or the in-app download failed.
  const openInBrowser = (): void => {
    haptic.tap();
    setError(null);
    Linking.openURL(update.url).catch(() =>
      setError("Couldn't open the download. Try again, or ask the hostel office for the link."),
    );
  };
  const start = (): void => {
    haptic.tap();
    setError(null);
    void downloadAndInstall(update);
  };

  const checking = mine?.kind === "checking";
  const downloading = mine?.kind === "downloading" || checking;
  const percent =
    mine?.kind === "downloading" && mine.progress !== null ? Math.round(mine.progress * 100) : null;
  const busyLabel = checking
    ? "Checking the download…"
    : percent === null
      ? "Downloading…"
      : `Downloading… ${percent}%`;

  return (
    <Sheet
      open={open}
      // A required build can't be put off: the sheet stays until the new app is installed.
      // Closing it while downloading is fine: the download carries on, the installer opens after.
      onClose={update.required ? () => undefined : onLater}
      title={update.required ? "Please update Lumiback" : "New app version"}
    >
      <Lead icon="download">
        {[
          update.required
            ? "This version of the app has stopped working with Lumiback. Update to carry on."
            : "A new version of the Lumiback app is ready.",
          update.notes,
          selfUpdate
            ? `Lumiback downloads it${update.size === null ? "" : ` (${megabytes(update.size)})`}, then Android asks you to tap Install. You stay signed in and keep your history.`
            : "Install it over this one: you stay signed in and keep your history.",
        ]
          .filter(Boolean)
          .join(" ")}
      </Lead>
      {downloading ? <Progress percent={checking ? 100 : percent} /> : null}
      {mine?.kind === "ready" ? (
        <T tone="muted">
          Downloaded. If Android asks, allow Lumiback to install apps, then tap Install.
        </T>
      ) : null}
      <FormError
        message={
          mine?.kind === "failed"
            ? mine.message
            : mine?.kind === "ready" && mine.error
              ? mine.error
              : error
        }
      />
      <View style={{ gap: space(2) }}>
        {!selfUpdate ? (
          <Button label="Download" onPress={openInBrowser} />
        ) : mine?.kind === "ready" ? (
          <Button label="Install" onPress={() => void openInstaller(update)} />
        ) : (
          <Button
            label={mine?.kind === "failed" ? "Try again" : "Update"}
            busy={downloading}
            busyLabel={busyLabel}
            onPress={start}
          />
        )}
        {selfUpdate && mine?.kind === "failed" ? (
          <Button label="Download in the browser" variant="quiet" onPress={openInBrowser} />
        ) : null}
        {update.required ? null : (
          <Button
            label={downloading ? "Keep using the app" : "Remind me later"}
            variant="secondary"
            onPress={onLater}
          />
        )}
      </View>
      {update.required && phone ? (
        <View style={{ gap: space(2) }}>
          <T tone="caption">Out right now? Hostel office: {formatPhone(phone)}</T>
          <Button
            label="Call the hostel office"
            variant="secondary"
            icon="call"
            accessibilityLabel={`Call the hostel office, ${formatPhone(phone)}`}
            onPress={() => void Linking.openURL(telHref(phone)).catch(() => undefined)}
          />
        </View>
      ) : null}
    </Sheet>
  );
}

/** A thin bar for the download, with the number for screen readers. */
function Progress({ percent }: { percent: number | null }): ReactNode {
  const c = useColors();
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Downloading the update"
      accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: percent }}
      style={{ height: 8, borderRadius: radius.pill, backgroundColor: c.line, overflow: "hidden" }}
    >
      <View
        style={{
          width: `${percent ?? 15}%`,
          height: "100%",
          borderRadius: radius.pill,
          backgroundColor: c.accent,
        }}
      />
    </View>
  );
}
