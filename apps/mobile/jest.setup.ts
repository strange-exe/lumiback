// Runs in every test file before its tests.

// Also the place for why package.json's Jest config is what it is (JSON has no comments).
// maxWorkers is 50%: with Jest's default (cores - 1, 31 workers on a 32-core Windows machine),
// workers filling an empty transform cache at once sometimes fail to rename the same cache file
// (EPERM), failing up to 7 suites: 3 of 16 empty-cache full runs on 2026-12-30, against 0 of 13
// at 50%, which was also faster (22-27 s against 29-33 s). CI's 4-vCPU runner goes from 3 to 2.

// A file's first render pays for loading its whole screen: the Expo preset turns imports into
// requires on first use, so the screen, React Native's components and (with an empty transform
// cache, as on a fresh CI runner) their Babel transform all happen inside the first test, under
// its timeout. Measured on 2026-12-30: today.test.ts's first test took 4.3 s alone on an idle
// machine with an empty cache, 7.6 s in a full run with an empty cache (7 files timed out at
// Jest's default 5 s), and later tests take about 0.1 s. 20 s leaves room for a loaded machine;
// a test that really hangs still fails, only later.
jest.setTimeout(20_000);
