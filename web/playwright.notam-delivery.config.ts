import { defineConfig } from "@playwright/test";
import local from "./playwright.local.config";

export default defineConfig(local, {
  testMatch: "notam-delivery.spec.ts",
  outputDir: "/tmp/navmate-notam-delivery-test",
  use: { ...local.use, baseURL: process.env.AUTONAVLOG_LOCAL_URL ?? "http://127.0.0.1:4194" },
});
