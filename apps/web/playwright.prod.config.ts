/**
 * The production smoke run (`npm run test:e2e:prod`): playwright.config.ts with E2E_PROD=1.
 * The import order matters: prod-mode sets the variable, then the main config reads it.
 */
import "./e2e/prod-mode";
import config from "./playwright.config";

export default config;
