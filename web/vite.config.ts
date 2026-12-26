import { defineConfig, loadEnv } from "vite";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import react from "@vitejs/plugin-react";
// @ts-expect-error Build-only JavaScript module, never part of the browser bundle.
import { localUnreleased } from "./scripts/unreleased-notes.mjs";
// @ts-expect-error Browser-independent fixture middleware only used by this Vite config.
import { notamAirportReview, notamDeliveryPreview } from "./scripts/notam-delivery-preview.mjs";

export default defineConfig(async ({ mode }) => {
  const local = loadEnv(mode, ".").VITE_CALCULATION_MODE === "local";
  const manifest = local ? readFileSync("public-local/local/manifest.json") : undefined;
  const metadata = manifest && JSON.parse(manifest.toString());
  if (metadata) {
    const version = readFileSync("../VERSION", "utf8").trim();
    const pyodide = JSON.parse(readFileSync("package.json", "utf8")).dependencies.pyodide;
    if (metadata.version !== version || metadata.pyodideVersion !== pyodide || !metadata.mapAirports?.length) {
      throw new Error("Local assets are stale; run npm run prepare:local");
    }
  }
  const testPyodide = local && existsSync("public-local/test-pyodide/pyodide-lock.json");
  return {
    // Migration tests start Legacy alongside Local. Its optimizer would replace Local's Pyodide bundle.
    cacheDir: testPyodide ? "node_modules/.vite/test-pyodide" : undefined,
    // The worker first imports Pyodide during sign-in setup. Avoid a cold Vite reload then.
    optimizeDeps: testPyodide ? { include: ["pyodide"] } : undefined,
    define: {
      __LOCAL_UNRELEASED__: JSON.stringify(process.env.NAVMATE_LOCAL_DOCKER === "1"
        ? await localUnreleased("..") : null),
      __LOCAL_MANIFEST_SHA256__: JSON.stringify(manifest ? createHash("sha256").update(manifest).digest("hex") : ""),
      __MAP_AIRPORTS__: JSON.stringify(metadata?.mapAirports ?? []),
      "import.meta.env.TEST_PYODIDE": testPyodide,
      __PYODIDE_VERSION__: JSON.stringify(metadata?.pyodideVersion ?? ""),
    },
    plugins: [react(), ...(mode === "notam-delivery-preview" ? [notamDeliveryPreview()] : []),
      ...(mode === "notam-airport-review" ? [notamAirportReview(process.env.NAVMATE_NOTAM_REVIEW_DIR)] : [])],
    publicDir: local ? "public-local" : "public",
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: false,
    },
    server: {
      port: 5173,
      strictPort: true,
      ...(mode === "notam-airport-review" ? { cors: false } : {}),
      proxy: {
        "/api": "http://127.0.0.1:8000",
        "/healthz": "http://127.0.0.1:8000",
      },
    },
  };
});
