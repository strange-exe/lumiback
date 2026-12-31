/**
 * The public web app: privacy notice, the join page invite links open for viewers, and the
 * address every gate QR starts with. In a file of its own, with no imports, so the incoming-link
 * check can use it without loading the API settings (config.ts re-exports it for everyone else).
 * app.json's verified intent filter names the same host; native-config.test.ts keeps them equal.
 */
export const WEB_URL = "https://lumiback.abhinesh.codes";
