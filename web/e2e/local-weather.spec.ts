import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";
import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { observeCalculationProgress } from "./helpers/calculationProgress";
import { expectPlanningLayout } from "./helpers/planningLayout";
import { openProjectMenu } from "./helpers/header";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compare } from "./helpers/compare";
import { calculationCoreGolden } from "./helpers/localGolden";

const fixture = resolve("../tests/fixtures/msm-portable");
const frozen = JSON.parse(readFileSync(resolve(fixture, "catalog.json"), "utf8"));
const catalogOutageMessage =
  "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。（エラーコード: WEATHER_DISCOVERY_FAILED）";
const reference = () => JSON.parse(execFileSync(
  process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
  [resolve("../scripts/local_reference.py"), "--feed", fixture],
  { encoding: "utf8" },
));
const calculationState = (page: Page) => page.evaluate(() => (window as any).weatherCalculations.at(-1));
const state = (page: Page) => page.evaluate(() => (window as any).weatherStates.at(-1));
const record = (page: Page) => page.evaluate(() => new Promise<any>((resolve, reject) => {
  const opening = indexedDB.open("autonavlog.projects");
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const db = opening.result;
    const request = db.transaction("projects").objectStore("projects").getAll();
    request.onsuccess = () => { resolve(request.result[0]); db.close(); };
  };
}));

async function setup(page: Page) {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-16");
  await page.getByLabel("ETD JST", { exact: true }).fill("12:00");
  await page.getByLabel("気象モード").selectOption("FORECAST");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const field = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    await field.fill(altitude!); await field.blur();
  }
}
async function calculate(page: Page) {
  const previous = await page.evaluate(() => (window as any).weatherCalculations.length);
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await page.waitForFunction(count => (window as any).weatherCalculations.length > count, previous);
  await expect(page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ })).toBeEnabled();
  await expect.poll(async () => (await calculationState(page))?.readiness?.calculationIsCurrent).toBe(true);
  await expect(page.locator(".nav-log-table")).toBeVisible();
}

test.beforeEach(async ({ page, context }) => {
  await context.route("**/api/**", route => { throw new Error(`Local called Legacy: ${route.request().url()}`); });
  await context.route("**/database.rish.kyoto-u.ac.jp/**", route => {
    throw new Error(`Offline CI called Weather source: ${route.request().url()}`);
  });
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ ...frozen,
      generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }),
  }));
  await context.route("**/weather/msm/*.npz", route => route.fulfill({
    contentType: "application/octet-stream",
    body: readFileSync(resolve(fixture, new URL(route.request().url()).pathname.split("/").at(-1)!)),
  }));
  await page.addInitScript(() => {
    (window as any).weatherStates = [];
    (window as any).calculationPhases = [];
    (window as any).weatherCalculations = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      calculationIds = new Set<string>();
      postMessage(message: any, transfer?: any) {
        const root = window as any;
        if (root.disableWxProfile && message.path?.[0] === "getWxProfile") {
          this.dispatchEvent(new MessageEvent("message", { data: {
            id: message.id, type: "RAW", value: JSON.stringify({ error: { code: "WX_UNAVAILABLE" } }),
          } }));
          return;
        }
        if (root.holdInputSave && message?.argumentList?.[0]?.value === "updateProject") {
          root.resumeInputSave = () => super.postMessage(message, transfer);
          root.holdInputSave = false;
          return;
        }
        if (message?.type === "APPLY" && message.argumentList?.[0]?.value === "calculate") {
          root.calculationPhases = [];
          this.calculationIds.add(message.id);
        }
        super.postMessage(message, transfer);
      }
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", event => {
          const root = window as any;
          if (event.data?.type === "calculation-phase" && this.calculationIds.size)
            root.calculationPhases.push(event.data.percent);
          if (root.holdCalculationReply && this.calculationIds.has(event.data.id)) {
            event.stopImmediatePropagation();
            root.releaseCalculationReply = () => {
              this.dispatchEvent(new MessageEvent("message", { data: event.data }));
            };
            return;
          }
          if (typeof event.data.value === "string") {
            try { const parsed = JSON.parse(event.data.value);
              if (parsed.workingRecovery || parsed.error) (window as any).weatherStates.push(parsed);
              if (this.calculationIds.delete(event.data.id)) (window as any).weatherCalculations.push(parsed);
            } catch { /* other RPC result */ }
          }
        });
      }
    };
  });
});

test("#160 cancel a calculation, retain edits and discard the late Worker reply", { tag: "@local-main" }, async ({ page }) => {
  await openCalculatedProject(page);
  const previous = (await record(page)).lastCalculation;
  await page.evaluate(() => {
    (window as any).holdInputSave = true;
    (window as any).holdCalculationReply = true;
  });
  const tgl = page.getByLabel("TGL", { exact: true });
  await tgl.fill("2");
  await tgl.blur();
  await page.waitForFunction(() => Boolean((window as any).resumeInputSave));
  const recalculate = page.getByRole("button", { name: "NAV LOGを再計算", exact: true });
  await recalculate.click();
  const overlay = page.getByRole("status", { name: "NAV LOGを計算中" });
  await expect(overlay).toContainText("入力内容を保存しています。");
  await expect(overlay.getByRole("progressbar")).toHaveAttribute("value", "0");
  await page.evaluate(() => (window as any).resumeInputSave());
  // Python has finished. The delayed result must not reach the UI or IndexedDB.
  await page.waitForFunction(() => Boolean((window as any).releaseCalculationReply));
  await page.getByRole("button", { name: "計算をキャンセル" }).click();
  await expect(recalculate).toBeEnabled();
  await expect(page.getByText("NAV LOGの計算をキャンセルしました。", { exact: true }).first()).toBeVisible();
  await expect(tgl).toHaveValue("2");
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await tgl.fill("3");
  await page.evaluate(() => {
    const root = window as any;
    root.holdCalculationReply = false;
    root.releaseCalculationReply();
  });
  await expect.poll(async () => (await record(page)).draft.tgl_count).toBe(3);
  expect((await record(page)).lastCalculation).toEqual(previous);
  await page.reload();
  await expect(tgl).toHaveValue("3");
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await calculate(page);
  await expect.poll(async () => (await record(page)).lastCalculation.project.tgl_count).toBe(3);
});

test("portable real MSM: cold, warm after reload, Python reference and saved NAV LOG after eviction", { tag: "@local-main" }, async ({ page, context }) => {
  // This test measures NAV LOG transport. The WX suite exercises its own Worker requests.
  await page.addInitScript(() => { (window as any).disableWxProfile = true; });
  const downloads: string[] = [];
  context.on("request", r => { if (r.url().includes("/weather/msm/")) downloads.push(r.url()); });
  await setup(page);
  const catalogRequested = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await context.route("**/weather/msm/catalog.json", async route => {
    catalogRequested.resolve();
    await gate.promise;
    await route.fallback();
  }, { times: 1 });
  const overlay = page.getByRole("status", { name: "NAV LOGを計算中" });
  // Hold the final RPC reply so React can render the calculation phase even on a fast Worker.
  await page.evaluate(() => { (window as any).holdCalculationReply = true; });
  const assetRequested = Promise.withResolvers<void>();
  const assetGate = Promise.withResolvers<void>();
  await context.route("**/weather/msm/*.npz", async route => {
    assetRequested.resolve();
    await assetGate.promise;
    await route.fallback();
  }, { times: 1 });
  const bar = overlay.getByRole("progressbar");
  const calculation = calculate(page);
  try {
    await Promise.race([catalogRequested.promise, calculation]);
    await expect(overlay).toContainText("気象データを準備しています。");
    await expect(bar).toHaveAttribute("value", "35");
    gate.resolve();
    await Promise.race([assetRequested.promise, calculation]);
    await expect(bar).toHaveAttribute("value", "50");
    await expect(overlay).toContainText("気象データを準備しています。");
    assetGate.resolve();
    await page.waitForFunction(() => Boolean((window as any).releaseCalculationReply));
    await expect(overlay).toContainText("経路と条件をもとに計算しています。");
    await expect(bar).toHaveAttribute("value", "70");
  } finally {
    gate.resolve();
    assetGate.resolve();
    await page.evaluate(() => {
      const root = window as any;
      root.holdCalculationReply = false;
      root.releaseCalculationReply?.();
      delete root.releaseCalculationReply;
    });
    await calculation;
  }
  await expect(overlay).toHaveCount(0);
  compare(calculationCoreGolden(await calculationState(page)), calculationCoreGolden(reference()));
  expect((await calculationState(page)).outcome.selected_forecast_run_id).toBe("20260915210000");
  expect(downloads.filter(url => url.endsWith(".npz"))).toHaveLength(1);
  expect(downloads.filter(url => url.endsWith("catalog.json"))).toHaveLength(1);
  const before = (await record(page)).lastCalculation;
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const readWarmProgress = await observeCalculationProgress(page);
  await calculate(page);
  const warmProgress = await readWarmProgress();
  expect(await page.evaluate(() => (window as any).calculationPhases)).toContain(70);
  expect(warmProgress.length).toBeGreaterThan(0);
  expect(warmProgress).toEqual([...warmProgress].sort((a, b) => a - b));
  expect(downloads.filter(url => url.endsWith(".npz"))).toHaveLength(1);
  expect(downloads.filter(url => url.endsWith("catalog.json"))).toHaveLength(2);
  await page.evaluate(async () => { for (const key of await caches.keys())
    if (key.startsWith("autonavlog.weather.")) await caches.delete(key); });
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect((await record(page)).lastCalculation.outcome.summary).toEqual(before.outcome.summary);
  const saved = (await record(page)).lastCalculation;
  const navlog = await readNavLogWithoutSea(page);
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({ status: 503, body: "outage" }));
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect.poll(async () => (await calculationState(page))?.error?.code)
    .toBe("WEATHER_DISCOVERY_FAILED");
  await expect(page.getByRole("alert")).toContainText(catalogOutageMessage);
  await expect(page.getByRole("alert")).not.toContainText("予備");
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ })).toBeEnabled();
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);
  expect((await record(page)).lastCalculation).toEqual(saved);
  // Draft inputs can diverge from the retained NAV LOG before recalculation.
  await page.getByLabel("気象モード").selectOption("FTD");
  await expect(page.getByLabel("使用Forecast")).toHaveText("Forecast: MSM / Run: 20260915210000");
  expect((await record(page)).lastCalculation.outcome.selected_forecast_model).toBe("MSM");
});

test("#516 edited NAV LOG retains the saved forecast result and its source after an outage", { tag: "@local-main" }, async ({ page, context }) => {
  await page.addInitScript(() => { (window as any).disableWxProfile = true; });
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({ status: 503 }));
  const saved = calculatedRecord("msm");
  const last = saved.lastCalculation;
  const provenance = {
    source: "forecast_backup_server", reason: "WEATHER_DISCOVERY_FAILED",
    request_id: "573ca890-be71-4807-8a76-a2f0133ad5ee", selected_run: last.outcome.selected_forecast_run_id,
    contract: { schema_version: 1, engine_sha256: "a".repeat(64), data_sha256: "b".repeat(64),
      features: ["fixed-run-refresh", "phase-weather", "rounding", "vor-selection", "model-selection"] },
  };
  last.forecast_metadata.calculation_source = provenance;
  last.outcome.issues.push({ code: "FORECAST_BACKUP_USED", severity: "WARNING",
    message: "通常の気象配信を利用できなかったため、予備サーバーで取得・計算した結果を表示しています。次回の計算では通常配信を再度試行します。",
    acknowledgement_required: false, section_id: null, segment_sequence: null, metadata: provenance });
  await openCalculatedProject(page, saved);
  const workingState = () => page.evaluate(() =>
    (window as any).weatherStates.findLast((reply: any) => reply.workingRecovery));
  const opened = await workingState();
  expect(opened.readiness.calculationIsCurrent).toBe(true);
  expect(opened.workingRecovery.last_calculation.forecast_metadata.calculation_source).toEqual(provenance);
  expect(opened.outcome.issues).toContainEqual(expect.objectContaining({ code: "FORECAST_BACKUP_USED", metadata: provenance }));

  const temperature = page.locator('.nav-log-table input[aria-label$="手動気温"]').first();
  const previousTemperature = await temperature.getAttribute("placeholder");
  await temperature.fill("-12");
  await temperature.press("Enter");
  await expect(page.getByText(`${catalogOutageMessage} 直前の正常な計算結果を表示中です。`, { exact: true })).toBeVisible();
  const failed = await record(page);
  expect(failed.draft.sections[0].manual_temperature_c).toBe(-12);
  expect(failed.checkpoint).toEqual(saved.checkpoint);
  expect(failed.lastCalculation).toEqual(saved.lastCalculation);
  expect((await workingState()).readiness.calculationIsCurrent).toBe(false);
  await page.reload();
  await expect(temperature).toHaveAttribute("placeholder", previousTemperature!);
  const restored = await workingState();
  expect(restored.project.sections[0].manual_temperature_c).toBe(-12);
  expect(restored.readiness.calculationIsCurrent).toBe(false);
  expect(restored.workingRecovery.last_calculation).toEqual(opened.workingRecovery.last_calculation);
});

for (const switchRounding of [false, true]) {
test(`saved Run refreshes once when unchanged and stays fixed after input changes${switchRounding ? " after rounding change" : ""}`, { tag: ["@local-main", "@saved-run-refresh"] }, async ({ page }) => {
  await openCalculatedProject(page, calculatedRecord("msm"));
  if (switchRounding) {
    const mode = page.getByRole("radio", { name: "通常", exact: true });
    await mode.click();
    await expect(mode).toBeChecked();
    await expect(mode).toBeEnabled();
    expect((await state(page)).roundingMode).toBe(false);
    expect((await state(page)).outcome.selected_forecast_run_id).toBe("20260915180000");
    expect((await state(page)).outcome.issues.map((i: any) => i.code)).toContain("FORECAST_UPDATE_AVAILABLE");
  }
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Forecast refresh");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(async () => (await record(page)).checkpoint?.name).toBe("Forecast refresh");
  await calculate(page);
  const refreshed = await state(page);
  expect(refreshed.project.selected_forecast_run_id).toBe("20260915210000");
  expect(refreshed.outcome.selected_forecast_run_id).toBe("20260915210000");
  expect(refreshed.outcome.issues.map((i: any) => i.code)).not.toContain("FORECAST_UPDATE_AVAILABLE");
  await expect.poll(async () => (await record(page)).lastCalculation.forecast_metadata.forecast_run_id)
    .toBe("20260915210000");
  const saved = (await record(page)).lastCalculation;
  expect(saved.project.selected_forecast_run_id).toBe("20260915210000");
  expect(saved.outcome.selected_forecast_run_id).toBe("20260915210000");
  await page.reload();
  if (switchRounding) {
    await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
    await expect(page.locator(".nav-log-table")).toHaveCount(0);
    expect((await state(page)).roundingMode).toBe(true);
  } else {
    await expect(page.locator(".nav-log-table")).toBeVisible();
  }
  expect((await record(page)).lastCalculation).toEqual(saved);
});
}

test("Project quota retry releases the actual Weather cache and keeps Last Calculation", { tag: "@local-manual" }, async ({ page }) => {
  await setup(page); await calculate(page);
  const before = await record(page);
  expect(await page.evaluate(() => caches.keys())).toContain("autonavlog.weather.msm.v1");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let fail = true;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (fail) { fail = false; throw new DOMException("quota", "QuotaExceededError"); }
      return put.apply(this, args);
    };
  });
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Weather quota");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(async () => (await record(page)).checkpoint?.name).toBe("Weather quota");
  expect(await page.evaluate(() => caches.keys())).not.toContain("autonavlog.weather.msm.v1");
  expect((await record(page)).lastCalculation).toEqual(before.lastCalculation);
});

for (const failure of ["listing", "communication", "missing", "integrity", "decode"] as const) {
  test(`failure ${failure} is explicit and never selects Legacy`, { tag: failure === "listing" ? "@local-main" : "@local-manual" }, async ({ page, context }) => {
    if (failure === "listing") await context.route("**/weather/msm/catalog.json", route => route.fulfill({ status: 503, body: "" }));
    if (failure === "communication") await context.route("**/weather/msm/catalog.json", route => route.abort());
    if (failure === "missing") await context.route("**/weather/msm/*.npz", route => route.fulfill({ status: 404, body: "" }));
    if (failure === "integrity" || failure === "decode") {
      const { createHash } = await import("node:crypto");
      const bad = Buffer.from("not a portable payload");
      const digest = createHash("sha256").update(bad).digest("hex");
      await context.route("**/weather/msm/*.npz", route => route.fulfill({ body: bad }));
      if (failure === "decode") await context.route("**/weather/msm/catalog.json", route => route.fulfill({
        contentType: "application/json", body: JSON.stringify({ ...frozen,
          generated_at: new Date(Date.now() - 1000).toISOString(), expires_at: new Date(Date.now() + 3600000).toISOString(),
          assets: frozen.assets.map((a: any) => ({ ...a, file: `${digest}.npz`, sha256: digest, bytes: bad.length })),
        }),
      }));
    }
    await setup(page);
    const before = await record(page);
    await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
    const code = { listing: "WEATHER_DISCOVERY_FAILED", communication: "WEATHER_COMMUNICATION_FAILED",
      missing: "WEATHER_SOURCE_UNAVAILABLE", integrity: "WEATHER_PAYLOAD_INTEGRITY_FAILED",
      decode: "WEATHER_PAYLOAD_INTEGRITY_FAILED" }[failure];
    await expect.poll(async () => (await calculationState(page))?.error?.code).toBe(code);
    if (failure === "listing") {
      await expect(page.getByRole("alert")).toContainText(catalogOutageMessage);
      await expect(page.getByRole("alert")).not.toContainText("予備");
    }
    const after = await record(page);
    expect(after.draft.id).toBe(before.draft.id);
    expect(after.draft.sections.slice(0, 3).map((s: any) => s.planned_altitude_ft_msl)).toEqual([6500, 7500, 6500]);
    expect((await record(page)).lastCalculation).toBeNull();
  });
}

async function policyFeed(context: import("@playwright/test").BrowserContext, model: "msm" | "gsm", directory: string) {
  const catalog = JSON.parse(readFileSync(resolve(directory, "catalog.json"), "utf8"));
  await context.route(`**/weather/${model}/catalog.json`, route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ ...catalog,
      generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }),
  }));
  await context.route(`**/weather/${model}/*.npz`, route => route.fulfill({
    contentType: "application/octet-stream",
    body: readFileSync(resolve(directory, new URL(route.request().url()).pathname.split("/").at(-1)!)),
  }));
}
const policyFixture = (name: string) => resolve("../tests/fixtures/forecast-policy", name);

test("expired MSM continues locally with cached data and a missing new Run", { tag: "@local-main" }, async ({ page, context }) => {
  const listings = Object.fromEntries(Object.entries(frozen.listings)
    .filter(([url]) => !url.endsWith("/09/16")));
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ ...frozen,
      generated_at: "2026-09-16T00:00:00Z", expires_at: "2026-09-16T06:00:00Z",
      listings, assets: frozen.assets.slice(1),
    }),
  }));
  await setup(page);
  await calculate(page);
  expect((await calculationState(page)).outcome.selected_forecast_run_id).toBe("20260915180000");
  expect((await calculationState(page)).outcome.forecast_provenance.latest_complete_msm_run_id).toBeNull();
  await context.route("**/weather/msm/catalog.json", route => route.abort());
  await context.route("**/weather/msm/*.npz", route => route.abort());
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await calculate(page);
  expect((await calculationState(page)).outcome.selected_forecast_run_id).toBe("20260915180000");
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ ...frozen,
      generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3600000).toISOString(), listings, assets: frozen.assets.slice(0, 1),
    }),
  }));
  await context.route("**/weather/msm/*.npz", route => route.fulfill({ status: 404, body: "" }));
  await calculate(page);
  const result = await calculationState(page);
  expect(result.outcome.selected_forecast_run_id).toBe("20260915180000");
  expect(result.outcome.issues.map((issue: any) => issue.code)).not.toContain("FORECAST_BACKUP_USED");
  expect(result.outcome.issues.map((issue: any) => issue.code)).not.toContain("FORECAST_STALE_RUN");
  expect((await record(page)).lastCalculation.forecast_metadata.forecast_run_id).toBe("20260915180000");
});

test("saved MSM Advisory stays beside fuel and preserves workflow at 1100 and 1440px", { tag: "@local-main" }, async ({ page }) => {
  const saved = calculatedRecord("msm");
  // Rendering fixture only; Python tests establish the comparison and persistence contract.
  const issue = {
    code: "FORECAST_STALE_RUN", severity: "WARNING", acknowledgement_required: false,
    message: "使用Run 20260915180000 は、計算時の最新Run 20260916030000 より9時間以上前のデータです。計算は継続されます。",
    metadata: { selected_run_id: "20260915180000", latest_complete_msm_run_id: "20260916030000",
      checked_at: "2026-09-16T06:00:00Z", run_steps_behind: 3 },
  };
  saved.lastCalculation.outcome.issues.push(issue);
  await openCalculatedProject(page, saved);
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const advisory = page.locator(".forecast-advisory");
    await expect(advisory).toContainText(issue.message);
    const warning = page.locator(".issue-advisory");
    if (!await warning.isVisible()) await page.locator('[aria-controls="readiness-details"]').click();
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(issue.message);
    const positions = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector)!;
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom,
          color: getComputedStyle(element).color };
      };
      return { fuel: box(".fuel-plan-table"), advisory: box(".forecast-advisory"),
        warning: box(".issue-advisory"), footer: box(".nav-log-footer-details").color,
        details: box("#readiness-details").color, heading: box(".issue-advisory strong").color,
        message: box(".issue-advisory p").color, readiness: box(".status-rail"),
        navlog: box(".nav-log-section") };
    });
    expect(positions.advisory.x).toBeGreaterThanOrEqual(positions.fuel.right);
    const { footer, details, heading, message } = positions;
    await test.info().attach(`advisory-${width}.json`, {
      contentType: "application/json",
      body: JSON.stringify({ width, footer, details, heading, message,
        warning: positions.warning.color, advisory: positions.advisory.color }),
    });
    expect.soft(positions.advisory.color, `.forecast-advisory @ ${width}px`).toBe(footer);
    expect.soft(positions.warning.color, `.issue-advisory @ ${width}px`).toBe(details);
    await expectPlanningLayout(page, width);
    expect(positions.navlog.y).toBeGreaterThanOrEqual(positions.readiness.bottom);
  }
  await page.reload();
  await expect(page.locator(".forecast-advisory")).toContainText(issue.message);
  expect((await record(page)).lastCalculation.outcome.issues).toContainEqual(expect.objectContaining(issue));
});

test("portable GSM fallback: complete Local NAV LOG matches Legacy, persists model and refreshes to MSM once", { tag: "@local-main" }, async ({ page, context }) => {
  await page.addInitScript(() => { (window as any).disableWxProfile = true; });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const downloads: string[] = [];
  context.on("request", r => { if (/\/weather\/(msm|gsm)\//.test(r.url())) downloads.push(r.url()); });
  await policyFeed(context, "msm", policyFixture("msm-outside-hgt"));
  await policyFeed(context, "gsm", policyFixture("gsm"));
  await setup(page);
  const readProgress = await observeCalculationProgress(page);
  await calculate(page);
  const progress = await readProgress();
  expect(await page.evaluate(() => (window as any).calculationPhases)).toContain(70);
  expect(progress.length).toBeGreaterThan(0);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  const fallback = await calculationState(page);
  expect(fallback.outcome.selected_forecast_model).toBe("GSM");
  expect(fallback.outcome.selected_forecast_run_id).toBe("20260915060000");
  expect(fallback.outcome.forecast_provenance.coverage_reason_codes).toEqual(["ALTITUDE_OUTSIDE_HGT_RANGE"]);
  await expect(page.getByLabel("使用Forecast")).toHaveText("Forecast: GSM / Run: 20260915060000");
  await expect(page.getByRole("note", { name: "Forecast切替理由" })).toContainText("必要高度が予報の高度範囲外");
  expect(downloads.filter(url => url.endsWith(".npz")).map(url => url.includes("/gsm/") ? "GSM" : "MSM"))
    .toEqual(["MSM", "MSM", "GSM"]);
  const native = JSON.parse(execFileSync(
    process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
    [resolve("../scripts/local_reference.py"), "--feed", policyFixture("msm-outside-hgt"),
      "--gsm-feed", policyFixture("gsm")], { encoding: "utf8" },
  ));
  compare(calculationCoreGolden(fallback), calculationCoreGolden(native));
  const last = (await record(page)).lastCalculation;
  expect(last.project.selected_forecast_model).toBe("GSM");
  expect(last.outcome.forecast_provenance).toEqual(fallback.outcome.forecast_provenance);
  await page.reload();
  await expect(page.getByLabel("使用Forecast")).toHaveText("Forecast: GSM / Run: 20260915060000");
  expect((await record(page)).lastCalculation).toEqual(last);
  await policyFeed(context, "msm", fixture);
  await page.evaluate(() => caches.delete("autonavlog.weather.msm.v1"));
  await calculate(page);
  expect((await calculationState(page)).outcome.selected_forecast_model).toBe("MSM");
  await expect(page.getByLabel("使用Forecast")).toHaveText("Forecast: MSM / Run: 20260915210000");
  expect(errors).toEqual([]);
});

test("portable selection uses older MSM after affirmative newest HGT exclusion without fetching GSM", { tag: "@local-main" }, async ({ page, context }) => {
  await policyFeed(context, "msm", policyFixture("msm-newest-outside-hgt"));
  await context.route("**/weather/gsm/**", route => { throw new Error(`Unnecessary GSM: ${route.request().url()}`); });
  await setup(page); await calculate(page);
  expect((await calculationState(page)).outcome.selected_forecast_model).toBe("MSM");
  expect((await calculationState(page)).outcome.selected_forecast_run_id).toBe("20260915180000");
  await expect(page.getByRole("note", { name: "Forecast切替理由" })).toHaveCount(0);
});

test("portable source-value failure checks both MSM Runs and preserves saved NAV LOG without GSM", { tag: "@local-main" }, async ({ page, context }) => {
  // Count only NAV LOG acquisition. The WX profile requests its own assets.
  await page.addInitScript(() => { (window as any).disableWxProfile = true; });
  await openCalculatedProject(page, calculatedRecord("msm-latest"));
  const previous = (await record(page)).lastCalculation;
  const chart = page.locator(".time-altitude svg");
  const profile = await chart.innerHTML();
  await policyFeed(context, "msm", policyFixture("msm-source-unavailable"));
  await page.evaluate(() => caches.delete("autonavlog.weather.msm.v1"));
  const payloads: string[] = [];
  context.on("request", r => { if (r.url().includes("/weather/") && r.url().endsWith(".npz")) payloads.push(r.url()); });
  await context.route("**/weather/gsm/**", route => { throw new Error(`Error-driven GSM fallback: ${route.request().url()}`); });
  await page.getByRole("button", { name: "NAV LOGを再計算", exact: true }).click();
  await expect.poll(async () => (await calculationState(page))?.readiness?.issues.map((i: any) => i.code))
    .toContain("FORECAST_PREPARE_FAILED");
  const failed = await calculationState(page);
  expect(failed.workingRecovery.outcome.issues.map((i: any) => i.code)).toContain("FORECAST_PREPARE_FAILED");
  expect(failed.outcome.sections).toEqual(previous.outcome.sections);
  expect(failed.verticalProfileStale).toBe(true);
  await expect(page.locator(".time-altitude-stale")).toBeVisible();
  expect(await chart.innerHTML()).toBe(profile);
  expect(payloads).toHaveLength(2);
  expect((await record(page)).lastCalculation).toEqual(previous);
  await expect(page.locator(".nav-log-table")).toBeVisible();
});
