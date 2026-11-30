import { defineConfig, devices } from "@playwright/test";
import local from "./playwright.local.config";

export default defineConfig(local, {
  testMatch: "browser-acceptance.spec.ts",
  timeout: 180_000,
  outputDir: "/tmp/autonavlog-issue122-browser",
  projects: [
    { name: "desktop-chromium", grepInvert: /@narrow/, use: { ...devices["Desktop Chrome"] } },
    { name: "desktop-webkit", grepInvert: /@narrow/, use: { ...devices["Desktop Safari"] } },
    { name: "narrow-chromium", grep: /@narrow/, use: { viewport: { width: 390, height: 844 } } },
  ],
});
