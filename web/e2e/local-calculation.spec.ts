import { observeCalculationProgress } from "./helpers/calculationProgress";
import { openProjectMenu } from "./helpers/header";
import { test, artifactSessionKey } from "./helpers/localArtifact";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { localGolden, calculationCoreGolden } from "./helpers/localGolden";

const reference = JSON.parse(readFileSync(resolve("../tests/fixtures/issue_117_ftd_golden.json"), "utf8"));

import { compare } from "./helpers/compare";


test("current Python Reference matches the checked-in FTD Golden", () => {
  const raw = execFileSync(
    process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
    [resolve("../scripts/local_reference.py"), "--no-rounding-mode"],
    { encoding: "utf8" },
  );
  compare(localGolden(JSON.parse(raw)), reference);
});

test.beforeEach(async ({ page }) => {
  // Observe actual Comlink replies without adding a production debug API or changing results.
  await page.addInitScript(() => {
    const root = window as any;
    root.localStates = [];
    root.calculationReplies = [];
    root.localCalculationCount = 0;
    const Original = window.Worker;
    root.Worker = class extends Original {
      private calculationIds = new Set<string>();
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("error", () => { root.localWorkerFailed = true; });
        this.addEventListener("message", (event) => {
          if (this.calculationIds.delete(event.data.id)) {
            const payload = event.data.value;
            root.calculationReplies.push(typeof payload === "string" ? JSON.parse(payload) : payload);
          }
          if (typeof event.data.value === "string") {
            try { const value = JSON.parse(event.data.value); if (value.workingRecovery || value.error) root.localStates.push(value); } catch { /* not a state */ }
          }
        });
      }
      postMessage(message: any, options?: any) {
        if (message.type === "APPLY" && message.argumentList?.[0]?.value === "calculate") {
          root.localCalculationCount += 1;
          this.calculationIds.add(message.id);
        }
        if (root.failLocalCalculation && message.type === "APPLY" &&
            message.argumentList?.[0]?.value === "calculate") {
          // Inject a Python validation exception through the real Comlink/Python path.
          message.argumentList[0].value = "updateAndRecalculate";
          message.argumentList[1].value = { weather_mode: "INVALID" };
        }
        if (root.holdNavLogRecalculation && message.type === "APPLY" &&
            message.argumentList?.[0]?.value === "updateAndRecalculate") {
          root.releaseNavLogRecalculation = () => {
            root.holdNavLogRecalculation = false;
            root.releaseNavLogRecalculation = undefined;
            super.postMessage(message, options);
          };
          return;
        }
        super.postMessage(message, options);
      }
    };
  });
});

for (const width of [390, 1100, 1440]) {
  test(`static FTD Golden, no API fallback, ${width}px`, async ({ page }) => {
    const apiRequests: string[] = [];
    const errors: string[] = [];
    page.context().on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
    });
    page.on("pageerror", error => errors.push(error.message));
    // Abort any accidental API request, including requests made by a worker.
    await page.context().route("**/api/**", route => route.abort());
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
  await enterImportWorkflow(page);
    await expect(page).toHaveTitle(/NavMate/);
    await expect(page.locator(".brand-subtitle")).not.toContainText(" / Local");
    await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
    await confirmImportedDraft(page);
    await expect(page.getByLabel("気象モード")).toHaveValue("FORECAST");
    await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
    await page.getByLabel("気象モード").selectOption("FTD");
    await page.getByLabel("地上風向 ° FROM").fill("360");
    await page.getByLabel("地上風速 kt").fill("15");
    await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
    await page.getByLabel("5,000 ft風速 kt").fill("30");
    await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
    for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
      const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
      await input.fill(altitude!);
      await input.blur();
    }
    const readProgress = await observeCalculationProgress(page);
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toBeVisible();
    const progress = await readProgress();
    expect(progress[0]).toBe(0);
    expect(progress).toContain(35);
    expect(progress).toContain(90);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    await expect(page.getByRole("radio", { name: "四捨五入", exact: true })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "RAD反方位" })).toBeChecked();
    // Keep the existing unrounded Golden as a regression oracle, explicitly selecting it.
    await page.getByRole("radio", { name: "通常", exact: true }).click();
    await expect(page.getByRole("radio", { name: "通常", exact: true })).toBeEnabled();
    await page.getByRole("checkbox", { name: "RAD反方位" }).uncheck();
    if (width === 1100) {
      const displayed = await page.locator(".nav-log-table").innerText();
      const calculations = await page.evaluate(() => (window as any).localCalculationCount);
      await page.getByLabel("背景地図").selectOption("imagery");
      expect(await page.locator(".nav-log-table").innerText()).toBe(displayed);
      expect(await page.evaluate(() => (window as any).localCalculationCount)).toBe(calculations);
      await page.getByLabel("背景地図").selectOption("map");
    }
    const scrollFrame = page.locator(".nav-log-scroll");
    for (const edge of ["top", "right", "bottom", "left"]) {
      await expect(scrollFrame).toHaveCSS(`border-${edge}-width`, "0px");
    }
    await expect(scrollFrame).toHaveCSS("border-radius", "0px");
    // Removing the scroll container's decorative frame must retain the table grid.
    await expect(page.locator(".nav-log-table")).toHaveCSS("border-top-width", "2px");
    await expect(page.locator(".nav-log-table thead th").first()).toHaveCSS("border-bottom-width", "2px");
    await expect(page.locator(".nav-log-table tbody td").first()).toHaveCSS("border-right-width", "1px");
    const state = await page.evaluate(() => (window as any).localStates.at(-1));
    compare(localGolden(state), reference);
    const native = JSON.parse(execFileSync(
      process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
      [resolve("../scripts/local_reference.py"), "--no-rounding-mode"], { encoding: "utf8" },
    ));
    compare(calculationCoreGolden(state), calculationCoreGolden(native));
    // #280: the actual Pyodide result supplies the rightmost parent-only value.
    await expect(page.locator(".nav-log-table thead th").last()).toHaveText("30° CUTsec");
    const cutValues = state.outcome.display_rows
      .filter((row: any) => row.row_type === "PHYSICAL_LEG_SUMMARY")
      .map((row: any) => row.thirty_degree_cut_seconds === null ? "—" : String(row.thirty_degree_cut_seconds));
    expect(cutValues.some((value: string) => /^\d+$/.test(value))).toBe(true);
    await expect(page.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(cutValues);
    for (const cell of await page.locator("tr:not(.nav-leg-heading-row) .nav-log-cut-cell").allTextContents()) {
      expect(cell).toBe("");
    }
    await expect(page.locator(".nav-log-cut-cell input")).toHaveCount(0);
    // Establish vertical visibility before testing horizontal scrolling.
    await page.locator(".nav-log-table thead th").first().scrollIntoViewIfNeeded();
    // FROM/TO become sticky only after the preceding VOR column has scrolled away.
    await scrollFrame.evaluate(element => { element.scrollLeft = 120; });
    const stickyBefore = await page.locator(".nav-leg-heading-row").first()
      .locator(".route-name-cell").evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().x));
    await scrollFrame.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    const stickyAfter = await page.locator(".nav-leg-heading-row").first()
      .locator(".route-name-cell").evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().x));
    expect(stickyBefore).toHaveLength(2);
    for (let index = 0; index < 2; index++) {
      expect(Math.abs(stickyBefore[index] - stickyAfter[index])).toBeLessThanOrEqual(1);
    }
    await expect(page.locator(".nav-log-table thead th").last()).toBeInViewport();
    await scrollFrame.evaluate(element => { element.scrollLeft = 0; });
    expect(state.readiness.calculationIsCurrent).toBe(true);
    const vorSelect = page.getByLabel("VOR基準局", { exact: true });
    await expect(vorSelect.locator("option:checked")).toHaveText("自動 MZE");
    await vorSelect.selectOption("AKE");
    await expect(vorSelect).toHaveValue("AKE");
    // AKE -> 米ノ津 TO point: GeographicLib WGS84 157.5778915705 deg true,
    // 23.6085683845 NM, plus the AIP station declination of 7 deg west.
    await expect(page.locator(".nav-leg-heading-row .vor-reference-cell").first()).toHaveText("165 / 23.6");
    await vorSelect.selectOption("SUC");
    await expect(vorSelect.locator("option:checked")).toHaveText("SUC — SHIMIZU (VORTAC)");
    await expect(vorSelect).toHaveAttribute("title", "AIP 2026-10-01 / 局からTOへのRAD・距離");
    // Independent GeographicLib: 254.8629333750 deg true / 140.3544999448 NM.
    await expect(page.locator(".nav-leg-heading-row .vor-reference-cell").first()).toHaveText("262 / 140.4");
    await vorSelect.selectOption("__AUTO__");
    await expect(vorSelect.locator("option:checked")).toHaveText("自動 MZE");
    await expect(vorSelect).toHaveAttribute("title", "AIP 2026-08-06 / 局からTOへのRAD・距離");
    const boxes = await Promise.all([".map-frame", ".planning-pane", ".nav-log-scroll"].map(selector => page.locator(selector).boundingBox()));
    expect(boxes.every(Boolean)).toBe(true);
    if(width<=700) expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.y+boxes[0]!.height-1);
    else {expect(boxes[1]!.x).toBeGreaterThanOrEqual(boxes[0]!.x+boxes[0]!.width-1);expect(Math.abs(boxes[0]!.y-boxes[1]!.y)).toBeLessThanOrEqual(1);}
    expect(boxes[2]!.y).toBeGreaterThanOrEqual(Math.max(...boxes.slice(0,2).map(box=>box!.y+box!.height))-1);
    expect(apiRequests).toEqual([]);
    expect(errors).toEqual([]);
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
    await page.screenshot({ path: `/tmp/issue117-local-${width}.png`, fullPage: true });
    const mode = page.getByRole("radio", { name: "四捨五入", exact: true });
    const normal = page.getByRole("radio", { name: "通常", exact: true });
    await expect(normal).toBeChecked();
    await expect(mode).not.toBeChecked();
    const beforeToggleCount = await page.evaluate(() => (window as any).localCalculationCount);
    await mode.evaluate((input: HTMLInputElement) => { input.click(); input.click(); });
    await expect(mode).toBeDisabled();
    await expect(mode).toBeChecked();
    await expect(mode).toBeEnabled();
    const rounded = await page.evaluate(() => (window as any).localStates.at(-1));
    expect(rounded.roundingMode).toBe(true);
    expect(await page.evaluate(() => (window as any).localCalculationCount)).toBe(beforeToggleCount + 1);
    expect(rounded.project.sections).toEqual(state.project.sections);
    expect(rounded.outcome.sections.some((zone: any, index: number) =>
      zone.ground_speed_kt.automatic_value !== state.outcome.sections[index].ground_speed_kt.automatic_value)).toBe(true);
    for (const zone of rounded.outcome.sections) {
      const wind = zone.wind_direction_deg_from;
      const direction = wind.adopted_source === "MANUAL" ? wind.manual_override : wind.automatic_value;
      expect(direction === null || direction % 10 === 0).toBe(true);
    }
    for (const row of rounded.outcome.display_rows) {
      if (typeof row.toat.effective_value === "number" && row.toat.text !== null) {
        expect(row.toat.text).toMatch(/^-?\d+$/);
        expect(row.toat.text).not.toBe("-0");
      }
    }
    if (width === 1440) {
      const direction = page.locator('.nav-log-table input[aria-label$="手動風向"]').first();
      const speed = page.locator('.nav-log-table input[aria-label$="手動風速"]').first();
      const temperature = page.locator('.nav-log-table input[aria-label$="手動気温"]').first();
      await direction.fill("5");
      await speed.fill("21");
      await temperature.fill("-1.5");
      await temperature.blur();
      await expect(mode).toBeEnabled();
      await expect(direction).toHaveValue("010");
      await expect(temperature).toHaveValue("-2");
      await direction.focus();
      await expect(direction).toHaveValue("010");
      await direction.blur();
      await temperature.focus();
      await expect(temperature).toHaveValue("-2");
      await temperature.blur();
      const manual = await page.evaluate(() => (window as any).localStates.at(-1));
      expect(manual.project.sections[0].manual_wind_direction_deg).toBe(5);
      expect(manual.outcome.sections[0].wind_direction_deg_from.manual_override).toBe(10);
      expect(manual.outcome.sections[0].temperature_c.manual_override).toBe(-1.5);
      await direction.fill("");
      await speed.fill("");
      await temperature.fill("");
      await temperature.blur();
      await expect(mode).toBeEnabled();
    }
    for (const cell of await page.locator(".vor-reference-cell").allTextContents()) {
      const distance = Number(cell.split(" / ")[1]);
      if (Number.isFinite(distance)) expect(distance * 2).toBe(Math.round(distance * 2));
    }
    // Input -> route -> readiness -> NAV LOG placement is already asserted above.
    // Read the total distance/time first, then the selected calculation mode.
    // Sample one frame: calculation may still be scrolling the page smoothly.
    const [summaryBox, modeBox, tableBox, controlBox, addColumnBox, navLogBox] = await mode.evaluate(input => [
      document.querySelector(".nav-log-summary")!, input,
      document.querySelector(".nav-log-scroll")!, document.querySelector(".nav-log-rounding-control")!,
      document.querySelector(".nav-log-add-column-button")!, document.querySelector(".nav-log-section")!,
    ].map(element => element.getBoundingClientRect().toJSON()));
    expect(modeBox!.y).toBeGreaterThanOrEqual(summaryBox!.y + summaryBox!.height);
    expect(modeBox!.y + modeBox!.height).toBeLessThanOrEqual(tableBox!.y);
    expect(controlBox!.x + controlBox!.width).toBeLessThanOrEqual(navLogBox!.x + navLogBox!.width);
    if (width >= 1100) {
      expect(Math.abs(controlBox!.y + controlBox!.height / 2 - addColumnBox!.y - addColumnBox!.height / 2)).toBeLessThan(1);
      expect(controlBox!.x).toBeGreaterThanOrEqual(addColumnBox!.x + addColumnBox!.width);
    } else {
      expect(controlBox!.y).toBeGreaterThanOrEqual(addColumnBox!.y + addColumnBox!.height);
    }
    await expect(page.locator(".app-notification-region .app-notification")).toHaveCount(0, { timeout: 7000 });
    await page.locator(".nav-log-section").screenshot({ path: `/tmp/issue234-on-${width}.png` });
    await page.locator(".nav-log-rounding-control").screenshot({ path: `/tmp/issue234-control-${width}.png` });
    const completedCount = await page.evaluate(() => (window as any).localCalculationCount);
    await mode.click();
    expect(await page.evaluate(() => (window as any).localCalculationCount)).toBe(completedCount);
    await mode.focus();
    await mode.press("ArrowLeft");
    await expect(mode).not.toBeChecked();
    await expect(normal).toBeChecked();
    await expect(mode).toBeEnabled();
    const offAgain = await page.evaluate(() => (window as any).localStates.at(-1));
    compare(calculationCoreGolden(offAgain), calculationCoreGolden(state));
    if (width === 1100) {
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
      await expect(normal).toBeChecked();
      await openProjectMenu(page);
      await page.getByLabel("保存済み", { exact: true }).selectOption(state.project.id);
      await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
      await expect(page.locator(".nav-log-table")).toHaveCount(0);
      await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
      await expect(mode).toBeChecked();
      await expect(mode).toBeEnabled();
      await expect(page.getByRole("checkbox", { name: "RAD反方位" })).toBeChecked();
      await page.getByRole("checkbox", { name: "RAD反方位" }).uncheck();
      await normal.click();
      await expect(normal).toBeChecked();
      await expect(normal).toBeEnabled();
      await page.reload();
      await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
      await expect(page.locator(".nav-log-table")).toHaveCount(0);
      await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
      await expect(mode).toBeChecked();
      await expect(mode).toBeEnabled();
      await expect(page.getByRole("checkbox", { name: "RAD反方位" })).toBeChecked();
      await page.getByRole("checkbox", { name: "RAD反方位" }).uncheck();
      await normal.click();
      await expect(normal).toBeChecked();
      await expect(normal).toBeEnabled();
    }
    const previousTable = await page.locator(".nav-log-table").innerText();
    const readFailedProgress = await observeCalculationProgress(page);
    await page.evaluate(() => { (window as any).failLocalCalculation = true; });
    await mode.click();
    await expect(page.getByRole("alert").filter({ hasText: "入力内容を確認してください。" })).toBeVisible();
    const failedProgress = await readFailedProgress();
    expect(failedProgress[0]).toBe(0);
    expect(Math.max(...failedProgress)).toBeLessThan(90);
    expect(await page.locator(".nav-log-table").innerText()).toBe(previousTable);
    await expect(mode).not.toBeChecked();
    await expect(normal).toBeChecked();
    await page.evaluate(() => { (window as any).failLocalCalculation = false; });

    // A real worker crash must reject calculation and preserve the displayed last-good result.
    const worker = page.workers()[0]!;
    await worker.evaluate(() => { setTimeout(() => { throw new Error("Test Local Worker failure"); }, 0); });
    await page.waitForFunction(() => (window as any).localWorkerFailed);
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.getByRole("alert").filter({ hasText: "処理を実行できませんでした。画面を再読み込みしてください。" })).toBeVisible();
    expect(await page.locator(".nav-log-table").innerText()).toBe(previousTable);
    expect(apiRequests).toEqual([]);
    await page.screenshot({ path: `/tmp/issue117-local-error-${width}.png`, fullPage: true });
  });
}

for (const corrupt of [false, true]) {
  test(`local asset ${corrupt ? "hash mismatch" : "failure"} is visible without API fallback`, async ({ page }) => {
    const apiRequests: string[] = [];
    let injected = false;
    page.context().on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
    });
    if (corrupt) {
      await page.context().route("**/local/autonavlog-*.whl", async route => {
        const response = await route.fetch();
        const bytes = await response.body();
        bytes[bytes.length - 1] ^= 1;
        injected = true;
        await route.fulfill({ response, body: bytes });
      });
    } else {
      await page.context().route("**/local/manifest.json", route => {
        injected = true;
        return route.fulfill({ status: 503, body: "" });
      });
    }
    await page.goto("/");
    // Asset failures can prevent the planning/import UI from starting; cold Pyodide
    // initialization precedes the injected asset request.
    await expect(page.getByRole("alert")).toContainText("処理を実行できませんでした。画面を再読み込みしてください。", { timeout: 90_000 });
    expect(injected).toBe(true);
    expect(apiRequests).toEqual([]);
  });
}


test("strong FTD wind preserves Python Warning and Blocker results", async ({ page }) => {
  const raw = execFileSync(
    process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
    [resolve("../scripts/local_reference.py"), "--strong-wind"],
    { encoding: "utf8" },
  );
  const expected = calculationCoreGolden(JSON.parse(raw));
  expect(expected.readiness.some((issue: any) => issue.severity === "BLOCKER")).toBe(true);
  expect(expected.readiness.some((issue: any) => issue.severity === "WARNING")).toBe(true);
  const apiRequests: string[] = [];
  page.context().on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
  });
  await page.context().route("**/api/**", route => route.abort());
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("200");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("360");
  await page.getByLabel("5,000 ft風速 kt").fill("200");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    await input.fill(altitude!);
    await input.blur();
  }
  await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
  await page.waitForFunction(() => (window as any).localStates.at(-1)?.outcome !== null);
  const state = await page.evaluate(() => (window as any).localStates.at(-1));
  compare(calculationCoreGolden(state), expected);
  await expect(page.locator(".issue-blocker").first()).toBeVisible();
  expect(apiRequests).toEqual([]);
});


test("actual MSM FORECAST reaches NAV LOG with Python provenance and no fallback", async ({ page }) => {
  // #125's historical numerical regression explicitly injects its offline client.
  // Production defaults and #144 tests use the real prepared-data adapter.
  await page.context().route("**/assets/local.worker-*.js", async route => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace(
      'local_application = LocalApplication(Path("/home/pyodide/data"))',
      'local_application = LocalApplication(Path("/home/pyodide/data"), forecast_fixture=Path("/home/pyodide/data/msm-fixture"))',
    ) });
  });
  const expected = JSON.parse(execFileSync(
    process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
    [resolve("../scripts/local_reference.py"), "--forecast"], { encoding: "utf8" },
  ));
  const requests: string[] = [];
  page.context().on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });
  await page.context().route("**/api/**", route => route.abort());
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-12");
  await page.getByLabel("ETD JST", { exact: true }).fill("12:00");
  await page.getByLabel("気象モード").selectOption("FORECAST");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    await input.fill(altitude!); await input.blur();
  }
  await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const state = await page.evaluate(() => (window as any).localStates.at(-1));
  compare(calculationCoreGolden(state), calculationCoreGolden(expected));
  expect(state.runtime.weatherLabel).toBe(expected.runtime.weatherLabel);
  expect(state.outcome.selected_forecast_run_id).toBe("20260912030000");
  expect(state.readiness.calculationIsCurrent).toBe(true);
  expect(requests).toEqual([]);
});

test("Pyodide core: saved Run, UMK, OMARU, inbound, overrides and Check Point", async ({ page }) => {
  // Test-only Python execution; normal UI/Worker wiring is exercised above. No debug endpoint.
  const cases = [
    { forecast: true, pinned: true }, { route: "umk" }, { route: "omaru" },
    { route: "inbound" }, { manual: true },
  ];
  const expected = cases.map(options => JSON.parse(execFileSync(
    process.env.AUTONAVLOG_REFERENCE_PYTHON ?? resolve("../.venv/bin/python"),
    [resolve("../scripts/local_reference.py"), ...Object.entries(options).flatMap(([key, value]) =>
      typeof value === "boolean" ? [`--${key}`] : [`--${key}`, value])], { encoding: "utf8" },
  )));
  const files = Object.fromEntries([
    "issue_117_ftd.json", "issue_43_golden.kml", "issue_125_umk.kml",
    "issue_125_omaru.kml", "issue_125_inbound.kml",
  ].map(name => [name, readFileSync(resolve(`../tests/fixtures/${name}`), "utf8")]));
  await page.goto("/favicon-32.png");
  const actual = await page.evaluate(async ({ source, files, cases }) => {
    const workerSource = String.raw`
      importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js');
      onmessage = async ({data}) => {
        try {
          const p = await loadPyodide();
          await p.loadPackage(['pydantic','tzdata','micropip','numpy']);
          await p.runPythonAsync('import micropip\nawait micropip.install(["defusedxml==0.7.1", "geographiclib==2.1"])');
          const manifest = await (await fetch(data.base + '/local/manifest.json')).json();
          for (const name of manifest.wheels) {
            const bytes = new Uint8Array(await (await fetch(data.base + '/local/' + name)).arrayBuffer());
            p.FS.writeFile('/tmp/' + name, bytes);
            await p.runPythonAsync('await micropip.install("emfs:/tmp/' + name + '", deps=False)');
          }
          p.unpackArchive(await (await fetch(data.base + '/local/' + manifest.data)).arrayBuffer(), 'zip', {extractDir:'/home/pyodide'});
          p.FS.mkdirTree('/home/pyodide/tests/fixtures');
          p.FS.symlink('/home/pyodide/data/msm-fixture', '/home/pyodide/tests/fixtures/msm');
          for (const [name, text] of Object.entries(data.files)) p.FS.writeFile('/home/pyodide/tests/fixtures/' + name, text);
          p.runPython('from autonavlog.domain.planning import RjfmRunwayGuidance\nlegacy = RjfmRunwayGuidance.model_validate_json(\'{"runway":"09","status":"VALID","turn_direction":"LEFT","full_left_turns":1}\')\nassert legacy.full_turns == 1');
          p.globals.set('case_source', data.source);
          p.globals.set('case_options', JSON.stringify(data.cases));
          const result = p.runPython('import json\nns={"__name__":"runtime_cases", "__file__":"/home/pyodide/scripts/local_reference.py"}\nexec(case_source, ns)\njson.dumps([ns["reference_state"](local=True, **opts) for opts in json.loads(case_options)], allow_nan=False)');
          postMessage({result});
        } catch (error) { postMessage({error:String(error)}); }
      };
    `;
    const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    const worker = new Worker(url);
    try {
      return await new Promise<any[]>((resolve, reject) => {
        worker.onerror = error => reject(new Error(error.message));
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(JSON.parse(data.result));
        worker.postMessage({ source, files, cases, base: location.origin });
      });
    } finally { worker.terminate(); URL.revokeObjectURL(url); }
  }, { source: readFileSync(resolve("../scripts/local_reference.py"), "utf8"), files, cases });
  actual.forEach((state, index) => compare(calculationCoreGolden(state), calculationCoreGolden(expected[index]), `core[${index}]`));
  expect(actual[0].project.selected_forecast_run_id).toBe("20260912000000");
  expect(actual[0].outcome.selected_forecast_run_id).toBe("20260912000000");
  expect(actual[0].outcome.issues.some((issue: any) => issue.code === "FORECAST_UPDATE_AVAILABLE")).toBe(true);
  expect(actual[1].outcome.sections.some((zone: any) => zone.to_name === "UMK/RCA")).toBe(true);
  expect(actual[2].outcome.sections.some((zone: any) => zone.to_name === "UMK/RCA")).toBe(true);
  expect(actual[3].outcome.rjfm_inbound_guidance).not.toBeNull();
  expect(actual[4].outcome.check_point_projections).toHaveLength(1);
});

for (const width of [1100, 1440]) {
  test(`#350 dedicated ARITA descent needs no altitude input, ${width}px`, async ({ page }) => {
    // This case verifies the fixed descent, not live terrain acquisition latency.
    await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
    const explicit = width === 1440;
    const coordinates = [
      "131.7371201529664,33.47949406702627,0",
      "131.6,32.7,0",
      "131.47036916946163,32.16255070087476,0",
      ...(explicit ? ["131.42429852046251,31.985137767624444,0", "131.3535165268158,31.94977931375621,0"] : []),
      "131.4486111111,31.8772222222,0",
    ].join(" ");
    const apiRequests: string[] = [];
    page.context().on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
    });
    await page.context().route("**/api/**", route => route.abort());
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    await enterImportWorkflow(page);
    await page.locator('#route-file').setInputFiles({
      name: "return.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString><coordinates>${coordinates}</coordinates></LineString></Placemark></kml>`),
    });
    await confirmImportedDraft(page);
    const fixed = page.getByLabel("UMK出発Legの固定高度", { exact: true });
    await expect(fixed).toContainText("4,500 - 1,500 ft 固定");
    const descentRow = page.locator(".timeline-leg").filter({ has: fixed });
    await expect(descentRow).toContainText("降下（固定）");
    await expect(descentRow.locator("input, select")).toHaveCount(0);
    await page.getByLabel("気象モード").selectOption("FTD");
    for (const input of await page.locator(".timeline-leg .table-number-input").all()) {
      await input.fill("4500");
      await input.blur();
    }
    if (explicit) await page.getByRole("radio", { name: "1000 fpm", exact: true }).check();
    const calculate = page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ });
    const calculateAndRead = async () => {
      const count = await page.evaluate(() => (window as any).calculationReplies.length);
      await calculate.click();
      await page.waitForFunction(count => (window as any).calculationReplies.length > count, count, { timeout: 60_000 });
      const reply = await page.evaluate(count => (window as any).calculationReplies[count], count);
      expect(reply.error).toBeUndefined();
      await expect(page.locator(".nav-log-table")).toBeVisible();
      return reply;
    };
    const state = await calculateAndRead();
    expect(state.readiness.calculationIsCurrent).toBe(true);
    expect(state.project.sections.map((s: any) => s.phase)).toEqual([
      "CLIMB", "CRUISE", "CRUISE", "DESCENT", "VISUAL_ARRIVAL",
    ]);
    expect(state.outcome.issues.map((i: any) => i.code)).not.toContain("FLIGHT_PHASE_SEQUENCE_INVALID");
    for (const issues of [state.outcome.issues, state.readiness.issues]) {
      expect(issues.map((i: any) => i.code)).not.toContain("RJFM_INBOUND_DIRECT_DISTANCE_SHORTFALL");
    }
    expect(state.outcome.rjfm_inbound_guidance).not.toBeNull();
    const guidance = page.getByRole("complementary", { name: "RJFM帰路の経路延長案内" });
    await expect(guidance).toBeVisible();
    await expect(guidance.locator(".rjfm-guidance-intro")).toHaveText(state.outcome.rjfm_inbound_guidance.message);
    const descent = state.outcome.sections.find((s: any) => s.performance_metadata.type === "rjfm_inbound_operational_descent");
    expect(descent.performance_metadata.planned_duration_seconds).toBe(explicit ? 180 : 360);
    expect(descent.section_fuel_gal.automatic_value).toBeCloseTo(explicit ? 0.6 : 1.2);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    await page.reload();
    await expect(fixed).toContainText("4,500 - 1,500 ft 固定");
    await expect(descentRow.locator("input, select")).toHaveCount(0);
    await openProjectMenu(page);
    await page.getByLabel("保存済み", { exact: true }).selectOption(state.project.id);
    await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
    await expect(fixed).toBeVisible();
    const restored = await calculateAndRead();
    expect(restored.readiness.calculationIsCurrent).toBe(true);
    expect(restored.project.sections).toEqual(state.project.sections);
    const restoredDescent = restored.outcome.sections.find((s: any) => s.performance_metadata.type === "rjfm_inbound_operational_descent");
    expect(restoredDescent.performance_metadata.planned_duration_seconds).toEqual(descent.performance_metadata.planned_duration_seconds);
    expect(restoredDescent.section_fuel_gal.automatic_value).toBeCloseTo(explicit ? 0.6 : 1.2);
    expect(apiRequests).toEqual([]);
  });
}

test("#414 OLE first-leg CRS remains 094 when VOR/DME columns select another station", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
    <name>OLE CRS</name><LineString><coordinates>
    129.9136111111,32.9169444444,0
    130.9068944601255,32.945035196803204,0
    131.7372222222,33.4794444444,0
    </coordinates></LineString></Placemark></Document></kml>`;
  await page.locator('#route-file').setInputFiles({
    name: "ole-crs.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml),
  });
  await confirmImportedDraft(page);
  await page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true }).check();
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  const table = page.locator(".nav-log-table");
  await expect(table).toBeVisible();
  const row = page.locator(".nav-leg-heading-row").first();
  const mcIndex = await table.locator("thead tr").last().locator("th").evaluateAll(cells =>
    cells.findIndex(cell => cell.textContent?.trim() === "MC"));
  const tcIndex = await table.locator("thead tr").last().locator("th").evaluateAll(cells =>
    cells.findIndex(cell => cell.textContent?.trim() === "TC"));
  const varIndex = await table.locator("thead tr").last().locator("th").evaluateAll(cells =>
    cells.findIndex(cell => cell.textContent?.trim() === "VAR"));
  expect(tcIndex).toBeGreaterThanOrEqual(0);
  expect(varIndex).toBeGreaterThanOrEqual(0);
  await expect(row.locator("td").nth(tcIndex)).toHaveText("086");
  await expect(row.locator("td").nth(varIndex)).toHaveText("+8");
  await expect(row.locator("td").nth(mcIndex)).toHaveText("094");
  const before = await row.innerText();
  const count = await page.evaluate(() => (window as any).localCalculationCount);
  await page.getByLabel("VOR基準局", { exact: true }).selectOption("OLE");
  await expect(row.locator(".vor-reference-cell")).toHaveText("094 / 50.0");
  await expect(page.getByLabel("VOR基準局", { exact: true }).locator('option[value="OYE"]'))
    .toHaveCount(0);
  const source = await page.evaluate(() => {
    const states = (window as any).localStates;
    const state = [...states].reverse().find(state => state.outcome?.sections?.length);
    return state.outcome.sections[0].true_course_deg.automatic_metadata.vor_declination.source;
  });
  expect(source).toBe("AIP AD 2.19 VOR declination; RJFU__20260709.pdf p.11");
  await page.getByLabel("VOR基準局", { exact: true }).selectOption("MZE");
  await expect(row.locator(".vor-reference-cell")).not.toHaveText("094 / 50.0");
  await expect(row.locator("td").nth(mcIndex)).toHaveText("094");
  expect(await page.evaluate(() => (window as any).localCalculationCount)).toBe(count);
  expect(before).toContain("094");
});


test("#418 VOR columns keep assignments, release candidates, and display corrected station names", async ({ page }) => {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const original = page.locator('#nav-log-vor-station-0');
  await expect(original.locator('option:checked')).toHaveText("自動 MZE");
  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  const first = page.locator('#nav-log-vor-station-2');
  const second = page.locator('#nav-log-vor-station-1');
  const auto = first.locator('option[value="__AUTO__"]');
  await expect(auto).not.toHaveText("自動 MZE");
  await expect(first.locator('option[value="MZE"]')).toHaveCount(0);
  const offered = await auto.textContent();
  await first.selectOption("__AUTO__");
  await expect(first.locator('option:checked')).toHaveText(offered!);
  await expect(original.locator('option:checked')).toHaveText("自動 MZE");
  await expect(original.locator('option[value="MZE"]')).toHaveCount(1);
  await second.selectOption("__AUTO__");
  const secondAuto = await second.locator('option:checked').textContent();
  await expect(first.locator('option:checked')).toHaveText(offered!);
  await expect(original.locator('option:checked')).toHaveText("自動 MZE");
  await page.reload();
  await expect(first.locator('option:checked')).toHaveText(offered!);
  await expect(second.locator('option:checked')).toHaveText(secondAuto!);
  await expect(original.locator('option:checked')).toHaveText("自動 MZE");
  await first.selectOption("");
  const freed = offered!.replace("自動 ", "");
  await expect(second.locator(`option[value="${freed}"]`)).toHaveCount(1);
  await first.selectOption(freed);
  await expect(second.locator(`option[value="${freed}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "VOR/DME 1列目を削除" }).click();
  await expect(second.locator(`option[value="${freed}"]`)).toHaveCount(1);
  await expect(second.locator('option:checked')).toHaveText(secondAuto!);
  await second.selectOption("");
  await expect(second.locator('option[value="KGE"]')).toHaveText("KGE — KAJIKI (VOR/DME)");
  await expect(second.locator('option[value="HKC"]')).toHaveText("HKC — KAGOSHIMA (VORTAC)");
  await second.selectOption("KGE");
  await expect(second.locator('option:checked')).toHaveText("KGE — KAJIKI (VOR/DME)");
  await expect(original.locator('option[value="KGE"]')).toHaveCount(0);
  await second.selectOption("HKC");
  await expect(second.locator('option:checked')).toHaveText("HKC — KAGOSHIMA (VORTAC)");
  await expect(original.locator('option[value="KGE"]')).toHaveCount(1);
});

test("WIND commits on Enter, keeps the automatic component on reload, and resets on unchanged recalculation", async ({ page }) => {
  test.setTimeout(180_000);
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("気象モード").selectOption("FTD");
  for (const [label, value] of [["地上風向 ° FROM", "360"], ["地上風速 kt", "15"],
    ["5,000 ft風向 ° FROM", "270"], ["5,000 ft風速 kt", "30"]]) {
    await page.getByLabel(label!).fill(value!);
  }
  for (const [label, value] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(label + "出発Legの計画高度", { exact: true }).fill(value!);
  }
  const calculate = page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ });
  await calculate.click();
  const table = page.locator(".nav-log-table");
  await expect(table).toBeVisible();
  const eoc = table.locator(".nav-leg-detail-row").filter({
    has: page.locator(".route-to-cell").filter({ hasText: /(^|\s\/\s)EOC($|\s\/\s)/ }),
  }).first();
  await expect(eoc).toBeVisible();
  const parent = eoc.locator("xpath=preceding-sibling::tr[contains(@class,'nav-leg-heading-row')][1]");
  const direction = parent.locator("input[aria-label$='手動風向']");
  const speed = parent.locator("input[aria-label$='手動風速']");
  const overrides = () => page.evaluate(key => {
    const sections = JSON.parse(sessionStorage.getItem(key)!).working.project.sections;
    return sections.flatMap((s: {
      manual_wind_direction_deg: number | null;
      manual_wind_speed_kt: number | null;
      manual_wind_by_phase?: Record<string, { direction_deg_from: number | null; speed_kt: number | null }>;
    }) => [
      ...(s.manual_wind_direction_deg !== null || s.manual_wind_speed_kt !== null
        ? [{ direction_deg_from: s.manual_wind_direction_deg, speed_kt: s.manual_wind_speed_kt }] : []),
      ...Object.values(s.manual_wind_by_phase ?? {}),
    ]);
  }, artifactSessionKey);
  await direction.focus();
  await expect(direction).toHaveValue(/^\d{1,3}$/);
  const groundSpeed = table.locator(".nav-log-zone-value").first();
  const previousTable = await groundSpeed.textContent();
  await direction.fill("140");
  await direction.press("ArrowUp");
  await direction.press("ArrowUp");
  await expect(direction).toHaveValue("142");
  expect(await overrides()).toEqual([]);
  expect(await groundSpeed.textContent()).toBe(previousTable);
  await page.evaluate(() => { (window as any).holdNavLogRecalculation = true; });
  await direction.press("Enter");
  await page.waitForFunction(() => Boolean((window as any).releaseNavLogRecalculation));
  await expect(page.locator(".nav-log-edit-status")).toContainText("前回の結果を表示しています");
  await expect(direction).toHaveValue("142");
  await expect(speed).toHaveValue("");
  expect(await groundSpeed.textContent()).toBe(previousTable);
  expect(await overrides()).toEqual([]);
  await direction.focus();
  await expect(direction).toHaveValue("142");
  await direction.blur();
  await page.evaluate(() => (window as any).releaseNavLogRecalculation());
  await expect.poll(overrides).toEqual([{ direction_deg_from: 142, speed_kt: null }]);
  await expect(page.locator(".nav-log-edit-status-saved")).toBeVisible();
  await expect(speed).toHaveValue("");
  expect(previousTable).not.toBeNull();

  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("WIND preview");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  await page.reload();
  await expect(table).toBeVisible();
  await expect.poll(overrides).toEqual([{ direction_deg_from: 142, speed_kt: null }]);
  await expect(speed).toHaveValue("");
  await calculate.click();
  await expect.poll(overrides).toEqual([]);
  await expect(direction).toHaveValue("");

  await speed.focus();
  await expect(speed).toHaveValue(/^\d+$/);
  await speed.fill("23");
  await page.evaluate(() => { (window as any).holdNavLogRecalculation = true; });
  await speed.blur();
  await page.waitForFunction(() => Boolean((window as any).releaseNavLogRecalculation));
  await expect(speed).toHaveValue("23");
  await page.evaluate(() => (window as any).releaseNavLogRecalculation());
  await expect.poll(overrides).toEqual([{ direction_deg_from: null, speed_kt: 23 }]);
  await expect(page.locator(".nav-log-edit-status-saved")).toBeVisible();
  const temperature = parent.locator("input[aria-label$='手動気温']");
  await temperature.focus();
  const oldTemperature = Number(await temperature.inputValue());
  expect(Number.isInteger(oldTemperature)).toBe(true);
  await temperature.press("ArrowUp");
  await expect(temperature).toHaveValue(String(oldTemperature + 1));
  await page.evaluate(() => { (window as any).holdNavLogRecalculation = true; });
  await temperature.press("Enter");
  await page.waitForFunction(() => Boolean((window as any).releaseNavLogRecalculation));
  await expect(temperature).toHaveValue(String(oldTemperature + 1));
  await expect(speed).toHaveValue("23");
  await page.evaluate(() => (window as any).releaseNavLogRecalculation());
  await expect(page.locator(".nav-log-edit-status-saved")).toBeVisible();
  expect(await overrides()).toEqual([{ direction_deg_from: null, speed_kt: 23 }]);
});
