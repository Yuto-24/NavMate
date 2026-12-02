import { defineConfig } from "@playwright/test";
import local from "./playwright.local.config";

// Playwright's failure aria snapshot is independent of trace/screenshot/video.
// The test also closes its source-bearing page and sanitizes errors before reporting.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

export default defineConfig(local, {
  testMatch: "notam-archive.spec.ts",
  // Archived production material is never written to trace/screenshot/video.
  outputDir: process.env.NAVMATE_NOTAM_ARCHIVE_RESULTS || "/tmp/navmate-notam-archive-empty",
  use: { ...local.use, serviceWorkers: "block", trace: "off", screenshot: "off", video: "off" },
});
