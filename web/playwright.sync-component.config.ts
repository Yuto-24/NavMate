import { defineConfig } from "@playwright/test";
import sync from "./playwright.sync.config";

// Real browser/dialog behavior, without the SDK, emulator or Python calculator.
export default defineConfig(sync, {
  testMatch: "sync-component.spec.ts",
  // The readiness helper only uses navigation and DOM APIs. Exercise each engine once.
  projects: sync.projects!.map(project => project.name === "iphone-webkit"
    ? { ...project, grepInvert: /@readiness/ }
    : project),
  outputDir: "/tmp/autonavlog-sync-component-browser",
});
