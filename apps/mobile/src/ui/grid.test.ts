import { readFileSync } from "fs";
import { join } from "path";

/**
 * The 8 dp grid and the type scale, checked in the source (redesign spec 2.1, 2.2; section 6,
 * new tests 2 and 3). During the rollout these run over the files already moved to the grid;
 * once every screen is, they run over all of src.
 */
const TOUCHED = [
  "app/(app)/history/index.tsx",
  "app/(app)/profile/announce.tsx",
  "app/(app)/profile/appearance.tsx",
  "app/(app)/profile/contacts.tsx",
  "app/(app)/profile/delete-account.tsx",
  "app/(app)/profile/devices.tsx",
  "app/(app)/profile/help.tsx",
  "app/(app)/profile/index.tsx",
  "app/(app)/profile/notifications.tsx",
  "app/(app)/profile/outing-details.tsx",
  "app/(app)/profile/password.tsx",
  "app/(app)/profile/view-as.tsx",
  "app/(app)/profile/whats-new.tsx",
  "app/(app)/live/[id].tsx",
  "app/(app)/live/index.tsx",
  "app/(app)/today/board.tsx",
  "app/(app)/today/index.tsx",
  "app/(auth)/forgot-password.tsx",
  "app/(auth)/register.tsx",
  "app/(auth)/sign-in.tsx",
  "app/(auth)/verify.tsx",
  "app/office/[section].tsx",
  "app/office/_layout.tsx",
  "app/office/board/index.tsx",
  "app/office/board/new.tsx",
  "app/office/corrections.tsx",
  "app/office/gates.tsx",
  "app/office/hostel.tsx",
  "app/office/late.tsx",
  "app/office/rules.tsx",
  "app/office/scans.tsx",
  "app/office/student/[id].tsx",
  "app/office/students.tsx",
  "app/onboarding.tsx",
  "screens/board.tsx",
  "screens/correction-sheet.tsx",
  "screens/follow-panel.tsx",
  "screens/leave-card.tsx",
  "screens/leave-sheet.tsx",
  "screens/notification-problem.tsx",
  "screens/office/AccountSheets.tsx",
  "screens/office/BackList.tsx",
  "screens/office/Contact.tsx",
  "screens/office/EscalationCard.tsx",
  "screens/office/HelpList.tsx",
  "screens/office/HistoryList.tsx",
  "screens/office/LateNote.tsx",
  "screens/office/LeaveCard.tsx",
  "screens/office/LeaveEndSheet.tsx",
  "screens/office/LogCallSheet.tsx",
  "screens/office/NoticeSheet.tsx",
  "screens/office/OfficeHome.tsx",
  "screens/office/OutList.tsx",
  "screens/office/RequestCard.tsx",
  "screens/office/StaffBoard.tsx",
  "screens/offline-trip.tsx",
  "screens/out-office.tsx",
  "screens/outing-request.tsx",
  "screens/running-late.tsx",
  "screens/safe-return.tsx",
  "screens/share-panel.tsx",
  "screens/sign-in-hero.tsx",
  "tour/Tour.tsx",
  "ui/MockNotice.tsx",
  "ui/OutingRow.tsx",
  "ui/backdrop.tsx",
  "ui/dock.tsx",
  "ui/glass.tsx",
  "ui/kit.tsx",
  "ui/surfaces.ts",
  "ui/tab-stack.tsx",
  "ui/view-as-banner.tsx",
  "updates/ReleaseNotes.tsx",
];

/** space(n) steps on the grid: 0 to 128 dp. n = 1 (4 dp) is the half step for small gaps. */
const STEPS = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32]);
/** Raw dp literals allowed for padding, margin, gap, top and bottom. */
const SPACING = new Set([0, 4, 8, 16, 24, 32, 40, 48, 64, 80, 96, 128]);
/**
 * And for heights and widths of controls: the same, plus Material's 56 (list item, FAB) and 1,
 * a divider's stroke.
 */
const SIZES = new Set([...SPACING, 56, 1]);

const src = join(__dirname, "..");
const read = (path: string): string => readFileSync(join(src, path), "utf8");

/** Each match of a pattern with its line number, for a readable failure. */
function find(path: string, pattern: RegExp): { line: number; text: string; value: string }[] {
  const out: { line: number; text: string; value: string }[] = [];
  read(path)
    .split("\n")
    .forEach((text, i) => {
      for (const m of text.matchAll(pattern)) out.push({ line: i + 1, text: m[0], value: m[1]! });
    });
  return out;
}

/** A number literal that is the whole value (not `56 / 2`, `16 * scale` or `-x`). */
const literal = (keys: string): RegExp =>
  new RegExp(`\\b(?:${keys})\\s*:\\s*(-?\\d+(?:\\.\\d+)?)(?![\\d.]|\\s*[-+*/])`, "g");

describe("the 8 dp grid in the files moved to it", () => {
  it("lists files that exist", () => {
    for (const path of TOUCHED) expect(read(path).length).toBeGreaterThan(0);
  });

  it("uses only grid steps in space()", () => {
    const off = TOUCHED.flatMap((path) =>
      find(path, /\bspace\((\d+(?:\.\d+)?)\)/g)
        .filter((m) => !STEPS.has(Number(m.value)))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });

  it("uses only grid values for raw padding, margin, gap, top and bottom", () => {
    const keys = "padding\\w*|margin\\w*|gap|rowGap|columnGap|top|bottom";
    const off = TOUCHED.flatMap((path) =>
      find(path, literal(keys))
        .filter((m) => !SPACING.has(Math.abs(Number(m.value))))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });

  it("uses only grid values (or 56) for raw heights and widths", () => {
    const off = TOUCHED.flatMap((path) =>
      find(path, literal("height|width|minHeight|minWidth"))
        .filter((m) => !SIZES.has(Number(m.value)))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });
});

describe("the type scale in the files moved to it", () => {
  it("sets no raw font size or line height: text takes a step from theme.ts", () => {
    const off = TOUCHED.flatMap((path) =>
      find(path, literal("fontSize|lineHeight")).map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });

  it("catches what it guards (the checks above aren't passing on nothing)", () => {
    expect("padding: 20, gap: 12, minHeight: 52, fontSize: 15".match(literal("padding"))).toEqual([
      "padding: 20",
    ]);
    expect("gap: 12".match(literal("gap"))).toEqual(["gap: 12"]);
    expect("height: 56 / 2".match(literal("height"))).toBeNull();
    expect("fontSize: 15,".match(literal("fontSize"))).toEqual(["fontSize: 15"]);
  });
});
