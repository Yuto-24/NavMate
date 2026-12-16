import { defineConfig } from "@playwright/test";
import local from "./playwright.local.config";
export default defineConfig(local, {
  testMatch: ["static-production.spec.ts", "local-calculation.spec.ts", "persistence.spec.ts", "platform.spec.ts", "session.spec.ts"],
  grep: /@static-artifact/,
  outputDir: "/tmp/autonavlog-static-browser",
  use: { baseURL: process.env.AUTONAVLOG_LOCAL_URL ?? "http://127.0.0.1:4121" },
});
