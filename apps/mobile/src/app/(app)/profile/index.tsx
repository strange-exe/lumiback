import Ionicons from "@expo/vector-icons/Ionicons";
import { Directory } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { router, useFocusEffect } from "expo-router";
import * as Updates from "expo-updates";
import { useCallback, useState, type ReactNode } from "react";
import { Alert, Linking, Text, View } from "react-native";

import { canAnnounce } from "@/lib/announce";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { isStaff, ROLE_LABEL } from "@/lib/office";
import { buildLines } from "@/lib/build-info";
import { WEB_URL } from "@/lib/config";
import { contactsLine, COPY as CONTACTS } from "@/lib/contacts";
import { allSwitchesOn, usePrefs } from "@/lib/prefs";
import { saveMyData } from "@/lib/my-data";
import { apiStatusRows, appStatusRows, type ApiStatus, type StatusRow } from "@/lib/status";
import { formatDate, formatStamp } from "@/lib/time";
import type { Contacts, Profile as ProfileData } from "@/lib/types";
import { useData } from "@/lib/use-data";
import { canViewAs, isDeveloperAsSelf, useViewAs } from "@/lib/view-as";
import { chipColours, Press, Row, Screen, Section, T } from "@/ui/kit";
import {
  appearanceSummary,
  avatarColours,
  fonts,
  radius,
  space,
  type,
  useColors,
  useIsDark,
} from "@/ui/theme";
import { CURRENT, NATIVE_BUILDS } from "@/updates/changelog";
import { showUpdatePrompt, useNativeUpdate } from "@/updates/UpdatePrompt";

export default function Profile(): ReactNode {
  const { user, signOut } = useAuth();
  const prefs = usePrefs();
  const loadProfile = useCallback(() => api<ProfileData>("/profile"), []);
  const { data: profile } = useData(loadProfile);
  const loadContacts = useCallback(() => api<Contacts>("/contacts"), []);
  const { data: contacts } = useData(loadContacts);
  const c = useColors();
  const avatar = avatarColours(c, useIsDark());
  const [signingOut, setSigningOut] = useState(false);
  const [savingData, setSavingData] = useState(false);
  const viewing = useViewAs();
  // Re-checked on focus: the student may come back from Android settings.
  const [blocked, setBlocked] = useState(false);
  useFocusEffect(
    useCallback(() => {
      void Notifications.getPermissionsAsync()
        .then((p) => setBlocked(!p.granted))
        .catch(() => undefined);
    }, []),
  );
  if (!user) return null;

  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  const icon = (name: React.ComponentProps<typeof Ionicons>["name"], color = c.accentText) => (
    <Ionicons name={name} size={22} color={color} />
  );
  const chevron = <Ionicons name="chevron-forward" size={18} color={c.muted} />;

  return (
    // Ambient light at the top of the page; each Section is an L1 pane over it.
    <Screen edges={["top"]} ambient>
      <View style={{ alignItems: "center", gap: space(4), paddingTop: space(4) }}>
        <View
          accessible={false}
          style={{
            width: 96,
            height: 96,
            borderRadius: 48,
            backgroundColor: avatar.fill,
            alignItems: "center",
            justifyContent: "center",
            boxShadow: c.shadow,
          }}
        >
          {/* The title step (31; was a 32 literal in an 88 dp circle). */}
          <Text style={{ ...type.title, color: avatar.ink }}>{initials || "?"}</Text>
        </View>
        <View style={{ alignItems: "center", gap: space(1) }}>
          <T tone="title" accessibilityRole="header" style={{ textAlign: "center" }}>
            {user.name}
          </T>
          <T tone="muted" selectable>
            {user.email}
          </T>
          <T tone="caption">
            {[
              user.role && user.role !== "student" ? ROLE_LABEL[user.role] : null,
              user.roll_no ? `Roll no. ${user.roll_no}` : null,
              `Joined ${formatDate(user.created_at)}`,
            ]
              .filter(Boolean)
              .join("  ·  ")}
          </T>
        </View>
      </View>

      {/* A student's hostel and contacts; staff run the office from Today instead. */}
      {isStaff(user.role) ? null : (
        <Section title="Outings">
          <Row
            leading={icon("home-outline")}
            title="Hostel and contacts"
            detail={
              profile
                ? [profile.hostel ?? "Hostel not chosen", profile.phone ? null : "add your number"]
                    .filter(Boolean)
                    .join(" · ")
                : undefined
            }
            trailing={chevron}
            onPress={() => router.push("/profile/outing-details")}
          />
        </Section>
      )}

      {/* Developers only (granted by a server script), also while viewing, to switch. */}
      {canViewAs(user) ? (
        <Section title="Developer">
          <Row
            leading={icon("eye-outline")}
            title="View as"
            detail={
              viewing
                ? `${ROLE_LABEL[viewing]}, read-only`
                : "See the app as another role, read-only"
            }
            trailing={chevron}
            onPress={() => router.push("/profile/view-as")}
          />
          {/* Not while viewing as a role: the server refuses it then, as the website hides it. */}
          {canAnnounce(user) ? (
            <Row
              leading={icon("megaphone-outline")}
              title="Announce an update"
              detail="Tell every phone a new version is out"
              trailing={chevron}
              onPress={() => router.push("/profile/announce")}
            />
          ) : null}
        </Section>
      ) : null}
      {isDeveloperAsSelf(user) ? <DeveloperStatus /> : null}

      <Section title="Settings">
        {/* Every role: any account can invite and be invited. No detail if the count fails. */}
        <Row
          leading={icon("people-outline")}
          title={CONTACTS.title}
          detail={contacts ? contactsLine(contacts) : undefined}
          trailing={chevron}
          onPress={() => router.push("/profile/contacts")}
        />
        <Row
          leading={icon("notifications-outline")}
          title="Notifications"
          detail={
            blocked
              ? "Blocked in Android settings"
              : allSwitchesOn(prefs, !isStaff(user.role))
                ? "All on"
                : "Some off"
          }
          trailing={chevron}
          onPress={() => router.push("/profile/notifications")}
        />
        <Row
          leading={icon("contrast-outline")}
          title="Appearance"
          detail={appearanceSummary(prefs.theme, prefs.appearance)}
          trailing={chevron}
          onPress={() => router.push("/profile/appearance")}
        />
      </Section>

      <Section title="Support">
        <Row
          leading={icon("help-circle-outline")}
          title="Help and questions"
          trailing={chevron}
          onPress={() => router.push("/profile/help")}
        />
        <Row
          leading={icon("sparkles-outline")}
          title="What's new"
          detail={`Version ${CURRENT.version}: ${CURRENT.title}`}
          trailing={chevron}
          onPress={() => router.push("/profile/whats-new")}
        />
        <Row
          leading={icon("shield-checkmark-outline")}
          title="Privacy notice"
          detail="What we collect and who can see it"
          trailing={<Ionicons name="open-outline" size={18} color={c.muted} />}
          onPress={() => void Linking.openURL(`${WEB_URL}/privacy`)}
        />
      </Section>

      <Section title="Account">
        <Row
          leading={icon("phone-portrait-outline")}
          title="Signed-in devices"
          detail="Sign out a lost phone"
          trailing={chevron}
          onPress={() => router.push("/profile/devices")}
        />
        <Row
          leading={icon("key-outline")}
          title="Change password"
          detail="Signs out your other devices"
          trailing={chevron}
          onPress={() => router.push("/profile/password")}
        />
        <Row
          leading={icon("download-outline")}
          title={savingData ? "Preparing your file…" : "Download my data"}
          detail="Save a copy of everything kept about you"
          onPress={() => {
            if (savingData) return;
            setSavingData(true);
            void saveMyData({
              pickFolder: () => Directory.pickDirectoryAsync(),
              loadExport: () => api<unknown>("/profile/export"),
            })
              .then((result) => {
                if (result.kind === "saved") {
                  Alert.alert(
                    "Saved",
                    `${result.file} is in ${result.folder || "the folder you picked"}.`,
                  );
                }
              })
              .catch((error: unknown) => {
                const message =
                  error instanceof ApiError
                    ? error.detail
                    : "The file couldn't be saved here. Try another folder, or download it from the website.";
                Alert.alert("Couldn't save your data", message, [
                  { text: "Close", style: "cancel" },
                  {
                    text: "Open website",
                    onPress: () => void Linking.openURL(`${WEB_URL}/account`),
                  },
                ]);
              })
              .finally(() => setSavingData(false));
          }}
        />
        <Row
          leading={icon("log-out-outline")}
          title={signingOut ? "Signing out…" : "Sign out"}
          onPress={() => {
            if (signingOut) return;
            setSigningOut(true);
            // signOut owns the whole sequence: it reads which share is sending before it
            // stops the service, so it can end an app share on the server too.
            void signOut().finally(() => setSigningOut(false));
          }}
        />
        <Row
          leading={icon("trash-outline", c.danger)}
          title="Delete account"
          danger
          trailing={chevron}
          onPress={() => router.push("/profile/delete-account")}
        />
      </Section>

      <VersionLine />
    </Screen>
  );
}

function Badge({ text, tone }: { text: string; tone: "accent" | "good" }): ReactNode {
  const c = useColors();
  // The kit's chip colours: an update to get is ink on the hairline fill (teal means "out").
  const [fill, color] = chipColours(c, tone);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        // Inside one control (icon and words): the 4 dp half step; a pill's 4 dp padding.
        gap: space(1),
        paddingVertical: space(1),
        paddingHorizontal: space(2),
        borderRadius: radius.pill,
        backgroundColor: fill,
      }}
    >
      <Ionicons
        name={tone === "accent" ? "arrow-down-circle" : "checkmark-circle"}
        size={16}
        color={color}
      />
      <T tone="small" style={{ color, fontFamily: fonts.semibold }}>
        {text}
      </T>
    </View>
  );
}

/**
 * Developers only: which build and update this phone runs, and the API's own report (versions
 * and the migration; GET /meta/status refuses everyone else). Loaded on focus; pull to refresh
 * isn't needed, leaving and coming back checks again.
 */
function DeveloperStatus(): ReactNode {
  const loadStatus = useCallback(() => api<ApiStatus>("/meta/status"), []);
  const { data, error } = useData(loadStatus);
  const app = appStatusRows(
    {
      version: CURRENT.version,
      runtimeVersion: Updates.runtimeVersion,
      channel: Updates.channel,
      updateId: Updates.updateId,
      createdAt: Updates.createdAt,
      isEmbeddedLaunch: Updates.isEmbeddedLaunch,
    },
    formatStamp,
  );
  return (
    <Section title="Status">
      <StatusRows rows={app} />
      {data ? (
        <StatusRows rows={apiStatusRows(data, formatStamp)} />
      ) : (
        <View
          accessibilityLiveRegion="polite"
          style={{ paddingHorizontal: space(4), paddingVertical: space(4) }}
        >
          <T tone="caption">{error ? `The API didn't answer: ${error}` : "Asking the API…"}</T>
        </View>
      )}
    </Section>
  );
}

function StatusRows({ rows }: { rows: StatusRow[] }): ReactNode {
  return (
    <View style={{ paddingHorizontal: space(4), paddingVertical: space(4), gap: space(2) }}>
      {rows.map(([label, value]) => (
        // Read as one line: "Channel, production".
        <View
          key={label}
          accessible
          accessibilityLabel={`${label}, ${value}`}
          style={{ flexDirection: "row", gap: space(4) }}
        >
          <T tone="caption" style={{ width: 96 }}>
            {label}
          </T>
          <T tone="small" selectable style={{ flex: 1, fontVariant: ["tabular-nums"] }}>
            {value}
          </T>
        </View>
      ))}
    </View>
  );
}

/** "Version 1.3.0 · 9 October 2026", whether it's the latest, and the build underneath. */
function VersionLine(): ReactNode {
  const { isUpdateAvailable, isUpdatePending, lastCheckForUpdateTimeSinceRestart } =
    Updates.useUpdates();
  const nativeUpdate = useNativeUpdate();
  const [head, detail] = buildLines(
    {
      version: CURRENT.version,
      date: CURRENT.date,
      runtimeVersion: Updates.runtimeVersion,
      updateId: Updates.updateId,
      isEmbeddedLaunch: Updates.isEmbeddedLaunch,
      builds: NATIVE_BUILDS,
    },
    formatDate,
  );
  // Either kind: an over-the-air update, or a new app build to download.
  const newer = isUpdateAvailable || isUpdatePending || nativeUpdate !== null;
  // Unknown until the update server has answered once (offline, or a development build).
  const status = !Updates.isEnabled
    ? null
    : newer
      ? "Update available"
      : lastCheckForUpdateTimeSinceRestart
        ? "Up to date"
        : null;

  return (
    <View style={{ alignItems: "center", gap: space(1) }}>
      <T tone="caption" selectable style={{ textAlign: "center" }}>
        {head}
      </T>
      {status && newer ? (
        <Press
          onPress={showUpdatePrompt}
          accessibilityLabel="Update available. Opens the update."
          style={{ minHeight: 48, justifyContent: "center" }}
        >
          <Badge text={status} tone="accent" />
        </Press>
      ) : status ? (
        <Badge text={status} tone="good" />
      ) : null}
      {detail ? (
        <T tone="caption" selectable style={{ textAlign: "center" }}>
          {detail}
        </T>
      ) : null}
    </View>
  );
}
