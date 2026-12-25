import Ionicons from "@expo/vector-icons/Ionicons";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Location from "expo-location";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ActivityIndicator, Linking, ScrollView, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { consumeSafeReturn, safeReturnFor } from "@/gate/intent";
import {
  afterStaleAnswer,
  answersAfter,
  blockedTapCopy,
  checkoutNotice,
  confirmCopy,
  doneCopy,
  gateCode,
  phaseForNewLink,
  refusal,
  rescanPrompt,
  scanBody,
  scanQuestion,
  startPhase,
  toFix,
  type Fix,
  type ScanIntent,
  type ScanPurpose,
} from "@/gate/scan";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { wakeServer } from "@/lib/wake-server";
import { formatStamp, formatTime } from "@/lib/time";
import type { GateScanned, Outing } from "@/lib/types";
import { openLocationSettings, settingsLabel } from "@/location/settings";
import { locationOn, stopOutingShare } from "@/location/task";
import { allowNotifications } from "@/notify/notify";
import { sendForOuting } from "@/screens/safe-return";
import { haptic } from "@/ui/haptics";
import { Illustration } from "@/ui/illustration";
import { Button, Press } from "@/ui/kit";
import { radius, space, type, useColors } from "@/ui/theme";
import { TouchGuard } from "../../modules/touch-guard";

type Phase =
  | { kind: "camera" }
  /** A code that came with the screen (a link): nothing happens until the student confirms. */
  | { kind: "confirm"; qr: string }
  | { kind: "checking"; step: "location" | "server" }
  | { kind: "done"; result: GateScanned; notice: string | null }
  /** An outing from an earlier day was never closed: coming back in, or going out now? */
  | { kind: "stale"; qr: string; fix: Fix; readAt: number; message: string }
  /** Tapping out on one of an approved home leave's days: leaving for home, or a short trip? */
  | { kind: "leave"; qr: string; fix: Fix; readAt: number; message: string }
  | {
      kind: "refused";
      message: string;
      retry: boolean;
      fallback: boolean;
      /** The settings that fix it: location permission, or the phone's location switch. */
      settings?: SettingsFix;
    };

type SettingsFix = "denied" | "servicesOff";

const LOCATION_TIMEOUT_MS = 20_000;

class NoFix extends Error {
  constructor(
    message: string,
    readonly settings: SettingsFix | null = null,
  ) {
    super(message);
  }
}

/**
 * Out of the scanner. Opened from a link while the app wasn't running, it is the only screen
 * in the stack, so going back would do nothing: open Today instead.
 */
/** Keeps or drops the student's kept answers for this event (answersAfter decides). */
function settleAnswers(
  intent: RefObject<ScanIntent | null>,
  purpose: RefObject<ScanPurpose | null>,
  event: Parameters<typeof answersAfter>[0],
  shown: Parameters<typeof answersAfter>[1] = { kind: "camera" },
): void {
  if (answersAfter(event, shown) === "keep") return;
  intent.current = null;
  purpose.current = null;
}

function leaveScanner(): void {
  if (router.canGoBack()) router.back();
  else router.replace("/today");
}

/** A fresh, precise fix: the server checks it against the gate. Never a cached position. */
async function freshFix(): Promise<Fix> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) {
    throw new NoFix(
      "Lumiback needs your location for a moment to check you're at the gate.",
      permission.canAskAgain ? null : "denied",
    );
  }
  // Location switched off: Android's own "turn on location" prompt first; if the student
  // declines, the refusal offers the location settings.
  if (!(await locationOn())) {
    throw new NoFix(
      "Your phone's location is switched off. Turn it on, then scan again.",
      "servicesOff",
    );
  }
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new NoFix("Couldn't get your location. Step into the open and scan again.")),
      LOCATION_TIMEOUT_MS,
    ),
  );
  const ask = async (): Promise<Location.LocationObject> => {
    try {
      // Android may first offer Google's "Location Accuracy" (Wi-Fi assisted, faster indoors).
      return await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    } catch {
      // Declining it rejects the request; plain GPS is still enough for a gate check.
      return Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
        mayShowUserSettingsDialog: false,
      });
    }
  };
  return toFix(await Promise.race([ask(), timeout]));
}

/**
 * Tap out or back in at a gate: scan the kiosk's code, then the server checks the code is current,
 * the phone is at that gate, and the hostel's outing rules allow it. Also opened as
 * lumiback://scan?qr=... with a code already read: that one waits for the student to confirm.
 */
export default function Scan(): ReactNode {
  const { status } = useAuth();
  const c = useColors();
  const params = useLocalSearchParams<{ qr?: string; intent?: string }>();
  const linked = params.qr;
  // Today's "Let my emergency contact follow until I'm back" was ticked: Today armed an
  // in-memory intent and passed its id. Any other parameter (safe=1 included) is ignored, and a
  // code that came by link never asks for safe return. Read once, when the screen opens.
  const [safeReturn, setSafeReturn] = useState(() => !linked && safeReturnFor(params));
  useEffect(() => {
    consumeSafeReturn(params.intent);
  }, [params.intent]);
  const [permission, requestPermission] = useCameraPermissions();
  // A code handed over by a link skips the camera and waits on a confirm step.
  const [phase, setPhase] = useState<Phase>(() => startPhase(linked));
  // Out on a trip? Then a scan taps in, and the fallback is "I'm back", not logging a trip.
  // Unknown (loading, offline) is null: the confirm step stays neutral, and the fallback reads
  // as at the hostel (Today shows the right card either way).
  const [out, setOut] = useState<boolean | null>(null);
  // Start waking a sleeping server while the student points the camera (at most once a minute,
  // shared with the app coming to the foreground).
  useEffect(() => {
    wakeServer();
  }, []);
  useEffect(() => {
    if (status !== "signedIn") return;
    let alive = true;
    void api<Outing | null>("/outings/current")
      .then((o) => {
        if (alive) setOut(o !== null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [status]);
  const [notGate, setNotGate] = useState(false);
  // The camera reports the same code many times a second: handle one at a time.
  const busy = useRef(false);
  const lastIgnored = useRef<string | null>(null);
  const insets = useSafeAreaInsets();

  // The student's answers to the stale-outing and home leave questions, kept for a fresh scan if
  // the code ran out while they read it. Both can be needed: the stale question comes first,
  // then (going out) the leave one, and the second resend carries both. Cleared once a scan
  // goes through, and whenever the next scan isn't the one they answered for (answersAfter).
  const intent = useRef<ScanIntent | null>(null);
  const purpose = useRef<ScanPurpose | null>(null);

  // A new link can arrive while this screen is open (expo-router keeps it and swaps the params):
  // that code gets its own confirm step, with safe return off, instead of an endless spinner.
  const shownLink = useRef(linked);
  useEffect(() => {
    const previous = shownLink.current;
    if (previous === linked) return;
    shownLink.current = linked;
    const next = phaseForNewLink(previous, linked, phase.kind);
    if (!next) return;
    busy.current = false;
    lastIgnored.current = null;
    settleAnswers(intent, purpose, "newLink"); // asked again for the new code
    setNotGate(false);
    setSafeReturn(next.safeReturn);
    setPhase(next.phase);
  }, [linked, phase.kind]);

  const send = useCallback(
    async (qr: string, fix: Fix, readAt: number): Promise<void> => {
      setPhase({ kind: "checking", step: "server" });
      let result: GateScanned;
      try {
        result = await api<GateScanned>("/gates/scan", {
          method: "POST",
          body: scanBody(qr, fix, safeReturn, intent.current, purpose.current),
        });
      } catch (e) {
        const question = e instanceof ApiError ? scanQuestion(e) : null;
        if (question) {
          haptic.tap();
          setPhase({ kind: question.kind, qr, fix, readAt, message: question.message });
          return;
        }
        settleAnswers(intent, purpose, "refused"); // the next scan asks again
        haptic.warning();
        setPhase(
          e instanceof ApiError
            ? refusal(e.status, e.detail)
            : refusal(500, "Something went wrong. Scan again."),
        );
        return;
      }
      settleAnswers(intent, purpose, "scanned");
      haptic.success();
      const sessionId = result.outing.safe_return_session_id;
      let notice: string | null = null;
      if (result.direction === "out") {
        void allowNotifications().catch(() => false); // reminders
        // Ticked: send location for the share the check-out started, like a manual share.
        const started = safeReturn && sessionId ? await sendForOuting(sessionId) : null;
        notice = checkoutNotice(safeReturn, result.outing, started);
      } else {
        // Back in: the server ended the safe-return share; stop this phone sending for it.
        await stopOutingShare(sessionId).catch(() => undefined);
      }
      setPhase({ kind: "done", result, notice });
    },
    [safeReturn],
  );

  /** Location, then the server. Every state change here comes after an await. */
  const check = useCallback(
    async (qr: string): Promise<void> => {
      const readAt = Date.now();
      try {
        await send(qr, await freshFix(), readAt);
      } catch (e) {
        settleAnswers(intent, purpose, "noFix"); // the next scan asks again
        haptic.warning();
        setPhase({
          kind: "refused",
          message: e instanceof NoFix ? e.message : "Couldn't get your location. Scan again.",
          retry: true,
          fallback: true, // a phone/GPS problem, not the rules
          settings: (e instanceof NoFix && e.settings) || undefined,
        });
      }
    },
    [send],
  );

  const onScanned = (scanned: string): void => {
    if (busy.current) return;
    const qr = gateCode(scanned);
    if (!qr) {
      if (lastIgnored.current !== scanned) {
        lastIgnored.current = scanned;
        haptic.warning();
        setNotGate(true);
      }
      return;
    }
    busy.current = true;
    setNotGate(false);
    haptic.tap();
    setPhase({ kind: "checking", step: "location" });
    void check(qr);
  };

  /** The student tapped the confirm step's button for a linked code: only now is it checked. */
  const confirmLinked = (qr: string): void => {
    if (busy.current || status !== "signedIn") return;
    busy.current = true;
    haptic.tap();
    setPhase({ kind: "checking", step: "location" });
    void check(qr);
  };

  /** Coming back in, or going out now: resend the same scan with the answer while its code is
   * still good, else ask for a fresh scan (the answer goes with it). */
  const answerStale = (answer: ScanIntent): void => {
    if (phase.kind !== "stale") return;
    intent.current = answer;
    resendOrRescan(answer);
  };

  /** Leaving for home, or a short trip: the same way as the stale question (an earlier stale
   * answer stays and goes with it). */
  const answerLeave = (answer: ScanPurpose): void => {
    if (phase.kind !== "leave") return;
    purpose.current = answer;
    resendOrRescan(answer);
  };

  const resendOrRescan = (answer: ScanIntent | ScanPurpose): void => {
    if (phase.kind !== "stale" && phase.kind !== "leave") return;
    haptic.tap();
    if (afterStaleAnswer(phase.readAt, Date.now()) === "resend") {
      void send(phase.qr, phase.fix, phase.readAt);
      return;
    }
    setPhase(rescanPrompt(answer)); // the one phase whose Scan again keeps the answers
  };

  const leave = leaveScanner;

  const scanAgain = (): void => {
    busy.current = false;
    lastIgnored.current = null;
    settleAnswers(intent, purpose, "scanAgain", phase);
    if (linked) router.setParams({ qr: undefined });
    setPhase({ kind: "camera" });
  };

  if (status === "signedOut") return <Redirect href="/sign-in" />;
  const cameraOn = phase.kind === "camera" && Boolean(permission?.granted) && !linked;

  return (
    <View style={{ flex: 1, backgroundColor: c.hero }}>
      {/* Always a dark screen, whatever the app's theme: light status bar icons. */}
      <StatusBar style="light" />
      {cameraOn ? (
        <CameraView
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={(result) => onScanned(result.data)}
        />
      ) : null}
      <SafeAreaView style={{ flex: 1 }} edges={["bottom"]}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: space(3),
            paddingHorizontal: space(4),
            paddingTop: insets.top + space(2),
            paddingBottom: space(3),
            // Over a live camera the title and status bar need their own backdrop to stay legible.
            backgroundColor: cameraOn ? "rgba(11, 12, 16, 0.6)" : "transparent",
          }}
        >
          {/* Shrinks (and wraps) at a large font setting so Close keeps its room on screen. */}
          <Text
            style={[type.headline, { flexShrink: 1, color: c.onHero }]}
            accessibilityRole="header"
          >
            {phase.kind === "done" ||
            phase.kind === "confirm" ||
            phase.kind === "stale" ||
            phase.kind === "leave"
              ? "Gate"
              : "Scan the gate screen"}
          </Text>
          <Press
            onPress={leaveScanner}
            accessibilityLabel="Close"
            // A 44 dp circle; the touch area is 48 dp.
            hitSlop={2}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "rgba(11, 12, 16, 0.55)",
            }}
          >
            <Ionicons name="close" size={24} color={c.onHero} />
          </Press>
        </View>
        <Body
          phase={phase}
          permission={permission}
          requestPermission={requestPermission}
          notGate={notGate}
          linked={Boolean(linked)}
          out={out}
          ready={status === "signedIn"}
          onScanAgain={scanAgain}
          onConfirm={confirmLinked}
          onCancel={leave}
          onStaleAnswer={answerStale}
          onLeaveAnswer={answerLeave}
        />
      </SafeAreaView>
    </View>
  );
}

function Body({
  phase,
  permission,
  requestPermission,
  notGate,
  linked,
  out: knownOut,
  ready,
  onScanAgain,
  onConfirm,
  onCancel,
  onStaleAnswer,
  onLeaveAnswer,
}: {
  phase: Phase;
  permission: ReturnType<typeof useCameraPermissions>[0];
  requestPermission: ReturnType<typeof useCameraPermissions>[1];
  notGate: boolean;
  linked: boolean;
  out: boolean | null;
  /** Signed in, so a confirmed code can be checked. */
  ready: boolean;
  onScanAgain: () => void;
  onConfirm: (qr: string) => void;
  onCancel: () => void;
  onStaleAnswer: (answer: ScanIntent) => void;
  onLeaveAnswer: (answer: ScanPurpose) => void;
}): ReactNode {
  const c = useColors();
  const out = knownOut === true;
  switch (phase.kind) {
    case "confirm": {
      const copy = confirmCopy(knownOut);
      return (
        <Panel art>
          <Title>{copy.title}</Title>
          <Detail>{copy.detail}</Detail>
          <GuardedConfirm label={copy.action} busy={!ready} onPress={() => onConfirm(phase.qr)} />
          <Button
            label="Cancel"
            variant="onHeroOutline"
            accessibilityLabel="Cancel, don't use this gate code"
            onPress={onCancel}
          />
        </Panel>
      );
    }
    case "camera":
      if (linked) return <Working label="Checking the code…" />;
      if (!permission) return <Working label="Starting the camera…" />;
      if (!permission.granted) {
        return (
          <Panel art>
            <Title>Scan the code at the gate</Title>
            <Detail>
              Lumiback uses the camera only while this screen is open, to read the gate&apos;s QR
              code. Nothing is recorded.
            </Detail>
            {permission.canAskAgain ? (
              <Button
                label="Allow camera"
                variant="onHero"
                onPress={() => void requestPermission()}
              />
            ) : (
              <Button
                label="Open settings"
                variant="onHero"
                onPress={() => void Linking.openSettings()}
              />
            )}
            <CantScan out={out} />
          </Panel>
        );
      }
      return <Viewfinder notGate={notGate} />;
    case "checking":
      return (
        <Working
          label={
            phase.step === "location" ? "Checking you're at the gate…" : "Talking to Lumiback…"
          }
        />
      );
    case "refused":
      return (
        <Panel>
          <Ionicons name="alert-circle" size={44} color={c.heroDanger} />
          <Title>That didn&apos;t go through</Title>
          <Detail>{phase.message}</Detail>
          {phase.settings ? (
            <Button
              label={settingsLabel(phase.settings)}
              variant="onHero"
              onPress={() => void openLocationSettings(phase.settings ?? "denied")}
            />
          ) : null}
          {phase.retry ? (
            <Button label="Scan again" variant="onHero" onPress={onScanAgain} />
          ) : (
            <Button label="Done" variant="onHero" onPress={leaveScanner} />
          )}
          {/* Tapping in has no rules to get round, so "I'm back" is always a fair way out. */}
          {phase.retry && (phase.fallback || out) ? <CantScan out={out} /> : null}
        </Panel>
      );
    case "done":
      return <Done result={phase.result} notice={phase.notice} />;
    case "stale":
      return (
        <Panel art>
          <Title>Your last outing is still open</Title>
          <Detail>{phase.message}</Detail>
          <Button
            label="I'm coming back in"
            variant="onHero"
            accessibilityLabel="I'm coming back in: close my open outing now"
            onPress={() => onStaleAnswer("in")}
          />
          <Button
            label="I'm going out now"
            variant="onHeroOutline"
            accessibilityLabel="I'm going out now: start a new outing"
            onPress={() => onStaleAnswer("out")}
          />
          <Detail>
            Going out marks your last return as not recorded. You can ask the hostel office to fix
            its time from History.
          </Detail>
        </Panel>
      );
    case "leave":
      return (
        <Panel art>
          <Title>Home leave or a short trip?</Title>
          <Detail>{phase.message}</Detail>
          <Button
            label="Leaving for home"
            variant="onHero"
            accessibilityLabel="Leaving for home: start my home leave now"
            onPress={() => onLeaveAnswer("leave")}
          />
          <Button
            label="Short trip"
            variant="onHeroOutline"
            accessibilityLabel="Short trip: an ordinary outing, my home leave stays booked"
            onPress={() => onLeaveAnswer("trip")}
          />
          <Detail>
            A short trip follows today&apos;s outing rules, and your home leave stays booked.
          </Detail>
        </Panel>
      );
  }
}

function Viewfinder({ notGate }: { notGate: boolean }): ReactNode {
  const c = useColors();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space(6) }}>
      <View
        accessibilityLabel="Camera viewfinder"
        style={{
          width: 250,
          height: 250,
          borderRadius: 28,
          borderWidth: 3,
          borderColor: c.onHero,
          borderCurve: "continuous",
        }}
      />
      <View
        style={{
          marginHorizontal: space(6),
          paddingVertical: space(3),
          paddingHorizontal: space(4),
          borderRadius: radius.control,
          backgroundColor: "rgba(11, 12, 16, 0.7)",
          gap: space(1),
        }}
      >
        <Text
          accessibilityLiveRegion="polite"
          style={[type.label, { color: notGate ? c.heroDanger : c.onHero, textAlign: "center" }]}
        >
          {notGate ? "That's not a Lumiback gate code" : "Point at the code on the gate's screen"}
        </Text>
        <Text style={[type.caption, { color: c.heroMuted, textAlign: "center" }]}>
          Your location is checked once, when the code is read.
        </Text>
      </View>
    </View>
  );
}

function Done({ result, notice }: { result: GateScanned; notice: string | null }): ReactNode {
  const c = useColors();
  const out = result.direction === "out";
  const copy = doneCopy(result, { time: formatTime, stamp: formatStamp });
  return (
    <Panel>
      <View
        style={{
          width: 72,
          height: 72,
          borderRadius: 36,
          backgroundColor: c.good,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Ionicons name="checkmark" size={44} color={c.hero} />
      </View>
      <Title>{copy.title}</Title>
      <Detail>{copy.detail}</Detail>
      {out && result.outing.safe_return_session_id && !notice ? (
        <Detail>Your emergency contact can follow you until you&apos;re back.</Detail>
      ) : null}
      {notice ? (
        <Text
          accessibilityRole="alert"
          style={[type.body, { color: c.onHero, textAlign: "center" }]}
        >
          {notice}
        </Text>
      ) : null}
      <Button label="Done" variant="onHero" onPress={leaveScanner} />
    </Panel>
  );
}

/**
 * The linked code's confirm button, behind the native touch guard: while another app draws over
 * Lumiback, Android's tap is refused and the student is told why, instead of a hidden overlay
 * steering them into tapping in or out.
 */
function GuardedConfirm({
  label,
  busy,
  onPress,
}: {
  label: string;
  busy: boolean;
  onPress: () => void;
}): ReactNode {
  const c = useColors();
  const [blocked, setBlocked] = useState(false);
  return (
    <View style={{ gap: space(3) }}>
      <TouchGuard
        onBlockedTouch={() => {
          haptic.warning();
          setBlocked(true);
        }}
      >
        <Button
          label={label}
          variant="onHero"
          busy={busy}
          onPress={() => {
            setBlocked(false);
            onPress();
          }}
        />
      </TouchGuard>
      {blocked ? (
        <Text accessibilityRole="alert" style={[type.body, { color: c.onHero }]}>
          {blockedTapCopy}
        </Text>
      ) : null}
    </View>
  );
}

/** The way round a scan that can't work: log the trip, or (when out) tap I'm back on Today. */
function CantScan({ out }: { out: boolean }): ReactNode {
  const c = useColors();
  return (
    <Press
      onPress={() =>
        out
          ? router.replace("/today")
          : router.replace({
              pathname: "/today",
              params: { action: "log", at: String(Date.now()) },
            })
      }
      accessibilityLabel={
        out ? "Go to Today to tap I'm back without scanning" : "Log a trip without scanning"
      }
      style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}
    >
      <Text style={[type.label, { color: c.heroAccent }]}>
        {out ? "Can't scan? Tap I'm back instead" : "Can't scan? Log a trip instead"}
      </Text>
    </Press>
  );
}

function Working({ label }: { label: string }): ReactNode {
  const c = useColors();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space(4) }}>
      <ActivityIndicator size="large" color={c.onHero} />
      <Text accessibilityLiveRegion="polite" style={[type.label, { color: c.onHero }]}>
        {label}
      </Text>
    </View>
  );
}

/**
 * A phase's art, text and buttons. It scrolls: with a larger display or font size the content can
 * be taller than the screen, and a fixed panel clipped it at both ends. Centred when it fits.
 */
function Panel({ children, art = false }: { children: ReactNode; art?: boolean }): ReactNode {
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        paddingHorizontal: space(6),
        paddingVertical: space(2),
        gap: space(4),
      }}
      contentInsetAdjustmentBehavior="automatic"
      persistentScrollbar
    >
      {art ? (
        <View importantForAccessibility="no-hide-descendants" style={{ alignItems: "center" }}>
          <Illustration name="gate" size={160} variant="hero" />
        </View>
      ) : null}
      {children}
    </ScrollView>
  );
}

function Title({ children }: { children: ReactNode }): ReactNode {
  const c = useColors();
  return (
    <Text style={[type.title, { color: c.onHero }]} accessibilityRole="header">
      {children}
    </Text>
  );
}

function Detail({ children }: { children: ReactNode }): ReactNode {
  const c = useColors();
  return <Text style={[type.body, { color: c.heroMuted }]}>{children}</Text>;
}
