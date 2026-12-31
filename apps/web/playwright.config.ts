import { defineConfig } from "@playwright/test";

export const STUDENT_STATE = "e2e/.auth/student.json";
/** The second seeded student's session (e2e/helpers.ts STUDENT_TWO). */
export const STUDENT_TWO_STATE = "e2e/.auth/student-two.json";
export const ADMIN_STATE = "e2e/.auth/admin.json";
export const WARDEN_STATE = "e2e/.auth/warden.json";
export const HEAD_WARDEN_STATE = "e2e/.auth/head-warden.json";
export const DEVELOPER_STATE = "e2e/.auth/developer.json";

/**
 * End-to-end and design checks against the real stack:
 *   - FastAPI on :8100 using the LOCAL test database (backend/scripts/e2e_server.py),
 *     started fresh for every run so data and rate limits never leak between runs
 *   - Next.js on :3000
 * The student and the admin each sign in once (setup project); tests reuse that session, as a real browser would,
 * instead of logging in dozens of times (which the backend would rightly rate-limit).
 */

/**
 * E2E_PROD=1 (`npm run test:e2e:prod`) serves the built app with `next start` instead of the dev
 * server, to load in a browser what a deploy serves: the production CSP and Secure cookies. A
 * production build has no fault injection (src/lib/test-faults.ts), so this run is only the
 * specs that never ask for a fault. Build first, with BACKEND_URL set. The script sets the
 * variable through playwright.prod.config.ts, not the shell, so it also runs on Windows.
 */
const PROD = process.env.E2E_PROD === "1";
// Anchored at the path separator: a bare "pages" would also match people-pages.spec.ts.
const PROD_SPECS = /[\\/](pages|flow|share)\.spec\.ts$/;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  // One retry on CI only, so a single timing flake does not cost a whole run. The github reporter
  // marks a test that passed on its retry as flaky: each one is a bug to fix, not noise. Keep it
  // at one: a retried test signs in or checks out again, and both are rate limited per run
  // (see signIn in e2e/helpers.ts).
  retries: process.env.CI ? 1 : 0,
  // On CI each finished test prints the run's progress ("[ 37/159  23%] ok ...",
  // e2e/progress-reporter.ts), and the github reporter files each failure's error as a check
  // annotation, readable from the run page (and the API) without downloading the artifact.
  reporter: process.env.CI ? [["./e2e/progress-reporter.ts"], ["github"]] : [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "e2e",
      dependencies: ["setup"],
      testIgnore: /auth\.setup\.ts/,
      ...(PROD ? { testMatch: PROD_SPECS } : {}),
      timeout: 60_000,
      use: { storageState: STUDENT_STATE },
    },
  ],
  webServer: [
    {
      // E2E_DEMO=1 adds a busy sample hostel (for e2e/office.spec.ts screenshots).
      command: `uv run python scripts/e2e_server.py --reset --seed${process.env.E2E_DEMO ? " --demo" : ""}`,
      cwd: "../../backend",
      url: "http://127.0.0.1:8100/health",
      reuseExistingServer: false,
      timeout: 120_000,
      // uvicorn's access log goes to stdout, which Playwright drops by default. On CI it is the
      // only record of which API calls (a tab-close stop, say) reached the backend.
      stdout: process.env.CI ? "pipe" : "ignore",
    },
    {
      command: PROD ? "npm run start -- --port 3000" : "npm run dev -- --port 3000",
      url: "http://localhost:3000",
      // A server already on :3000 is usually `npm run dev` pointed at the dev API and its
      // database, without E2E_FAULTS: reusing it would run the suite against the wrong data.
      // So the run fails on a busy port unless you opt in with E2E_REUSE_WEB=1, for a server
      // you started yourself with BACKEND_URL=http://127.0.0.1:8100 and E2E_FAULTS=1.
      reuseExistingServer: process.env.E2E_REUSE_WEB === "1",
      timeout: 120_000,
      // E2E_FAULTS=1: tests may make the server's own API calls fail (src/lib/test-faults.ts).
      // The built app would ignore it, so the production run does not set it.
      env: PROD
        ? { BACKEND_URL: "http://127.0.0.1:8100" }
        : { BACKEND_URL: "http://127.0.0.1:8100", E2E_FAULTS: "1" },
    },
  ],
});
