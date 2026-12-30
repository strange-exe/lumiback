import { readdirSync, readFileSync } from "fs";
import { join, relative, sep } from "path";

/**
 * The 8 dp grid and the type scale, checked in the source (redesign spec 2.1, 2.2; section 6,
 * new tests 2 and 3). Phase 2 has moved every screen, so these run over all of src (tests
 * aside), except what the spec keeps off the scales on purpose.
 */
const EXEMPT: Record<string, string> = {
  // The scales themselves.
  "ui/theme.ts": "defines the type steps and the grid",
  // Spec 2.1 and 2.2: LED dot geometry and the LED figures size from their own props.
  "ui/led.tsx": "LED dot geometry and figures",
  // Spec section 3: "Scan modal ... scan.tsx not touched".
  "app/scan.tsx": "the scan modal is left as it is",
  // Spec section 3: StartingScreen "unchanged"; its wordmark is spec 2.2's one fixed-size text.
  "screens/StartingScreen.tsx": "the starting board is left as it is",
};
/** Single values the spec keeps in a file that is otherwise checked. */
const ALLOWED: Record<string, string[]> = {
  // Spec section 3, Sheets: "handle and gesture unchanged", the 36 dp handle.
  "ui/sheet.tsx": ["width: 36"],
};

const src = join(__dirname, "..");

/** Every source file under src, as a path from src: no tests and no test helpers. */
function sources(dir = src): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|testing|d)\.tsx?$/.test(entry.name)) return [];
    return [relative(src, path).split(sep).join("/")];
  });
}

const CHECKED = sources().filter((path) => !(path in EXEMPT));

/** space(n) steps on the grid: 0 to 128 dp. n = 1 (4 dp) is the half step for small gaps. */
const STEPS = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32]);
/** Raw dp literals allowed for padding, margin, gap, top and bottom. */
const SPACING = new Set([0, 4, 8, 16, 24, 32, 40, 48, 64, 80, 96, 128]);
/**
 * And for heights and widths of controls: the same, plus Material's 56 (list item, FAB) and 1,
 * a divider's stroke.
 */
const SIZES = new Set([...SPACING, 56, 1]);

const read = (path: string): string => readFileSync(join(src, path), "utf8");

/** Each match of a pattern with its line number, for a readable failure (allowed values out). */
function find(path: string, pattern: RegExp): { line: number; text: string; value: string }[] {
  const out: { line: number; text: string; value: string }[] = [];
  const allowed = ALLOWED[path] ?? [];
  read(path)
    .split("\n")
    .forEach((text, i) => {
      for (const m of text.matchAll(pattern)) {
        if (!allowed.includes(m[0])) out.push({ line: i + 1, text: m[0], value: m[1]! });
      }
    });
  return out;
}

/**
 * A number literal that is the whole value (not `56 / 2`, `16 * scale`, `-x`, or a CSS `100%`
 * inside the map's HTML).
 */
const literal = (keys: string): RegExp =>
  new RegExp(`\\b(?:${keys})\\s*:\\s*(-?\\d+(?:\\.\\d+)?)(?![\\d.%]|\\s*[-+*/])`, "g");

describe("the 8 dp grid in every app file", () => {
  it("reads every source file, and its exemptions exist", () => {
    // It checks something: the screens, the kit and the office are all in it.
    expect(CHECKED.length).toBeGreaterThan(100);
    for (const path of ["ui/kit.tsx", "app/(app)/profile/index.tsx", "app/office/gates.tsx"]) {
      expect(CHECKED).toContain(path);
    }
    for (const path of [...Object.keys(EXEMPT), ...Object.keys(ALLOWED)]) {
      expect(read(path).length).toBeGreaterThan(0);
    }
    for (const [path, values] of Object.entries(ALLOWED)) {
      for (const value of values) expect(read(path)).toContain(value);
    }
  });

  it("uses only grid steps in space()", () => {
    const off = CHECKED.flatMap((path) =>
      find(path, /\bspace\((\d+(?:\.\d+)?)\)/g)
        .filter((m) => !STEPS.has(Number(m.value)))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });

  it("uses only grid values for raw padding, margin, gap, top and bottom", () => {
    const keys = "padding\\w*|margin\\w*|gap|rowGap|columnGap|top|bottom";
    const off = CHECKED.flatMap((path) =>
      find(path, literal(keys))
        .filter((m) => !SPACING.has(Math.abs(Number(m.value))))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });

  it("uses only grid values (or 56) for raw heights and widths", () => {
    const off = CHECKED.flatMap((path) =>
      find(path, literal("height|width|minHeight|minWidth"))
        .filter((m) => !SIZES.has(Number(m.value)))
        .map((m) => `${path}:${m.line} ${m.text}`),
    );
    expect(off).toEqual([]);
  });
});

describe("the type scale in every app file", () => {
  it("sets no raw font size or line height: text takes a step from theme.ts", () => {
    const off = CHECKED.flatMap((path) =>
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
    expect("height:100%".match(literal("height"))).toBeNull();
    expect("height: 3,".match(literal("height"))).toEqual(["height: 3"]);
    expect("fontSize: 15,".match(literal("fontSize"))).toEqual(["fontSize: 15"]);
  });
});
