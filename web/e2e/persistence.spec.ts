import { selectAirport } from "./helpers/mapCandidates";
import { observeProjectEdits } from "./helpers/projectEdits";
import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { expectCalculatedSea } from "./helpers/fixtureSea";
import { exportSaved, openProjectMenu } from "./helpers/header";
import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";
import { test, artifactSessionKey, artifactDatabase, blockDevCloud } from "./helpers/localArtifact";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { guardStaticApi } from "./helpers/staticApi";
import { expect, chromium, type Page, type BrowserContext } from "@playwright/test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const database = artifactDatabase;
const sessionKey = artifactSessionKey;
const working = (page: Page) => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, sessionKey);
async function records(page: Page): Promise<any[]> {
  return page.evaluate(name => new Promise<any[]>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => {
      const tx = open.result.transaction("projects");
      const read = tx.objectStore("projects").getAll();
      tx.oncomplete = () => { open.result.close(); resolve(read.result.filter(row => !row.replacedToken || row.draft)); };
      tx.onabort = () => reject(tx.error);
    };
  }), database);
}
async function put(page: Page, rows: any[]) {
  await page.evaluate(({ name, rows }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => {
      const tx = open.result.transaction("projects", "readwrite");
      for (const row of rows) tx.objectStore("projects").put(row);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), { name: database, rows });
}
async function start(page: Page) {
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
}
async function confirm(page: Page, weatherMode: "FORECAST" | "FTD" = "FORECAST") {
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await expect(page.getByLabel("気象モード")).toHaveValue("FORECAST");
  await page.getByLabel("DATE", { exact: true }).fill(weatherMode === "FORECAST" ? "2026-09-16" : "2026-09-11");
  await page.getByLabel("ETD JST", { exact: true }).fill("12:00");
  await page.getByLabel("気象モード").selectOption(weatherMode);
  await expect(page.getByLabel("RJFM出発Legの計画高度", { exact: true })).toBeVisible();
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const altitudeInput = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    if (!await altitudeInput.count()) await page.getByLabel(new RegExp(`^${name}出発Leg.*候補$`)).selectOption("custom");
    await altitudeInput.fill(altitude);
  }
}
async function calculate(page: Page, projectId?: string) {
  const targetId = projectId ?? (await working(page)).project.id;
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const altitudeInput = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    if (!await altitudeInput.count()) await page.getByLabel(new RegExp(`^${name}出発Leg.*候補$`)).selectOption("custom");
    await altitudeInput.fill(altitude);
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect.poll(async () => Boolean(
    (await records(page)).find(record => record.id === targetId)?.lastCalculation,
  )).toBe(true);
}
async function save(page: Page, name: string) {
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill(name);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
}
async function load(page: Page, id: string) {
  await openProjectMenu(page);
  await page.locator(`[data-project-open="${id}"]`).click();
  await expect.poll(async () => (await working(page)).project?.id).toBe(id);
}
function blockApi(context: BrowserContext) {
  return context.route("**/api/**", route => route.abort());
}
async function serveForecast(context: BrowserContext) {
  const fixture = resolve("../tests/fixtures/msm-portable");
  const catalog = JSON.parse(readFileSync(resolve(fixture, "catalog.json"), "utf8"));
  await context.route("**/weather/msm/catalog.json", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ ...catalog,
      generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }),
  }));
  await context.route("**/weather/msm/*.npz", route => route.fulfill({
    contentType: "application/octet-stream",
    body: readFileSync(resolve(fixture, new URL(route.request().url()).pathname.split("/").at(-1)!)),
  }));
}
test.beforeEach(async ({ context }) => { await blockApi(context); await serveForecast(context); });

test("#534 PR smoke: create, calculate, save and restore a Local project", { tag: "@local-smoke" }, async ({ page, context }) => {
  await context.route(/^https:\/\/(?:cdn\.jsdelivr\.net|pypi\.org|files\.pythonhosted\.org)\//, route => route.abort());
  await context.route("https://cyberjapandata.gsi.go.jp/xyz/dem*/**", route => route.fulfill({ status: 404 }));
  await start(page);
  await confirm(page, "FTD");
  // calculate() fills the same fields again, which can mask a failed first replacement.
  await expect(page.getByLabel("RJFM出発Legの計画高度", { exact: true })).toHaveValue("6500");
  await calculate(page);
  await save(page, "PR smoke");
  const id = (await working(page)).project.id;
  const saved = (await records(page)).find(record => record.id === id);
  expect(saved?.checkpoint?.name).toBe("PR smoke");
  expect(saved?.lastCalculation).toBeTruthy();
  // Durable records omit derived CUT values for old-client compatibility.
  // Compare the displayed calculation with its pre-reload working value.
  const calculated = (await working(page)).last_calculation;
  const navlog = await readNavLogWithoutSea(page);
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect.poll(async () => (await working(page)).project?.id).toBe(id);
  expect((await working(page)).last_calculation).toEqual(calculated);
  expect((await records(page)).find(record => record.id === id)?.lastCalculation).toEqual(saved.lastCalculation);
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);

  // A same-tab reload can recover entirely from sessionStorage. Also reopen the
  // named checkpoint without that recovery state to exercise durable storage.
  await page.evaluate(key => sessionStorage.removeItem(key), sessionKey);
  await page.reload();
  await enterImportWorkflow(page);
  expect((await working(page)).project).toBeNull();
  await load(page, id);
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const restored = await working(page);
  expect(restored.project).toEqual(saved.checkpoint);
  expect(restored.last_calculation).toEqual(calculated);
  expect((await records(page)).find(record => record.id === id)?.lastCalculation).toEqual(saved.lastCalculation);
  expect(await readNavLogWithoutSea(page)).toEqual(navlog);
});

test("#355 startup reload recovers after asset failure and preserves saved Project, result and committed inputs", { tag: "@local-main" }, async ({ page, context }) => {
  test.setTimeout(240_000);
  await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
  await save(page, "Startup recovery");
  const tas = page.locator(".nav-log-table").getByLabel(/手動TAS$/).first();
  const committedTas = await tas.inputValue();
  await tas.fill("999");
  await tas.press("Enter");
  await expect(tas).toHaveAttribute("aria-invalid", "true");
  const before = await working(page);
  const saved = await records(page);
  const session = await page.evaluate(key => sessionStorage.getItem(key), sessionKey);
  let blocked = true;
  let failures = 0;
  await context.route("**/local/manifest.json", route => {
    if (!blocked) return route.continue();
    failures++;
    return route.fulfill({ status: 503, body: "private initialization details" });
  });
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.reload();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("処理を実行できませんでした。画面を再読み込みしてください。");
  await expect(alert.locator("code")).toHaveText("APPLICATION_UNAVAILABLE");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("private initialization details");
  const failedDocument = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("button", { name: "起動を再試行", exact: true }).click();
  await expect.poll(() => page.evaluate(() => performance.timeOrigin)).not.toBe(failedDocument);
  await expect(alert.locator("code")).toHaveText("APPLICATION_UNAVAILABLE");
  expect(failures).toBe(2);
  await expect(page.locator(".nav-log-table")).toHaveCount(0);
  expect(await records(page)).toEqual(saved);
  expect(await page.evaluate(key => sessionStorage.getItem(key), sessionKey)).toBe(session);
  blocked = false;
  const retryDocument = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("button", { name: "起動を再試行", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(retryDocument);
  expect(await page.evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type)).toBe("reload");
  await expect(tas).toHaveValue(committedTas);
  expect((await working(page)).outcome).toEqual(before.outcome);
  expect((await working(page)).project.id).toBe(before.project.id);
  expect(await records(page)).toEqual(saved);
  expect(dialogs).toEqual([]);
});

function trackCalculationRequests() {
  (window as any).calculateRequests = 0;
  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message: any, ...args: any[]) {
    if (["calculate", "updateAndRecalculate"].includes(message?.argumentList?.[0]?.value)) (window as any).calculateRequests++;
    return original.call(this, message, ...args as [any]);
  };
}

test("browser process restart loads named checkpoint and retains Last Calculation, opens only explicitly", { tag: ["@local-manual", "@static-artifact"] }, async ({ baseURL }) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), "autonavlog-124-profile-"));
  let context = await chromium.launchPersistentContext(profile, { baseURL });
  const requests: string[] = [];
  const observe = async () => {
    await blockDevCloud(context);
    await guardStaticApi(context, { unexpected: url => { requests.push(url); } });
  };
  try {
    await observe();
    await serveForecast(context);
    let page = context.pages()[0]!;
    await start(page); await confirm(page); await calculate(page);
    const initial = (await records(page))[0];
    expect(initial.checkpoint).toBeNull();
    await save(page, "Restart route");
    const saved = (await records(page))[0];
    const calculated = (await working(page)).last_calculation;
    expect(saved.draft.weather_mode).toBe("FORECAST");
    expect(saved.lastCalculation.project.weather_mode).toBe("FORECAST");
    expect(saved.lastCalculation.outcome.selected_forecast_run_id).toBe("20260915210000");
    expect(saved.draft.revision).toBe(initial.draft.revision + 1);
    expect(Date.parse(saved.draft.updated_at)).toBeGreaterThan(Date.parse(initial.draft.updated_at));
    expect(saved.draft.updated_at).toBe(saved.checkpoint.updated_at);
    expect(saved.draft.updated_at).toBe(saved.updatedAt);
    expect((await working(page)).project.updated_at).toBe(saved.draft.updated_at);
    await page.getByLabel("FUEL gal", { exact: true }).fill("76");
    await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(76);
    const edited = (await records(page))[0];
    expect(edited.checkpoint.total_usable_fuel_gal).toBe(90);
    expect(edited.draft.revision).toBe(saved.draft.revision);
    expect(edited.lastCalculation).toEqual(saved.lastCalculation);
    const weatherCacheUrls = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        if (!name.startsWith("autonavlog.weather.")) continue;
        const cache = await caches.open(name);
        urls.push(...(await cache.keys()).map(request => request.url));
        await caches.delete(name);
      }
      return urls;
    });
    expect(weatherCacheUrls.some(url => url.endsWith(".npz"))).toBe(true);
    expect(await page.evaluate(async () => (await caches.keys()).filter(name => name.startsWith("autonavlog.weather.")))).toEqual([]);
    await context.close();
    context = await chromium.launchPersistentContext(profile, { baseURL });
    await observe();
    const catalogUrl = new URL("/weather/msm/catalog.json", baseURL).href;
    const unexpectedWeatherRequests: string[] = [];
    await context.route("**/weather/msm/**", route => {
      // The WX profile may request the catalog. Keep all weather unavailable during restore.
      const request = route.request();
      if (request.method() !== "GET" || request.url() !== catalogUrl) {
        unexpectedWeatherRequests.push(request.method() + " " + request.url());
      }
      return route.abort();
    });
    page = context.pages()[0]!;
    await page.addInitScript(trackCalculationRequests);
    await start(page);
    expect((await working(page)).project).toBeNull();
    await expect(page.locator(".saved-project-name")).toHaveCount(1);
    page.once("dialog", dialog => dialog.accept());
    await load(page, saved.id);
    await expect(page.locator(".nav-log-table")).toBeVisible();
    expect((await working(page)).last_calculation).toEqual(calculated);
    await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("90");
    // Same-tab reload restores the last confirmed value.
    await page.getByLabel("FUEL gal", { exact: true }).fill("");
    expect(await page.evaluate(() => (window as any).calculateRequests)).toBe(0);
    await page.reload();
    await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("90");
    expect((await working(page)).project.id).toBe(saved.id);
    expect((await records(page))[0].draft.total_usable_fuel_gal).toBe(90);
    expect(requests).toEqual([]);
    expect(unexpectedWeatherRequests).toEqual([]);
    expect(await page.evaluate(() => (window as any).calculateRequests)).toBe(0);
  } finally { await context.close(); }
});

test("Latest replacement, promotion, opening another Project and explicit delete", { tag: "@local-main" }, async ({ page }) => {
  await start(page); await confirm(page, "FTD");
  const first = (await records(page))[0];
  await save(page, "Named");
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await confirm(page);
  expect((await records(page)).filter(row => !row.checkpoint)).toHaveLength(1);
  const oldLatest = (await working(page)).project.id;
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await confirm(page);
  const replaced = await records(page);
  expect(replaced).toHaveLength(2);
  expect(replaced.some(row => row.id === oldLatest)).toBe(false);
  await page.getByLabel("気象モード").selectOption("FORECAST");
  await load(page, first.id);
  await expect(page.getByLabel("気象モード")).toHaveValue("FTD");
  await page.reload();
  await expect(page.getByLabel("気象モード")).toHaveValue("FTD");
  expect((await records(page)).map(row => row.id)).toEqual([first.id]);
  await openProjectMenu(page);
  await page.locator("li:has([data-project-open][aria-current]) > [data-project-delete]").click();
  await expect.poll(async () => (await records(page)).length).toBe(0);
  await expect.poll(async () => (await working(page)).project).toBeNull();
});

test("moves autosave to last edited tab and allows manual save", { tag: "@local-main" }, async ({ page, context }) => {
  await context.route("https://cyberjapandata.gsi.go.jp/xyz/dem*/**", route => route.fulfill({ status: 404 }));
  const other = await context.newPage();
  await start(page); await confirm(page, "FTD"); await calculate(page);
  const original = (await working(page)).project.id;
  await start(other); await confirm(other);
  const b = (await working(other)).project.id;
  await other.getByRole("button", { name: "経路を編集", exact: true }).click();
  const points = other.getByRole("list", { name: "経路リスト" }).locator("li");
  await points.last().getByRole("button").click();
  const draft = await points.allTextContents();
  expect(draft.length).toBeGreaterThan(0);
  await expect.poll(async () => (await records(page)).map(row => row.id)).toEqual([b]);
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect((await working(page)).project.id).toBe(original);
  expect((await records(page)).map(row => row.id)).toEqual([b]);
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await fuel.fill("78"); await fuel.blur();
  await expect.poll(async () => (await records(page)).map(row => row.draft.total_usable_fuel_gal)).toEqual([78]);
  await save(other, "B");
  expect(await points.allTextContents()).toEqual(draft);
  await save(page, "A");
  const rows = await records(page);
  expect(rows.map(row => row.checkpoint.name).sort()).toEqual(["A", "B"]);
  const a = rows.find(row => row.checkpoint.name === "A");
  expect(a.checkpoint.total_usable_fuel_gal).toBe(78);
  expect(a.lastCalculation.project.id).toBe(a.id);
  expect(a.lastCalculation.outcome.project_id).toBe(a.id);
  await other.close();
});

for (const action of ["queued fuel", "pattern", "newer pattern", "persistent quota", "chained pattern", "edit route", "interrupted", "interrupted quota", "session quota"] as const) {
  test(`#719 continued Latest: ${action}`, { tag: "@local-manual" }, async ({ page }) => {
    await page.route("https://cyberjapandata.gsi.go.jp/xyz/dem*/**", route => route.fulfill({ status: 404 }));
    await openCalculatedProject(page, { ...calculatedRecord("ftd-with-terrain"), checkpoint: null });
    const before = (await records(page))[0];
    await put(page, [{ id: before.id, replacedToken: before.token }]);
    const fuel = page.getByLabel("FUEL gal", { exact: true });
    await expect(fuel).toHaveValue("90");
    if (action === "pattern" || action === "newer pattern") {
      if (action === "newer pattern") await observeProjectEdits(page, "updateAndRecalculate", true);
      const pattern = page.getByLabel("今回採用する場周経路高度");
      if (action === "newer pattern") {
        await pattern.fill("1300");
        await pattern.blur();
        await expect.poll(() => page.evaluate(() => (window as any).projectEdits.count)).toBe(1);
      }
      await pattern.fill("1400");
      await pattern.blur();
      if (action === "newer pattern") await page.evaluate(() => (window as any).projectEdits.release());
      await expect.poll(async () => (await working(page)).project.id).not.toBe(before.id);
      const [saved] = await records(page);
      expect(saved.lastCalculation.project.metadata.ui_state.arrival_plan.selected_pattern_altitude_ft_msl).toBe(1400);
      expect((await working(page)).outcome.sections).toEqual(saved.lastCalculation.outcome.sections);
      expect((await working(page)).outcome.project_id).toBe(saved.id);
      await page.reload();
      await expect(pattern).toHaveValue("1400");
      await expect(page.locator(".nav-log-table")).toBeVisible();
      return;
    }
    if (action === "persistent quota") {
      await page.evaluate(({ key, id }) => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function(name, value) {
          if (name === key) {
            const { working } = JSON.parse(value);
            if (working.project?.id !== id) (window as any).renderedWorking = working;
            throw new DOMException("full", "QuotaExceededError");
          }
          set.call(this, name, value);
        };
      }, { key: sessionKey, id: before.id });
      const pattern = page.getByLabel("今回採用する場周経路高度");
      for (const altitude of [1300, 1400]) {
        await pattern.fill(String(altitude));
        await pattern.blur();
        // A terrain update can advance the token between the calculation and the render.
        await expect(async () => {
          const [saved] = await records(page);
          expect(saved?.lastCalculation?.project.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl).toBe(altitude);
          const rendered = await page.evaluate(() => (window as any).renderedWorking);
          expect(rendered?.durableToken).toBe(saved.token);
          expect(rendered.outcome.sections).toEqual(saved.lastCalculation.outcome.sections);
        }).toPass({ timeout: 30_000 });
      }
      return;
    }
    if (action === "session quota" || action === "interrupted quota") {
      await page.evaluate(key => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function(name, value) {
          if (name === key && JSON.parse(value).continuation) throw new DOMException("full", "QuotaExceededError");
          set.call(this, name, value);
        };
      }, sessionKey);
    }
    if (action === "session quota") {
      await fuel.fill("78");
      await fuel.blur();
      await expect.poll(async () => (await working(page)).project.total_usable_fuel_gal).toBe(78);
      expect((await records(page))[0].draft.total_usable_fuel_gal).toBe(78);
      return;
    }
    if (action === "interrupted" || action === "interrupted quota" || action === "chained pattern") {
      await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
      const station = page.getByLabel("VOR基準局", { exact: true });
      await station.selectOption("AKE");
      await page.evaluate(() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(message: any, ...rest: any[]) {
          if (message.argumentList?.[0]?.value === "adoptSavedProject") {
            Worker.prototype.postMessage = post;
            (window as any).releaseAdoption = () => (post as any).call(this, message, ...rest);
            return;
          }
          (post as any).call(this, message, ...rest);
        };
      });
      if (action === "chained pattern") {
        const pattern = page.getByLabel("今回採用する場周経路高度");
        await pattern.fill("1300");
        await pattern.blur();
        await page.waitForFunction(() => Boolean((window as any).releaseAdoption));
        const [first] = await records(page);
        await put(page, [{ id: first.id, replacedToken: first.token }, { ...calculatedRecord(), checkpoint: null }]);
        await pattern.fill("1400");
        await pattern.blur();
        await page.evaluate(() => (window as any).releaseAdoption());
        await expect.poll(async () => (await records(page))[0]?.lastCalculation?.project.metadata.ui_state
          ?.arrival_plan?.selected_pattern_altitude_ft_msl).toBe(1400);
        const [saved] = await records(page);
        expect(saved.id).not.toBe(first.id);
        await expect.poll(async () => (await working(page)).durableToken).toBe(saved.token);
        expect((await working(page)).outcome.sections).toEqual(saved.lastCalculation.outcome.sections);
        await expect(station).toHaveValue("AKE");
        return;
      }
      await fuel.fill("78");
      await fuel.blur();
      await expect.poll(async () => (await records(page))[0]?.draft.total_usable_fuel_gal).toBe(78);
      const [saved] = await records(page);
      expect((await working(page)).project.id).toBe(before.id);
      const b = { ...calculatedRecord(), checkpoint: null };
      if (action === "interrupted") await put(page, [{ id: saved.id, replacedToken: saved.token }, b]);
      await page.reload();
      await expect(fuel).toHaveValue("78");
      await expect(station).toHaveValue("AKE");
      expect((await working(page)).project).toEqual(saved.draft);
      const restored = await working(page);
      expect(restored.durableToken).toBe(saved.token);
      expect(restored.last_calculation.project).toEqual(saved.lastCalculation.project);
      expect(restored.last_calculation.outcome.sections).toEqual(saved.lastCalculation.outcome.sections);
      expect(restored.last_calculation.outcome.project_id).toBe(saved.id);
      expect((await records(page)).map(row => row.id)).toEqual([action === "interrupted" ? b.id : saved.id]);
      await save(page, "A");
      expect((await records(page)).filter(row => row.checkpoint).map(row => row.checkpoint.name)).toEqual(["A"]);
      return;
    }
    await observeProjectEdits(page, "updateProject", true);
    await fuel.fill("78");
    await fuel.blur();
    await page.evaluate(() => (window as any).projectEdits.runTimers());
    await expect.poll(() => page.evaluate(() => (window as any).projectEdits.count)).toBe(1);
    if (action === "edit route") {
      await page.getByRole("button", { name: "経路を編集", exact: true }).click();
      await page.evaluate(() => (window as any).projectEdits.release());
      await expect(page.getByRole("list", { name: "経路リスト" })).toBeVisible();
      return;
    }
    await fuel.fill("");
    await expect.poll(() => page.evaluate(() => (window as any).projectEdits.pending.size)).toBeGreaterThan(0);
    await page.evaluate(() => {
      const edits = (window as any).projectEdits;
      edits.runTimers();
      edits.release();
    });
    await expect.poll(async () => (await working(page)).project.id).not.toBe(before.id);
    await expect(fuel).toHaveValue("");
    expect((await records(page))[0].draft.total_usable_fuel_gal).toBe(78);
    expect((await working(page)).project.total_usable_fuel_gal).toBe(78);
    await page.reload();
    await expect(fuel).toHaveValue("78");
  });
}

test("quota evicts only Weather cache, preserves last good records, and notifies failure", { tag: "@local-manual" }, async ({ page }) => {
  await openCalculatedProject(page); await save(page, "Safe");
  const before = (await records(page))[0];
  await page.evaluate(async () => {
    for (const name of ["autonavlog.weather.fixture", "unrelated-cache"]) {
      const cache = await caches.open(name); await cache.put("/sample", new Response("data"));
    }
    const original = IDBObjectStore.prototype.put;
    (window as any).restorePut = () => { IDBObjectStore.prototype.put = original; };
    IDBObjectStore.prototype.put = function () { throw new DOMException("injected quota", "QuotaExceededError"); };
  });
  await page.getByLabel("FUEL gal", { exact: true }).fill("73");
  await expect(page.getByRole("alert")).toContainText(/保存/);
  expect(await page.evaluate(() => caches.keys())).toEqual(["unrelated-cache"]);
  expect((await records(page))[0]).toEqual(before);
  await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("73");
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await page.evaluate(() => (window as any).restorePut());
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(73);
  expect((await records(page))[0].lastCalculation).toEqual(before.lastCalculation);
});

test("#774 sorts saved projects across all six sort orders locally", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  const sample = calculatedRecord("ftd-with-terrain");
  const inbound = calculatedRecord("inbound");
  const rows = [
    ["Bravo 1224", "06-20", "2026-12-04T00:00:00.000002Z"],
    ["Alpha 0915", "06-20", "2026-12-04T00:00:00.000001Z"],
    ["Charlie 0707", "04-10", "2026-12-02T00:00:00Z"],
    ["Delta 0301", "11-05", "2026-12-01T00:00:00Z"],
  ].map(([name, date, updatedAt], index) => {
    const id = crypto.randomUUID();
    const project = { ...(index === 1 ? inbound : sample).draft, id, name, updated_at: updatedAt,
      flight_date: `2026-${date}`, planned_departure_time_jst: `2026-${date}T09:00:00+09:00` };
    return { ...sample, id, token: crypto.randomUUID(), updatedAt, draft: { ...project }, checkpoint: project, lastCalculation: null };
  });
  rows[0].draft.flight_date = "2026-01-01";
  rows[0].draft.planned_departure_time_jst = "2026-01-01T09:00:00+09:00";
  rows[2].schemaVersion = 1;
  delete rows[2].updatedAt;
  const loop = calculatedRecord("visual-cp");
  loop.draft.name = loop.checkpoint.name = rows[0].checkpoint.name;
  loop.updatedAt = loop.draft.updated_at = loop.checkpoint.updated_at = "2026-12-03T00:00:00Z";
  loop.lastCalculation = null;
  await put(page, [...rows, loop]);
  await page.reload();
  await enterImportWorkflow(page);
  await openProjectMenu(page);
  await page.setViewportSize({ width: 320, height: 440 });
  const headings = page.locator(".saved-project-pair");
  const names = page.locator(".saved-project-name");
  const loopRow = page.locator(`[data-project-open="${loop.id}"]`);
  const example = page.locator(`[data-project-open="${rows[0].id}"]`);
  const updatedDate = /^更新 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/;
  await expect(example.locator("span")).toHaveText(["Bravo 1224", "計画日 2026-06-20"]);
  const before = await records(page);
  const ids = [...rows, loop].map(row => row.id);
  const expectOrder = async (indices: number[]) => {
    const actual = await page.locator("[data-project-open]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-project-open")));
    expect(actual).toEqual(indices.map(i => ids[i]));
  };
  await expectOrder([4, 3, 2, 0, 1]);
  const direction = page.getByRole("button", { name: /^並び順/ });
  const list = page.getByRole("list", { name: "保存済みプロジェクト一覧" });
  const tabs = page.getByRole("radiogroup", { name: "並び替え項目" }).locator("label > span");
  await expect(tabs).toHaveText(["名称", "計画日", "更新日時"]);
  const byName = page.getByRole("radio", { name: "名称" });
  await expect(byName).toBeChecked();
  await expect(direction).toHaveText("降順");
  const boxes = await tabs.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
  for (const box of boxes) {
    expect(Math.abs(box.width - boxes[0].width)).toBeLessThan(1);
    expect(box.height).toBe(boxes[0].height);
    expect(box.top).toBe(boxes[0].top);
  }
  await expect(headings).toHaveText(["RJFM ↔ RJFM", "RJFM ↔ RJFS"]);
  const loopToggle = list.getByRole("button", { name: "RJFM ↔ RJFM 1件" });
  const pairToggle = list.getByRole("button", { name: "RJFM ↔ RJFS 4件" });
  await expect(loopToggle).toHaveAttribute("aria-expanded", "true");
  await expect(pairToggle).toHaveAttribute("aria-expanded", "true");
  const headingHeight = await loopToggle.evaluate(button => button.offsetHeight);
  expect(headingHeight).toBeGreaterThanOrEqual(28);
  expect(headingHeight).toBeLessThanOrEqual(32);
  expect(await example.evaluate(button => button.offsetHeight)).toBeLessThanOrEqual(56);
  const deleteSize = await list.locator("[data-project-delete]").first().evaluate(button => Math.min(button.offsetWidth, button.offsetHeight));
  expect(deleteSize).toBeGreaterThanOrEqual(44);
  await loopToggle.press("Enter");
  await expect(loopToggle).toBeFocused();
  await expect(loopRow).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(pairToggle).toBeFocused();
  const controls = await direction.boundingBox();
  await list.evaluate(element => { element.scrollTop = 50; });
  await expect(list).toHaveJSProperty("scrollTop", 50);
  for (const [axis, ascending, indices] of [
    ["更新日時", true, [3, 2, 4, 1, 0]], ["計画日", true, [2, 0, 1, 3, 4]],
    ["計画日", false, [4, 3, 0, 1, 2]], ["名称", false, [4, 3, 2, 0, 1]],
    ["名称", true, [4, 1, 0, 2, 3]], ["更新日時", false, [0, 1, 4, 2, 3]],
  ] as const) {
    await page.getByRole("radio", { name: axis }).check();
    const label = ascending ? "昇順" : "降順";
    if (await direction.textContent() !== label) await direction.press("Space");
    await expect(direction).toHaveText(label);
    await expectOrder(indices);
    await expect(example.locator("span")).toHaveText(["Bravo 1224", axis === "更新日時" ? updatedDate : "計画日 2026-06-20"]);
    if (axis === "名称") {
      await expect(headings).toHaveText(["RJFM ↔ RJFM", "RJFM ↔ RJFS"]);
      await expect(loopToggle).toHaveAttribute("aria-expanded", "false");
      await expect(loopRow).toBeHidden();
    } else {
      await expect(headings).toHaveCount(0);
      await expect(list.locator("[data-project-open]:visible")).toHaveCount(5);
    }
    await expect(list).toHaveJSProperty("scrollTop", 50);
    expect(await direction.boundingBox()).toEqual(controls);
  }
  expect(await records(page)).toEqual(before);
  const target = page.locator(`[data-project-open="${rows[2].id}"]`);
  await target.press("Enter");
  await expect(page.getByLabel("DATE", { exact: true })).toHaveValue("2026-04-10");
  await expect(page.getByRole("button", { name: "プロジェクトメニュー" })).toBeFocused();
  await openProjectMenu(page);
  await expect(target).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("radio", { name: "更新日時", exact: true })).toBeChecked();
  await expect(loopRow).toBeVisible();
  const remove = page.locator(`[data-project-delete="${rows[0].id}"]`);
  page.once("dialog", dialog => dialog.dismiss());
  await remove.press("Enter");
  await expect(remove).toBeFocused();
  await expect(names).toHaveCount(5);
  page.once("dialog", dialog => dialog.accept());
  await remove.press("Enter");
  await expect(names).toHaveCount(4);
  await expect(target).toHaveAttribute("aria-current", "true");
  await expect(page.locator(`[data-project-open="${rows[1].id}"]`)).toBeFocused();
  await expect(loopRow).toHaveCount(1);
  await expect(remove).toHaveCount(0);
  await byName.check();
  await expect(loopToggle).toHaveAttribute("aria-expanded", "false");
  await loopToggle.press("Space");
  await expect(loopToggle).toBeFocused();
  await expect(loopRow).toBeVisible();
  const remaining = list.getByRole("button", { name: "RJFM ↔ RJFS 3件" });
  await remaining.click();
  await expect(target).toBeHidden();
  page.once("dialog", dialog => dialog.accept());
  await page.locator(`[data-project-delete="${loop.id}"]`).press("Enter");
  await expect(loopToggle).toHaveCount(0);
  await expect(remaining).toBeFocused();
  await expect(remaining).toBeInViewport();
  await expect(remaining).toHaveAttribute("aria-expanded", "false");
  await remaining.press("Space");
  await expect(target).toHaveAttribute("aria-current", "true");
  await remaining.press("Enter");
  await expect(target).toBeHidden();
  await page.reload();
  await openProjectMenu(page);
  await expect(byName).toBeChecked();
  await expect(direction).toHaveText("降順");
  await expect(remaining).toHaveAttribute("aria-expanded", "true");
  await expect(target).toBeVisible();
});

test("migration and corruption are isolated per Project, originals survive failed migration writes", { tag: "@local-manual" }, async ({ page }) => {
  await start(page); await confirm(page); await save(page, "Good");
  const good = (await records(page))[0];
  const old = structuredClone(good), corrupt = structuredClone(good);
  old.schemaVersion = 1; delete old.updatedAt;
  old.id = old.draft.id = old.checkpoint.id = crypto.randomUUID();
  old.token = crypto.randomUUID(); old.draft.name = old.checkpoint.name = "Old";
  corrupt.id = corrupt.draft.id = corrupt.checkpoint.id = crypto.randomUUID();
  corrupt.schemaVersion = 999;
  await put(page, [old, corrupt]);
  await page.goto("/");
  await enterImportWorkflow(page); // fresh navigation, explicit selection only
  const warning = page.getByRole("group", { name: "Good", exact: true }).getByRole("alert");
  await expect(warning).toContainText("この端末で読み込めません");
  expect((await records(page)).find(row => row.id === corrupt.id)).toEqual(corrupt);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    (window as any).restorePut = () => { IDBObjectStore.prototype.put = original; };
    IDBObjectStore.prototype.put = function () { throw new DOMException("quota", "QuotaExceededError"); };
  });
  await openProjectMenu(page);
  await page.locator(`[data-project-open="${old.id}"]`).click();
  await expect(page.getByRole("alert").filter({ hasText: "端末への保存に失敗" })).toBeVisible();
  expect((await records(page)).find(row => row.id === old.id)).toEqual(old);
  expect((await working(page)).project).toBeNull();
  await page.evaluate(() => (window as any).restorePut());
  await load(page, old.id);
  expect((await records(page)).find(row => row.id === old.id).schemaVersion).toBe(2);
  await load(page, good.id);
  await expect(warning).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.getByRole("button", { name: "NAV LOGを作る", exact: true })).toBeInViewport({ ratio: 1 });
  await save(page, "Still usable");
  expect((await records(page)).find(row => row.id === corrupt.id)).toEqual(corrupt);
});


test("Forecast snapshot loads with its pinned Run and provenance without calculation or Weather cache", { tag: "@local-manual" }, async ({ page, context }) => {
  const record = calculatedRecord("msm");
  await context.route("**/weather/**", route => route.abort());
  await page.addInitScript(trackCalculationRequests);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.storage, "persist", { value: () => Promise.reject(new Error("denied")) });
  });
  await start(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await put(page, [record]);
  await page.goto("/");
  await enterImportWorkflow(page);
  await expect(page.locator(".saved-project-name")).toHaveCount(1);
  expect(await page.evaluate(() => caches.keys())).toEqual([]);
  await load(page, record.id);
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const restored = await working(page);
  expect(restored.project.selected_forecast_run_id).toBe(record.draft.selected_forecast_run_id);
  expect(restored.last_calculation.forecast_metadata).toEqual(record.lastCalculation.forecast_metadata);
  expect((await records(page))[0].lastCalculation).toEqual(record.lastCalculation);
  expect(await page.evaluate(() => (window as any).calculateRequests)).toBe(0);
});

test("a stale selector cannot delete a Project updated by another tab", { tag: "@local-main" }, async ({ page, context }) => {
  await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
  await expectCalculatedSea(page);
  await save(page, "Shared");
  const saved = (await records(page))[0];
  const other = await context.newPage();
  await start(other);
  expect((await working(other)).project).toBeNull();
  await expect(other.locator(".saved-project-name")).toHaveCount(1);
  await page.getByLabel("FUEL gal", { exact: true }).fill("74");
  await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(74);
  other.on("dialog", dialog => dialog.accept());
  await openProjectMenu(other);
  await other.locator(`[data-project-delete="${saved.id}"]`).click();
  await expect(other.getByRole("alert")).toContainText("別のタブでプロジェクトが更新または削除されています。編集内容を確認してから開き直してください。");
  const edited = (await records(page))[0];
  expect(edited.draft.total_usable_fuel_gal).toBe(74);
  expect(edited.token).not.toBe(saved.token);
  expect(edited.lastCalculation).toEqual(saved.lastCalculation);
  await page.close();
  await other.reload();
  await expect(other.locator(".saved-project-name")).toHaveCount(1);
  await openProjectMenu(other);
  await other.locator(`[data-project-delete="${saved.id}"]`).click();
  await expect.poll(async () => (await records(other)).length).toBe(0);
});

for (const edit of ["navlog", "pattern", "continued-navlog"] as const) {
test(`failed updateAndRecalculate (${edit}) commits session recovery and can autosave after reload`, { tag: "@local-manual" }, async ({ page }) => {
  // Fail inside Python calculation, after the real update has committed its validated draft.
  await page.route("**/assets/local.worker-*.js", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const initialization = 'local_application = LocalApplication(Path("/home/pyodide/data"))';
    expect(source).toContain(initialization);
    await route.fulfill({ response, body: source.replace(initialization, `${initialization}
_original_calculate = local_application.app._calculate_outcome
def _fail_recalculation(*args, **kwargs):
    if local_path == "updateAndRecalculate":
        from autonavlog.web.facade import WebApplicationError
        raise WebApplicationError("TEST_CALCULATION_FAILED", "Injected calculation failure")
    return _original_calculate(*args, **kwargs)
local_application.app._calculate_outcome = _fail_recalculation
`) });
  });
  const continued = edit === "continued-navlog";
  if (continued) {
    await page.route("https://cyberjapandata.gsi.go.jp/xyz/dem*/**", route => route.fulfill({ status: 404 }));
    await openCalculatedProject(page, { ...calculatedRecord(), checkpoint: null });
  } else {
    await openCalculatedProject(page); await save(page, "Failure recovery");
  }
  const before = (await records(page))[0];
  if (continued) await put(page, [{ id: before.id, replacedToken: before.token }]);
  const field = () => edit !== "pattern"
    ? page.locator(".nav-log-table").getByLabel(/手動TAS$/).first()
    : page.getByLabel("今回採用する場周経路高度");
  const value = edit !== "pattern" ? "120" : "1400";
  await field().fill(value);
  await field().blur();
  const failureNotice = edit !== "pattern"
    ? page.locator(".nav-log-edit-status")
    : page.locator("#app-notification-region").getByRole("alert");
  await expect(failureNotice).toContainText("Injected calculation failure");
  const failed = (await records(page))[0];
  expect(failed.token).not.toBe(before.token);
  expect(failed.draft.sections).not.toEqual(before.draft.sections);
  const expectedCalculation = structuredClone(before.lastCalculation);
  if (continued) {
    expect(failed.id).not.toBe(before.id);
    expectedCalculation.project.id = expectedCalculation.outcome.project_id = failed.id;
  }
  expect(failed.lastCalculation).toEqual(expectedCalculation);
  await expect.poll(async () => (await working(page)).durableToken).toBe(failed.token);
  expect((await working(page)).project).toEqual(failed.draft);
  await expect(field()).toHaveValue(value);
  await page.reload();
  await expect(field()).toHaveValue(value);
  expect((await working(page)).durableToken).toBe(failed.token);
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await fuel.fill("72");
  await fuel.blur();
  await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(72);
  const after = (await records(page))[0];
  expect(after.token).not.toBe(failed.token);
  expect(after.lastCalculation).toEqual(expectedCalculation);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
}

test("#529 new and load compare live edits with the checkpoint after automatic terrain acquisition", { tag: "@local-main" }, async ({ page, context }) => {
  let releaseTile!: () => void;
  const gate = new Promise<void>(resolve => { releaseTile = resolve; });
  const png = readFileSync(resolve("e2e/fixtures/terrain/dem-signed.png"));
  await context.route("**/xyz/dem_png/**", async route => {
    await gate;
    await route.fulfill({ contentType: "image/png", body: png });
  });
  await start(page);
  await page.locator("#route-file").setInputFiles(resolve("e2e/fixtures/terrain/sea-route.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("気象モード").selectOption("FTD");
  for (const input of await page.locator('input[aria-label$="出発Legの計画高度"]').all()) {
    await input.fill("2500"); await input.blur();
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await save(page, "Pending terrain");
  const [saved] = await records(page);
  releaseTile();
  await expectCalculatedSea(page);
  const terrain = (await records(page))[0].draft.metadata.sea;
  expect(terrain).not.toEqual(saved.checkpoint.metadata.sea);

  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  const open = page.locator("[data-project-open][aria-current]");
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  expect(dialogs).toHaveLength(0);
  const reopened = (await records(page))[0];
  expect(reopened.draft.metadata.sea).toEqual(terrain);
  expect(reopened.checkpoint).toEqual(saved.checkpoint);
  expect(reopened.lastCalculation).toEqual(saved.lastCalculation);

  const fuel = page.getByLabel("FUEL gal", { exact: true });
  const original = await fuel.inputValue();
  await fuel.fill("");
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(fuel).toHaveValue("");
  expect(dialogs).toHaveLength(1);
  await fuel.fill("74");
  await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(74);
  await observeProjectEdits(page, "updateProject");
  await fuel.fill(original);
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  expect(dialogs).toHaveLength(1);
  expect((await records(page))[0].draft.total_usable_fuel_gal).toBe(Number(original));
  await page.evaluate(() => (window as any).projectEdits.restore());
  await page.getByRole("button", { name: "経路を編集", exact: true }).click();
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  expect(dialogs).toHaveLength(1);
  expect((await records(page))[0].checkpoint).toEqual(saved.checkpoint);
});

const touchTest = test.extend({ hasTouch: true });
touchTest("#529 switching saved projects prompts only for the edits that the switch discards", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  const first = calculatedRecord();
  const second = calculatedRecord();
  await put(page, [first, second]);
  await page.reload();
  await enterImportWorkflow(page);
  await load(page, first.id);
  let accept = false;
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await (accept ? dialog.accept() : dialog.dismiss()); });
  const open = page.locator(`[data-project-open="${first.id}"]`);
  const saved = page.getByRole("radio", { name: "更新日時" });
  await openProjectMenu(page);
  expect((await working(page)).project.id).toBe(first.id);

  await saved.focus();
  await expect(saved).toBeFocused();
  await saved.evaluate(select => {
    document.addEventListener("pointerup", () => select.blur(), { once: true });
  });
  await page.locator(`[data-project-open="${second.id}"]`).tap();
  await expect.poll(async () => (await working(page)).project.id).toBe(second.id);
  expect(dialogs).toHaveLength(0);
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await fuel.fill("");
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  await expect(fuel).toHaveValue("");
  expect(dialogs).toHaveLength(1);
  expect((await working(page)).project.id).toBe(second.id);
  await fuel.fill("74");
  await expect.poll(async () => (await records(page)).find(row => row.id === second.id)?.draft.total_usable_fuel_gal).toBe(74);
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  expect(dialogs).toHaveLength(2);
  await expect(fuel).toHaveValue("74");
  accept = true;
  await load(page, first.id);
  expect(dialogs).toHaveLength(3);
  await expect(fuel).toHaveValue(String(first.checkpoint.total_usable_fuel_gal));
});

test("#358 checkpoint load confirms only discarded edits and survives reload, pending input and explicit save", { tag: "@local-main" }, async ({ page }) => {
  await start(page); await confirm(page, "FTD");
  await save(page, "Checkpoint route");
  const saved = (await records(page))[0];
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  const open = page.locator("[data-project-open][aria-current]");
  let accept = false;
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await (accept ? dialog.accept() : dialog.dismiss()); });
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  expect(dialogs).toEqual([]);
  await fuel.fill("76");
  await expect.poll(async () => (await records(page))[0].draft.total_usable_fuel_gal).toBe(76);
  await page.reload();
  await expect(fuel).toHaveValue("76");
  const beforeCancel = (await records(page))[0];
  await openProjectMenu(page);
  await open.click();
  await expect.poll(() => dialogs.length).toBe(1);
  await expect(open).toBeEnabled();
  await expect(fuel).toHaveValue("76");
  expect((await records(page))[0]).toEqual(beforeCancel);
  await calculate(page);
  const calculated = (await records(page))[0].lastCalculation;
  expect(calculated.project.total_usable_fuel_gal).toBe(76);
  accept = true;
  await openProjectMenu(page);
  await open.click();
  await expect(fuel).toHaveValue("90");
  await expect.poll(async () => (await records(page))[0].draft).toEqual(saved.checkpoint);
  expect((await records(page))[0].lastCalculation).toEqual(calculated);
  await expect(page.getByRole("status").filter({ hasText: "入力が変更されているため再計算してください" })).toBeVisible();
  await page.reload();
  await expect(fuel).toHaveValue("90");
  const count = dialogs.length;
  await openProjectMenu(page);
  await open.click();
  await expect(open).toBeEnabled();
  expect(dialogs).toHaveLength(count);
  await observeProjectEdits(page, "updateProject");
  // Keep the autosave debounce pending while the user discards the input.
  await fuel.fill("");
  expect(await page.evaluate(() => (window as any).projectEdits.pending.size)).toBeGreaterThan(0);
  await openProjectMenu(page);
  await open.click();
  await expect(fuel).toHaveValue("90");
  expect(dialogs).toHaveLength(count + 1);
  await expect(open).toBeEnabled();
  await page.evaluate(() => (window as any).projectEdits.runTimers());
  expect(await page.evaluate(() => (window as any).projectEdits.count)).toBe(0);
  expect((await records(page))[0].draft.total_usable_fuel_gal).toBe(90);
  await page.evaluate(() => (window as any).projectEdits.restore());
  await fuel.fill("82");
  await save(page, "New checkpoint");
  await fuel.fill("71");
  await openProjectMenu(page);
  await open.click();
  await expect(fuel).toHaveValue("82");
  await page.reload();
  await expect(fuel).toHaveValue("82");
  expect((await records(page))[0].checkpoint.total_usable_fuel_gal).toBe(82);
});


for (const operation of ["updateProject", "updateAndRecalculate"] as const) {
  test(`#358 load drains ${operation} and prevents delayed edits from returning`, { tag: "@local-main" }, async ({ page }) => {
    if (operation === "updateAndRecalculate") await openCalculatedProject(page);
    else { await start(page); await confirm(page, "FTD"); }
    await save(page, "Pending work");
    const saved = (await records(page))[0];
    await observeProjectEdits(page, operation, true);
    const field = operation === "updateProject"
      ? page.getByLabel("FUEL gal", { exact: true })
      : page.locator(".nav-log-table").getByLabel(/手動TAS$/).first();
    const originalValue = await field.inputValue();
    await field.fill(operation === "updateProject" ? "76" : "120");
    if (operation === "updateAndRecalculate") await field.press("Enter");
    await expect.poll(() => page.evaluate(() => (window as any).projectEdits.pending.size)).toBeGreaterThan(0);
    await page.evaluate(() => (window as any).projectEdits.runTimers());
    await expect.poll(() => page.evaluate(() => Boolean((window as any).projectEdits.release))).toBe(true);
    // A second input is still queued while the first worker request is held.
    await field.fill(operation === "updateProject" ? "72" : "125");
    if (operation === "updateAndRecalculate") await field.press("Enter");
    await expect.poll(() => page.evaluate(() => (window as any).projectEdits.pending.size)).toBeGreaterThan(0);
    page.once("dialog", dialog => dialog.accept());
    const open = page.locator("[data-project-open][aria-current]");
    await openProjectMenu(page);
    await open.click();
    await expect(open).toBeDisabled();
    await page.evaluate(() => (window as any).projectEdits.release());
    await expect(open).toBeEnabled();
    await expect(field).toHaveValue(originalValue);
    // Release any surviving edit timer and verify it did not call the Worker.
    await page.evaluate(() => (window as any).projectEdits.runTimers());
    expect(await page.evaluate(() => (window as any).projectEdits.count)).toBe(1);
    expect((await records(page))[0].draft).toEqual(saved.checkpoint);
    await page.evaluate(() => (window as any).projectEdits.restore());
    await page.reload();
    await expect(field).toHaveValue(originalValue);
    expect((await records(page))[0].draft).toEqual(saved.checkpoint);
  });
}

test("#293 automatic name migration preserves checkpoint, calculation and session input", { tag: "@local-main" }, async ({ page }) => {
  await openCalculatedProject(page);
  await openProjectMenu(page);
  const field = page.getByLabel("プロジェクト", { exact: true });
  const automaticName = "FTD_RJFM-RJFS_米ノ津-玉名-大牟田";
  await expect(field).toHaveValue(automaticName);
  await save(page, automaticName);
  const [original] = await records(page);
  const old = structuredClone(original);
  for (const project of [old.draft, old.checkpoint, old.lastCalculation.project]) {
    project.name = `${project.flight_date}_RJFM-RJFS`;
    project.metadata.project_name_auto = true;
    project.metadata.project_name_generated = project.name;
    delete project.metadata.project_name_format;
    delete project.metadata.project_name_base;
  }
  await put(page, [old]);
  await page.evaluate(({ old, key }) => {
    const session = JSON.parse(sessionStorage.getItem(key)!);
    session.working.project = old.draft;
    session.working.last_calculation = old.lastCalculation;
    session.projectName = old.draft.name;
    sessionStorage.setItem(key, JSON.stringify(session));
  }, { old, key: sessionKey });
  await page.reload();
  await expect(field).toHaveValue(automaticName);
  await expect(page.locator(`[data-project-open="${old.id}"] .saved-project-name`)).toHaveText(automaticName);
  expect(await records(page)).toEqual([old]); // lazy read does not rewrite durable data
  await load(page, old.id);
  await expect(page.getByRole("button", { name: "プロジェクトメニュー", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(field).toHaveValue(automaticName);
  await expect(page.locator(".nav-log-table")).toBeVisible();
  // Opening already-current work can be a no-op; an ordinary save commits
  // the migrated representation and performs its usual revision increment.
  await save(page, automaticName);
  const [migrated] = await records(page);
  expect(migrated.id).toBe(old.id);
  expect(migrated.draft.revision).toBe(old.draft.revision + 1);
  expect(migrated.checkpoint.name).toBe(automaticName);
  expect(migrated.lastCalculation.outcome).toEqual(old.lastCalculation.outcome);
  expect(migrated.lastCalculation.calculation_fingerprint).toBe(old.lastCalculation.calculation_fingerprint);
  // Another tab can save the offered name after this tab last presented it.
  const competing = structuredClone(migrated);
  competing.id = crypto.randomUUID();
  competing.token = crypto.randomUUID();
  competing.draft.id = competing.id;
  competing.checkpoint.id = competing.id;
  competing.draft.metadata.project_name_auto = false;
  competing.checkpoint.metadata.project_name_auto = false;
  competing.lastCalculation = null;
  await put(page, [competing]);
  await save(page, automaticName);
  await expect(field).toHaveValue(`${automaticName}_2`);
  const saved = (await records(page)).find(record => record.id === migrated.id);
  expect(saved.checkpoint.name).toBe(`${automaticName}_2`);
  expect(saved.checkpoint.metadata.project_name_auto).toBe(true);
});


test("#280 #465 saved CUT seconds and legacy Last Calculation reopen without recalculation", { tag: "@local-main" }, async ({ page, browser }) => {
  await openCalculatedProject(page);
  await save(page, "CUT compatibility");
  const saved = (await records(page))[0];
  const calculated = (await working(page)).last_calculation;
  const values = calculated.outcome.display_rows
    .filter((row: any) => row.row_type === "PHYSICAL_LEG_SUMMARY")
    .map((row: any) => row.thirty_degree_cut_seconds === null ? "—" : String(row.thirty_degree_cut_seconds));
  expect(values.some((value: string) => /^\d+$/.test(value))).toBe(true);
  await page.reload();
  await openProjectMenu(page);
  await expect(page.locator(".saved-project-control")).toBeVisible();
  await page.workers()[0]!.evaluate(() => {
    self.addEventListener("message", event => {
      if (event.data?.argumentList?.[0]?.value === "calculate") throw Error("Unexpected calculation on load");
    });
  });
  await load(page, saved.id);
  await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(values);
  expect((await working(page)).last_calculation.outcome).toEqual(calculated.outcome);
  const alternate = structuredClone(saved);
  alternate.id = crypto.randomUUID();
  alternate.lastCalculation = null;
  for (const project of [alternate.draft, alternate.checkpoint]) {
    project.id = alternate.id; project.name = "CUT alternate";
  }
  await put(page, [alternate]);
  await page.reload();
  await load(page, alternate.id);
  const legacy = structuredClone(saved);
  for (const row of legacy.lastCalculation.outcome.display_rows) row.thirty_degree_cut_seconds = 999;
  await put(page, [legacy]);
  await load(page, saved.id);
  await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(values);
  expect((await working(page)).last_calculation).toEqual(calculated);
  // A separate device restores a transferred legacy record through the same repository path.
  const other = await browser.newContext();
  try {
    await blockDevCloud(other);
    await blockApi(other);
    const second = await other.newPage();
    await start(second);
    await put(second, [legacy]);
    await second.reload();
    await load(second, saved.id);
    await expect(second.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(values);
    expect((await working(second)).last_calculation).toEqual(calculated);
  } finally { await other.close(); }
  await load(page, alternate.id);
  for (const row of legacy.lastCalculation.outcome.display_rows) delete row.thirty_degree_cut_seconds;
  await put(page, [legacy]);
  await load(page, saved.id);
  await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(values);
  // Other planning data survives the older schema exactly.
  expect((await working(page)).last_calculation.outcome.sections).toEqual(saved.lastCalculation.outcome.sections);
  // A valid near-zero hold (0.0307 s) rounds to 0; the first parent is unavailable.
  const zero = structuredClone(saved);
  const zeroOutcome = zero.lastCalculation.outcome;
  const parents = zeroOutcome.display_rows.filter((row: any) => row.row_type === "PHYSICAL_LEG_SUMMARY");
  const startIndex = zeroOutcome.sections.findIndex((zone: any) => zone.sequence === parents[1].source_result_sequence);
  const setAdopted = (zone: any, key: string, value: number) => {
    zone[key] = { ...zone[key], automatic_value: value, automatic_status: "AUTO",
      manual_override: null, adopted_source: "AUTOMATIC" };
  };
  for (const key of ["true_course_deg", "magnetic_heading_deg", "variation_deg_east"]) {
    setAdopted(zeroOutcome.sections[startIndex - 1], key, 0);
  }
  const first = zeroOutcome.sections[startIndex];
  for (const [key, value] of Object.entries({ magnetic_course_deg: 53.6, magnetic_heading_deg: 53.6,
    variation_deg_east: 0, tas_kt: 120, wind_speed_kt: 0, wind_direction_deg_from: 0 })) {
    setAdopted(first, key, value);
  }
  for (const zone of zeroOutcome.sections.filter((zone: any) => zone.section_id === first.section_id)) {
    setAdopted(zone, "zone_distance_nm", 5);
  }
  await put(page, [zero]);
  await load(page, saved.id);
  await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell").nth(0)).toHaveText("—");
  await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell").nth(1)).toHaveText("0");
});

test("#319 #541 Project JSON transfers saved Project inputs into independent saved Projects", { tag: "@local-main" }, async ({ page, browser }) => {
  await start(page);
  await confirm(page, "FTD");
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.getByRole("button", { name: "JSONファイルから追加", exact: true })).toHaveCount(0);
  }
  await expect.poll(async () => (await working(page)).project?.weather_mode).toBe("FTD");
  await expect(page.getByRole("button", { name: "プロジェクトJSONをダウンロード", exact: true })).toHaveCount(0);
  await save(page, "route");
  const downloadPromise = page.waitForEvent("download");
  await exportSaved(page);
  const download = await downloadPromise;
  const content = readFileSync((await download.path())!);
  const exported = JSON.parse(content.toString());
  await expect(page.getByRole("button", { name: "プロジェクトJSONをコピー", exact: true })).toHaveCount(0);
  expect(exported.format).toBe("navmate.project");
  expect(exported.inputs.weather_mode).toBe("FTD");
  expect(exported.inputs.id).toBeUndefined();
  expect(exported.inputs.selected_forecast_run_id).toBeUndefined();
  const source = await working(page);
  expect(source.outcome).toBeNull();
  const receiver = await browser.newContext({ baseURL: new URL(page.url()).origin });
  await blockApi(receiver);
  const target = await receiver.newPage();
  try {
    await start(target);
    // A pending map route is kept across success, cancellation, and rejection.
    await target.locator("#route-file").setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
    await expect(target.getByRole("button", { name: "経路を確定", exact: true })).toBeEnabled();
    const before = await target.evaluate(key => JSON.parse(sessionStorage.getItem(key)!), sessionKey);
    await target.setViewportSize({ width: 390, height: 844 });
    const menu = target.getByRole("button", { name: /^その他/ });
    const control = target.getByRole("button", { name: "Projectをインポート" });
    await menu.click();
    await expect(control).toBeVisible();
    await expect(target.getByRole("button", { name: "Projectをエクスポート" })).toBeVisible();
    await control.focus();
    const keyboardPicker = target.waitForEvent("filechooser");
    await target.keyboard.press("Enter");
    await (await keyboardPicker).setFiles([]);
    expect(await records(target)).toHaveLength(0);
    await menu.click();
    const picker = target.waitForEvent("filechooser");
    await control.click();
    await (await picker).setFiles({ name: "project.json", mimeType: "application/json", buffer: content });
    await expect(target.getByRole("status").filter({ hasText: "1件のProjectをインポートしました" })).toBeVisible();
    const first = await records(target);
    expect(first).toHaveLength(1);
    expect(first[0].id).not.toBe(source.project.id);
    expect(first[0].lastCalculation).toBeNull();
    expect((await working(target)).project).toBeNull();
    expect(await target.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).mapRouteDraft, sessionKey)).toEqual(before.mapRouteDraft);
    const file = target.locator('input[type=file][accept*="json"]');
    const upload = (data: unknown) => file.setInputFiles({ name: "test.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)) });
    await upload({ ...exported, version: 999 });
    await expect(target.getByRole("alert")).toContainText("ファイルを読み込めませんでした");
    expect(await records(target)).toEqual(first);
    await upload({ ...exported, inputs: { ...exported.inputs, name: "another" } });
    await expect(target.getByRole("status").filter({ hasText: "重複1件" })).toBeVisible();
    const reordered = structuredClone(exported);
    reordered.inputs.route_nodes.reverse();
    reordered.inputs.sections.reverse();
    await upload({ format: "navmate.projects", version: 1, projects: [exported, reordered] });
    await expect(target.getByRole("status").filter({ hasText: "重複2件・不正0件" })).toBeVisible();
    expect(await records(target)).toEqual(first);
    const different = { ...exported, inputs: { ...exported.inputs, pilot_name: "different" } };
    await upload({ format: "navmate.projects", version: 1, projects: [exported, {}, different, different] });
    await expect(target.getByRole("status").filter({ hasText: "重複2件・不正1件" })).toBeVisible();
    expect((await records(target)).map(row => row.checkpoint.name).sort()).toEqual(["route", "route (2)"]);
    const batch = target.waitForEvent("download");
    await exportSaved(target, 2);
    const collection = JSON.parse(readFileSync((await (await batch).path())!, "utf8"));
    expect(collection.format).toBe("navmate.projects");
    expect(collection.projects).toHaveLength(2);
    await upload(collection);
    await expect(target.getByRole("status").filter({ hasText: "重複2件・不正0件" })).toBeVisible();
    await upload({ format: "autonavlog.navlog", version: 1 });
    await expect(target.getByRole("alert")).toContainText("旧NAV LOG形式");
    expect(await records(target)).toHaveLength(2);
    await target.setViewportSize({ width: 1440, height: 1000 });
    const { id: targetId, checkpoint } = first[0];
    const other = (await records(target)).find(row => row.id !== targetId);
    await put(target, [{ ...other, updatedAt: "2099-01-01T00:00:00Z" }]);
    target.once("dialog", dialog => dialog.accept());
    await load(target, targetId);
    await expect(target.getByLabel("気象モード")).toHaveValue("FTD");
    await target.reload();
    await expect(target.getByRole("button", { name: "プロジェクトメニュー", exact: true })).toBeVisible({ timeout: 120_000 });
    expect((await working(target)).project.id).toBe(targetId);
    await calculate(target, targetId);
    expect((await records(target)).find(row => row.id === other.id).lastCalculation).toBeNull();
    const calculated = (await records(target)).find(record => record.id === targetId)!.lastCalculation;
    const clockTime = new Date("2026-09-11T03:00:00Z");
    await target.clock.install({ time: clockTime });
    await target.clock.pauseAt(new Date(clockTime.getTime() + 1000));
    // Commit before clicking export so the input's blur cannot move the button mid-click.
    const manualTemperature = target.locator('.nav-log-table input[aria-label$="手動気温"]').first();
    await manualTemperature.fill("-12");
    await manualTemperature.press("Enter");
    const editedDownload = target.waitForEvent("download");
    await exportSaved(target, checkpoint.name);
    const edited = JSON.parse(readFileSync((await (await editedDownload).path())!, "utf8"));
    expect(edited.inputs.pilot_name).toBe(checkpoint.pilot_name);
    expect(edited.inputs.sections[0].manual_temperature_c).toBe(checkpoint.sections[0].manual_temperature_c);
    expect((await records(target)).find(record => record.id === targetId)!.lastCalculation).toEqual(calculated);
    const projectMenu = target.getByRole("button", { name: "プロジェクトメニュー", exact: true });
    if (await projectMenu.getAttribute("aria-expanded") === "true") await projectMenu.click();
    await target.clock.resume();
    await target.getByLabel("DATE", { exact: true }).fill("2026-09-12");
    await target.getByRole("button", { name: "経路を編集", exact: true }).click();
    target.once("dialog", dialog => dialog.accept());
    await target.getByRole("button", { name: "経路をクリア", exact: true }).click();
    const staleDownload = target.waitForEvent("download");
    await exportSaved(target, checkpoint.name);
    const changed = JSON.parse(readFileSync((await (await staleDownload).path())!, "utf8"));
    expect(changed.inputs.pilot_name).toBe(checkpoint.pilot_name);
    expect(changed.inputs.flight_date).toBe(checkpoint.flight_date);
    expect(changed.inputs.route_nodes).toEqual(checkpoint.route_nodes);
    expect(changed.planning.calculated_against_fingerprint).toBeUndefined();
    expect(Object.keys(changed).sort()).toEqual(["format", "inputs", "manual_sea", "planning", "version"]);
  } finally { await receiver.close(); }
  expect((await working(page)).project.id).toBe(source.project.id);
});

for (const nonDefault of [false, true]) {
  const variant = nonDefault ? "non-default" : "default";
  test(`#767 keeps the saved outbound route unchanged after creating and saving a return route (${variant} settings)`,
  { tag: "@local-manual" }, async ({ page }) => {
    const png = readFileSync(resolve("e2e/fixtures/terrain/dem-signed.png"));
    await page.route("**/xyz/dem_png/**", route => route.fulfill({ contentType: "image/png", body: png }));
    await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
    const ac = page.getByLabel("A/C ON");
    const fairing = page.getByLabel("ノーズフェアリング");
    const eoc = page.getByLabel("EOC 1分前");
    const create = page.getByRole("button", { name: "復路を作成", exact: true });
    if (nonDefault) {
      await ac.uncheck();
      await fairing.check();
      await eoc.uncheck();
      await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
      await expect(create).toBeEnabled();
      await expectCalculatedSea(page);
      await save(page, "Outbound");
    }
    const [outbound] = await records(page);
    const settings = { air_conditioning_enabled: !nonDefault, nose_fairing_enabled: nonDefault, eoc_one_minute: !nonDefault };
    expect(outbound.checkpoint).toMatchObject(settings);
    expect(outbound.lastCalculation.project).toMatchObject(settings);
    const fuel = page.getByLabel("FUEL gal", { exact: true });
    await expect(create).toBeEnabled();
    await fuel.fill("");
    await expect(create).toBeDisabled();
    await fuel.fill("90");
    await expect(create).toBeEnabled();
    await create.click();
    const points = page.locator(".route-strip li");
    await expect(points).toHaveCount(1);
    await expect(points).toContainText(["RJFS"]);
    const confirmRoute = page.getByRole("button", { name: "経路を確定", exact: true });
    await expect(confirmRoute).toBeDisabled();
    if (!nonDefault) {
      await page.reload();
      await expect(points).toContainText(["RJFS"]);
    }
    await selectAirport(page, "RJFM");
    await confirmRoute.click();
    await expect(page.getByLabel("DATE", { exact: true })).toHaveValue("2026-09-11");
    await expect(page.getByLabel("ETD JST", { exact: true })).toHaveValue(nonDefault ? "10:00" : "10:05");
    await expect(fuel).toHaveValue(nonDefault ? "72.3" : "71.5");
    await expect(ac).toBeChecked({ checked: settings.air_conditioning_enabled });
    await expect(fairing).toBeChecked({ checked: settings.nose_fairing_enabled });
    await expect(eoc).toBeChecked({ checked: settings.eoc_one_minute });
    await expect(page.getByLabel("RUN UP あり")).not.toBeChecked();
    if (!nonDefault) await fuel.fill("72");
    await save(page, "Return");
    const saved = await records(page);
    expect(saved).toHaveLength(2);
    expect(saved.find(row => row.id === outbound.id)).toEqual(outbound);
    expect(saved.find(row => row.id !== outbound.id)).toMatchObject({
      checkpoint: { departure_airport_id: "RJFS", destination_airport_id: "RJFM",
        total_usable_fuel_gal: nonDefault ? 72.3 : 72, run_up_included: false, ...settings }, lastCalculation: null,
    });
  });
}
