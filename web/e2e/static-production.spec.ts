import { guardStaticApi } from "./helpers/staticApi";
import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";
import { openInformation } from "./helpers/header";
import { test, artifactSessionKey } from "./helpers/localArtifact";
import { expect } from "@playwright/test";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";

test("production artifact shows storage limits and uses no Service Worker", { tag: ["@static-artifact", "@local-static"] }, async ({ page, context }) => {
  const api: string[] = [];
  const blockedCloud: string[] = [];
  context.on("requestfailed", request => {
    if (request.url().includes("googleapis.com")) blockedCloud.push(request.failure()?.errorText ?? "");
  });
  await guardStaticApi(context, { unexpected: url => { api.push(url); } });
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await openInformation(page);
  const storage = page.getByRole("dialog", { name: "お知らせ", exact: true }).getByRole("region", {
    name: "保存と同期",
    exact: true,
  });
  const warning = storage.getByText(/ブラウザのデータ削除などで失われる/);
  await expect(warning).toBeVisible();
  await expect(storage).toContainText("ログインすると、");
  await expect(storage).toContainText("同期されます。");
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  expect(api).toEqual([]);
  if (process.env.VITE_DEV_SHARED_PROJECTS === "1") {
    await expect.poll(() => blockedCloud.length).toBeGreaterThan(0);
    expect(blockedCloud.every(error => error.includes("BLOCKED_BY_CLIENT"))).toBe(true);
  }
});

test("production artifact rejects a different build manifest and recovers on reload", { tag: ["@static-artifact", "@local-static"] }, async ({ page, context }) => {
  await guardStaticApi(context);
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await confirmImportedDraft(page);
  await page.getByLabel("FUEL gal", { exact: true }).fill("76");
  await expect.poll(() => page.evaluate(key =>
    JSON.parse(sessionStorage.getItem(key) ?? "null")?.working.project?.total_usable_fuel_gal, artifactSessionKey)).toBe(76);
  await context.route("**/local/manifest.json", async route => {
    const response = await route.fetch();
    const manifest = await response.json();
    // All package hashes remain internally valid: only a build binding detects this.
    await route.fulfill({ response, json: { ...manifest, version: "other-release" } });
  });
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("画面を再読み込みしてください");
  await context.unroute("**/local/manifest.json");
  await page.reload();
  await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("76");
});

test("production artifact calculates with its served real MSM feed and retains NAV LOG on acquisition failure", { tag: "@static-artifact" }, async ({ page, context, request }) => {
  const release = await (await request.get("/release.json")).json();
  const catalog = await (await request.get("/weather/msm/catalog.json")).json();
  expect(Date.parse(catalog.expires_at)).toBeGreaterThan(Date.now());
  const downloads: string[] = [];
  context.on("request", r => { if (r.url().includes("/weather/msm/")) downloads.push(r.url()); });
  await guardStaticApi(context);
  // Local origin is deliberately absent from the production TAF allowlist.
  // Exercise the configured adapter's failure isolation, without changing the remote Worker.
  await context.route(release.configuration.VITE_TAF_PROXY_URL + "*",
    route => route.fulfill({ status: 503, body: "quota fixture" }));
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await confirmImportedDraft(page);
  const departure = new Date(Date.now() + 10 * 3600_000).toISOString(); // JST, one hour ahead
  await page.getByLabel("DATE", { exact: true }).fill(departure.slice(0, 10));
  await page.getByLabel("ETD JST", { exact: true }).fill(departure.slice(11, 16));
  await page.getByLabel("気象モード").selectOption("FORECAST");

  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(`${name}出発Legの計画高度`, { exact: true }).fill(altitude!);
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect(downloads.some(url => url.endsWith(".npz"))).toBe(true);
  const navlog = await readNavLogWithoutSea(page);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({ status: 503, body: "outage" }));
  await page.evaluate(async () => {
    for (const key of await caches.keys()) if (key.startsWith("autonavlog.weather.")) await caches.delete(key);
  });
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.getByRole("alert")).toContainText("WEATHER_DISCOVERY_FAILED");
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);
});

test("production artifact API guard allows only declared same-origin NOTAM GETs", { tag: "@static-artifact" }, async ({ page, context }) => {
  const configuration = (await (await context.request.get("/release.json")).json()).configuration;
  const rejected: string[] = [];
  await guardStaticApi(context, { notamStatus: 503, unexpected: url => { rejected.push(url); } });
  await page.goto("/");
  const airport = "/api/notam/airports/RJFM.json";
  const fir = "/api/notam/fir/RJJJ.json";
  const requests = [
    [airport, "GET", configuration.VITE_NOTAM_AIRPORTS === "1"],
    [fir + "?from=2026120208&to=2026120210", "GET", configuration.VITE_NOTAM_FIR === "1"],
    [airport, "POST", false],
    [airport + "?from=1&to=2", "GET", false],
    ["/api/notam/fir/RJAA.json", "GET", false],
    ["/api/projects", "GET", false],
    [airport + "?from=2026120209&to=2026120208", "GET", configuration.VITE_NOTAM_AIRPORTS === "1", 404],
    [fir + "?from=2026120224&to=2026120301", "GET", configuration.VITE_NOTAM_FIR === "1", 404],
  ] as const;
  for (const [url, method, allowed, fixtureStatus = 503] of requests) {
    const status = await page.evaluate(async ([path, verb]) => {
      try { return (await fetch(path, { method: verb })).status; } catch { return 0; }
    }, [url, method] as const);
    expect(status, `${method} ${url}`).toBe(allowed ? fixtureStatus : 0);
  }
  expect(rejected.map(url => url.replace(new URL(url).origin, "")))
    .toEqual(requests.filter(([, , allowed]) => !allowed).map(([url]) => url));
});
