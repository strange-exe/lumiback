// Imported first by playwright.prod.config.ts, so the mode is set before playwright.config.ts
// and the specs read it. Set here rather than in the npm script: `E2E_PROD=1 playwright test`
// is POSIX shell syntax, which npm on Windows (cmd.exe) cannot run.
process.env.E2E_PROD = "1";
