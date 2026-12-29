import { buildFuelPlanDisplay } from "../src/fuelPlanDisplay";
import { artifactSessionKey } from "./helpers/localArtifact";
import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";
import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { openInformation } from "./helpers/header";
import { expectNavLogPaperGrid } from "./helpers/navLogGrid";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

async function expectNavLogAtViewportTop(page: Page) {
  const navLog = page.getByLabel("計算済みNAV LOG");
  const topLimit = await page.evaluate(() => window.innerHeight / 3);
  await expect(navLog).toBeFocused();
  await expect.poll(() => navLog.evaluate((element) => element.getBoundingClientRect().top))
    .toBeGreaterThanOrEqual(0);
  await expect.poll(() => navLog.evaluate((element) => element.getBoundingClientRect().top))
    .toBeLessThan(topLimit);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
}

async function checkToastLayout(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const geometry = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON();
    const regions = [".input-rail", ".route-workspace", ".status-rail", ".nav-log-focus-target"];
    const before = regions.map(box);
    const toast = document.querySelector<HTMLElement>(".calculation-toast-region")!;
    toast.hidden = true;
    const withoutToast = regions.map(box);
    toast.hidden = false;
    return { before, withoutToast, toast: box(".calculation-toast"), header: box(".app-header") };
  });
  expect(geometry.before).toEqual(geometry.withoutToast);
  expect(geometry.toast.left).toBeGreaterThanOrEqual(0);
  expect(geometry.toast.right).toBeLessThanOrEqual(width);
  expect(geometry.toast.bottom).toBeLessThanOrEqual(900);
  expect(geometry.toast.top).toBeGreaterThan(geometry.header.bottom);
  // The header stays usable, and the modal backdrop covers the toast rather than the reverse.
  await openInformation(page);
  await expect(page.getByRole("dialog", { name: "お知らせ", exact: true })).toBeVisible();
  expect(await page.locator(".calculation-toast").evaluate(el => {
    const r = el.getBoundingClientRect();
    return Boolean(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".modal-backdrop"));
  })).toBe(true);
  await page.getByRole("button", { name: "お知らせを閉じる" }).click();
  await expect(page.locator(".calculation-toast")).toBeVisible();
  await page.getByLabel("計算済みNAV LOG").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  await page.getByRole("button", { name: /VOR\/DME .*列目を削除/ }).first().click();
  await page.screenshot({ path: `/tmp/issue219-toast-${width}.png` });
}

test("first Local NAV LOG calculation and recalculation scroll to the result", async ({ page }) => {
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await page.clock.install({ time: new Date("2026-09-11T00:00:00Z") });
  await page.addInitScript(() => {
    const original = Element.prototype.scrollIntoView;
    const originalPostMessage = Worker.prototype.postMessage;
    (window as any).navLogScrolls = 0;
    (window as any).navLogScrollsAtCalculationStart = -1;
    Worker.prototype.postMessage = function (message: any, ...args: any[]) {
      this.addEventListener("error", () => { (window as any).localWorkerFailed = true; }, { once: true });
      if (message?.type === "APPLY" && message.argumentList?.[0]?.value === "calculate") {
        (window as any).navLogScrollsAtCalculationStart = (window as any).navLogScrolls;
        if ((window as any).holdCalculation) {
          (window as any).resumeCalculation = () => (originalPostMessage as any).call(this, message, ...args);
          return;
        }
      }
      return (originalPostMessage as any).call(this, message, ...args);
    };
    Element.prototype.scrollIntoView = function (...args) {
      if (this.getAttribute("aria-label") === "計算済みNAV LOG") {
        (window as any).navLogScrolls += 1;
      }
      return original.apply(this, args);
    };
  });
  await page.goto("/");
  await expect(page).toHaveTitle("NavMate");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(fileURLToPath(new URL("../../tests/fixtures/issue_43_golden.kml", import.meta.url)));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(`${name}出発Legの計画高度`, { exact: true }).fill(altitude);
  }

  await expect(page.getByLabel("計算済みNAV LOG")).toHaveCount(0);
  const toast = page.locator(".calculation-toast");
  // Freeze before calculation so layout/assertion time on slower CI runners
  // cannot consume the toast's five-second lifetime.
  // Stay beyond this test's 3-minute budget but below LocalClient's 10-minute
  // deadline: jumping an hour can kill a worker request from pending autosave.
  await page.clock.pauseAt(new Date("2026-09-11T00:05:00Z"));
  await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
  await expect(toast).toHaveText("NAV LOGを更新しました");
  await page.clock.runFor(500); // Run the existing scroll-to-result frame.
  await expectNavLogAtViewportTop(page);
  expect(await page.evaluate(() => (window as any).navLogScrollsAtCalculationStart)).toBe(0);
  expect(await page.evaluate(() => (window as any).navLogScrolls)).toBe(1);
  const tableValues = () => readNavLogWithoutSea(page);
  const firstTable = await tableValues();
  await expect(page.locator(".calculation-toast-region")).toHaveAttribute("aria-live", "polite");
  const readiness = await page.locator(".status-rail").innerText();
  for (const width of [390, 1100, 1440]) await checkToastLayout(page, width);
  await page.clock.runFor(4_499);
  await expect(toast).toBeVisible();
  await page.clock.runFor(1);
  await expect(toast).toHaveCount(0);
  await expect.poll(tableValues).toEqual(firstTable);
  await expect(page.locator(".status-rail")).toHaveText(readiness, { useInnerText: true });
  // Keep timers paused through recalculation; only runFor advances toast time.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => page.getByLabel("計算済みNAV LOG").evaluate((element) => element.getBoundingClientRect().top))
    .toBeGreaterThan(await page.evaluate(() => window.innerHeight / 3));
  await page.getByRole("button", { name: "NAV LOGを再計算", exact: true }).click();
  await expect(toast).toBeVisible();
  await page.clock.runFor(500);
  await expectNavLogAtViewportTop(page);
  expect(await page.evaluate(() => (window as any).navLogScrollsAtCalculationStart)).toBe(1);
  expect(await page.evaluate(() => (window as any).navLogScrolls)).toBe(2);
  await expect.poll(tableValues).toEqual(firstTable);

  // A new successful calculation gets a fresh five seconds even if the old toast was still open.
  await page.clock.runFor(3_000);
  await expect(toast).toBeVisible();
  await page.getByRole("button", { name: "NAV LOGを再計算", exact: true }).click();
  await expect(toast).toBeVisible();
  await page.clock.runFor(2_000);
  await expectNavLogAtViewportTop(page);
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "メッセージを閉じる" }).click();
  await expect(toast).toHaveCount(0);
  await page.clock.runFor(5_000);
  await expect.poll(tableValues).toEqual(firstTable);
  // Change the displayed date after the calculation inputs have been saved.
  const previousScrolls = await page.evaluate(() => {
    (window as any).holdCalculation = true;
    return (window as any).navLogScrolls;
  });
  await page.getByRole("button", { name: "NAV LOGを再計算", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).resumeCalculation))).toBe(true);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-12");
  await page.evaluate(() => {
    (window as any).holdCalculation = false;
    (window as any).resumeCalculation();
  });
  await expect(page.getByRole("status", { name: "NAV LOGを計算中" })).toHaveCount(0);
  await expect(toast).toHaveCount(0);
  await page.clock.runFor(500);
  expect(await page.evaluate(() => (window as any).navLogScrolls)).toBe(previousScrolls);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "メッセージを閉じる" }).click();
  await page.clock.resume();

  // #443: presentation expires, but unresolved failures remain in the owning menu.
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const saved = page.getByRole("status").filter({ hasText: "プロジェクトを保存しました。" });
  await expect(saved).toBeVisible();
  await page.clock.fastForward(6_000);
  await expect(saved).toHaveCount(0);
  await expect(toast).toHaveCount(0);
  const worker = page.workers()[0]!;
  await page.evaluate(() => { (window as any).localWorkerFailed = false; });
  await worker.evaluate(() => { setTimeout(() => { throw new Error("Test Local Worker failure"); }, 0); });
  await page.waitForFunction(() => (window as any).localWorkerFailed);
  await page.getByRole("button", { name: "NAV LOGを再計算", exact: true }).click();
  const failure = page.getByRole("alert").filter({ hasText: "処理を実行できませんでした。画面を再読み込みしてください。" });
  await expect(failure).toBeVisible();
  await page.clock.fastForward(6_000);
  await expect(failure).toHaveCount(0);
  await page.getByRole("button", { name: /^その他/ }).click();
  await expect(page.locator("#operation-messages")).toContainText("処理を実行できませんでした。画面を再読み込みしてください。");
  await page.getByRole("button", { name: /^その他/ }).click();
  await expect(toast).toHaveCount(0);
  await expect.poll(tableValues).toEqual(firstTable);
});

test("#412 rows align, names size independently, and sticky columns follow edits", async ({ page }, info) => {
  // Keep numeric snapshots independent of live DEM responses.
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
  const table = page.locator(".nav-log-table");
  await expect(table).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const widths = () => table.locator("thead .route-name-header")
    .evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().width));
  const originalWidths = await widths();
  expect(originalWidths.every(width => width < 110)).toBe(true);
  // Exclude the second fixed VOR when comparing the original one-VOR width budget.
  expect((await table.boundingBox())!.width - 90).toBeLessThan(1450);
  const numericValues = () => table.locator("td[data-display-text]:not(.route-name-cell):not(.nav-log-sea-cell)")
    .evaluateAll(cells => cells.map(cell => cell.getAttribute("data-display-text")));
  const before = await numericValues();
  await expect(table.locator("tbody tr:last-child")).toHaveAttribute("data-row-type", "DESTINATION_INFO");
  const ordinaryRows = table.locator("tbody tr");
  const heights = await ordinaryRows.evaluateAll(rows => rows
    .filter(row => !Array.from(row.querySelectorAll("small")).some(el => el.textContent?.trim()))
    .map(row => row.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(5);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1);
  expect(Math.min(...heights)).toBeCloseTo(32, 0);
  // Exercise longer paired numbers in the retained 90px columns without changing calculation data.
  expect(await table.locator(".nav-leg-heading-row .nav-log-pair").evaluateAll(pairs => pairs.every(pair => {
    const values = [pair.firstElementChild!, pair.lastElementChild!];
    const original = values.map(value => value.textContent);
    try {
      values.forEach(value => { value.textContent = "999.9"; });
      const cell = pair.closest("td")!.getBoundingClientRect();
      return values.every(value => {
        const range = document.createRange(); range.selectNodeContents(value);
        const text = range.getBoundingClientRect();
        return text.left >= cell.left && text.right <= cell.right;
      });
    } finally { values.forEach((value, index) => { value.textContent = original[index]; }); }
  }))).toBe(true);

  const checkLayout = async () => {
    const scroll = page.locator(".nav-log-scroll");
    for (const width of [390, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const left of [0, 420, 10000]) {
        await scroll.evaluate((el, value) => { el.scrollLeft = value; }, left);
        await test.step(`NAV LOG grid at ${width}px, scroll ${left}px`, () => expectNavLogPaperGrid(page));
        const geometry = await table.locator("thead .route-name-header").evaluateAll(cells => {
          const [from, to] = cells.map(cell => cell.getBoundingClientRect());
          return { gap: to.left - from.right, left: from.left,
            offset: cells[0].closest(".nav-log-scroll")!.scrollLeft,
            preceding: Array.from(cells[0].parentElement!.querySelectorAll(".vor-reference-header"))
              .reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 2),
            scrollLeft: cells[0].closest(".nav-log-scroll")!.getBoundingClientRect().left };
        });
        expect(Math.abs(geometry.gap)).toBeLessThan(1);
        expect(Math.abs(geometry.left - geometry.scrollLeft - Math.max(0, geometry.preceding - geometry.offset))).toBeLessThan(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    }
  };
  await checkLayout();
  // The same editable DOM node retains focus while errors/manual notes expand its row.
  const input = table.locator('input[aria-label$=" 手動気温"]').first();
  await input.fill("999");
  await expect(input).toBeFocused();
  await input.blur();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const inputRow = input.locator("xpath=ancestor::tr");
  await expect(inputRow.locator(".nav-log-field-error")).toBeVisible();
  expect((await inputRow.boundingBox())!.height).toBeGreaterThan(Math.max(...heights));
  await input.fill("12");
  await expect(input).toBeFocused();
  await input.blur();
  await expect(input).toHaveAttribute("aria-invalid", "false");
  await expect(inputRow.getByText("手入力", { exact: true })).toBeVisible();
  await input.fill("");
  await input.blur();
  await expect(page.locator(".nav-log-edit-status-saved")).toBeVisible();
  const direction = table.locator('input[aria-label$=" 手動風向"]').first();
  const wind = table.locator('input[aria-label$=" 手動風速"]').first();
  await direction.fill("360");
  await wind.fill("201");
  await wind.blur();
  await expect(wind).toHaveAttribute("aria-invalid", "true");
  const windCell = wind.locator("xpath=ancestor::td");
  await expect(windCell.getByText("風向・風速を確認", { exact: true })).toBeVisible();
  await wind.fill("200");
  await expect(wind).toBeFocused();
  await wind.blur();
  await expect(wind).toHaveAttribute("aria-invalid", "false");
  expect(await windCell.locator("input, small").evaluateAll(elements => elements.every(el => {
    const rect = el.getBoundingClientRect(), cell = el.closest("td")!.getBoundingClientRect();
    return rect.left >= cell.left && rect.right <= cell.right && rect.top >= cell.top && rect.bottom <= cell.bottom;
  }))).toBe(true);
  await wind.fill("");
  await direction.fill("");
  await direction.blur();
  await expect(page.locator(".nav-log-edit-status-saved")).toBeVisible();

  const rename = async (old: string, name: string) => {
    await page.getByRole("button", { name: `${old}を編集`, exact: true }).click();
    const field = page.getByRole("textbox", { name: `${old}の名称`, exact: true });
    await field.fill(name);
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(table.locator(".route-to-cell").filter({ hasText: name }).first()).toHaveText(name);
    await page.evaluate(() => document.fonts.ready);
  };
  const medium = "玉名周辺の通過地点";
  await rename("玉名", medium);
  const mediumWidths = await widths();
  expect(mediumWidths[0]).toBeGreaterThan(originalWidths[0]);
  // Detail TO cells have an inset, so sharing a single max width is incorrect.
  expect(mediumWidths[1]).toBeGreaterThan(mediumWidths[0]);
  const long = "玉名付近のとても長い名称を持つ訓練経路上の通過地点ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  await rename(medium, long);
  expect((await widths()).every(width => width <= 160)).toBe(true);
  const longCell = table.locator(".nav-leg-heading-row .route-to-cell").filter({ hasText: long });
  expect((await longCell.boundingBox())!.height).toBeGreaterThan(Math.max(...heights));
  const contentFits = await longCell.evaluate(cell => {
    const range = document.createRange(); range.selectNodeContents(cell);
    const text = range.getBoundingClientRect(), box = cell.getBoundingClientRect();
    return text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom;
  });
  expect(contentFits).toBe(true);
  for (let index = 0; index < 2; index++) await page.getByRole("button", { name: "VOR/DME列を追加" }).click();
  await checkLayout();
  await longCell.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("long-names.png") });
  await page.getByRole("button", { name: /VOR\/DME .*列目を削除/ }).first().click();
  await page.getByRole("button", { name: /VOR\/DME .*列目を削除/ }).first().click();
  await rename(long, "玉名");
  expect(await widths()).toEqual(originalWidths);
  expect(await numericValues()).toEqual(before);
  await checkLayout();
  const addColumn = page.getByRole("button", { name: "VOR/DME列を追加" });
  for (let index = 0; index < 5; index++) await addColumn.click();
  await checkLayout();
  await page.emulateMedia({ media: "print" });
  await expectNavLogPaperGrid(page);
  await page.emulateMedia({ media: "screen" });
  const removeColumn = page.getByRole("button", { name: /VOR\/DME .*列目を削除/ });
  while (await removeColumn.count()) await removeColumn.first().click();
  await expectNavLogPaperGrid(page);
  await table.screenshot({ path: info.outputPath("short-names.png") });
});

if (process.env.VITE_PROJECT_SHARE_EMULATOR === "1") {
  for (const sample of ["visual-cp", "inbound"] as const) {
    test(`#320 read_only_snapshot_route_and_nav_log (${sample})`, async ({ page, baseURL }) => {
      const snapshot = calculatedRecord(sample, "share");
      const draft = snapshot.project.inputs;
      const { name, flight_date, planned_departure_time_jst, route_nodes, visual_references, weather_mode } = draft;
      const { display_rows, summary } = snapshot.calculation;
      const unexpected: string[] = [];
      await page.route("**/*", route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === new URL(baseURL!).origin) {
          if (url.pathname === "/project-share" && request.postDataJSON().action === "read") {
            return route.fulfill({ json: snapshot });
          }
          if (request.method() === "GET" && !["xhr", "fetch"].includes(request.resourceType())) return route.continue();
        }
        unexpected.push(url.pathname);
        return route.abort();
      });
      await page.goto("/#share=" + "x".repeat(43));
      await expect(page.locator(".app-header .header-revision")).toHaveText("閲覧専用");
      await expect(page.locator(".app-header .project-menu-button")).toHaveText(name);
      const panel = page.locator(".app-workspace > .route-workspace > .planning-pane > .planning-pane-scroll");
      await expect(panel.locator(".input-rail .flight-plan-section")).toBeVisible();
      await expect(panel.getByLabel("DATE", { exact: true })).toHaveValue(flight_date);
      await expect(panel.getByLabel("ETD JST", { exact: true })).toHaveValue(planned_departure_time_jst.slice(11, 16));
      await expect(panel.getByLabel("気象モード")).toHaveValue(weather_mode);
      await expect(panel.getByLabel("FUEL gal")).toHaveValue(String(draft.total_usable_fuel_gal));
      await expect(panel.locator(".timeline-leg")).toHaveCount(draft.sections.length);
      await expect(panel.locator(".timeline-leg-metrics").first()).toContainText("TC " + display_rows[0].tc.text);
      await expect(panel.locator(".timeline-altitude input").first()).toHaveValue(String(draft.sections[0].planned_altitude_ft_msl));
      const normal = buildFuelPlanDisplay(calculatedRecord(sample).lastCalculation.outcome);
      const fuelTable = page.locator(".nav-log-focus-target .fuel-plan-table");
      await expect(fuelTable.locator(".fuel-amount")).toHaveText([
        normal.taxiRunupGal, normal.climbGal, normal.cruiseGal, normal.descentGal, normal.tglGal,
        normal.additionalGal, normal.reserveGal, normal.minRequiredGal, normal.extraGal, normal.totalGal,
      ].map(value => value!.toFixed(1) + "G"));
      await expect(fuelTable.locator(".fuel-bof small")).toHaveText(normal.bofGal!.toFixed(1) + " G");
      const times = fuelTable.locator(".fuel-time");
      const expectedTimes = [
        normal.taxiRunupMinutes, normal.climbMinutes, normal.cruiseMinutes, normal.descentMinutes, normal.tglMinutes,
        normal.additionalMinutes, normal.reserveMinutes, normal.minRequiredMinutes, normal.extraMinutes, normal.totalMinutes,
      ].map(value => value === null ? "" : Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0"));
      await expect(times).toHaveText(expectedTimes);
      await expect(page.locator(".fuel-shortage")).toHaveCount(0);
      await expect(page.locator(".planning-route-line")).toBeAttached();
      await expect(page.locator(".timeline-stop")).toHaveCount(route_nodes.length);
      await expect(page.locator(".checkpoint-confirmed-marker")).toHaveCount(
        visual_references.filter((point: { role: string }) => point.role === "CHECK_POINT").length,
      );
      await expect(page.locator(".nav-log-summary dd")).toHaveText([summary.distance.text + " NM", summary.time.text]);
      const table = page.locator(".official-nav-log-table");
      await expect(table.locator(".nav-leg-heading-row").first()).toBeVisible();
      await expect(table.locator(".nav-leg-spacer-row").first()).toBeAttached();
      if (sample === "visual-cp") {
        await expect(table.locator(".nav-log-pair").first()).toHaveText("5 / 5");
      } else {
        const omaru = panel.locator(".timeline-stop").filter({ hasText: "OMARU" });
        await expect(omaru).toHaveCount(1);
        await expect(omaru.locator(".timeline-leg-metrics")).toHaveCount(0);
        const leg = table.locator(".nav-leg-heading-row").filter({ has: page.locator(".route-from-cell", { hasText: "OMARU" }) });
        await expect(leg.locator(".route-to-cell")).toHaveText("SHIRAHAMA");
      }
      await expect(page.locator("input:enabled, textarea, select:enabled, .nav-log-sea-column, .nav-log-vor-column, .notam-panel, .leaflet-tile")).toHaveCount(0);
      await expect(page.locator("button")).toHaveText(["コピーして編集"]);
      if (sample === "visual-cp") {
        delete snapshot.calculation.descent_minutes;
        await page.goto("/#share=" + "z".repeat(43));
        await expect(times).toHaveText(expectedTimes.map((text, i) => [3, 7, 9].includes(i) ? "" : text));
        await expect(page.locator("button")).toHaveText(["コピーして編集"]);
      }
      expect(unexpected).toEqual([]);
    });
  }

  test("#320 displays fuel shortage status for negative EXTRA in shared read-only fuel plan", async ({ page }) => {
    const snapshot = calculatedRecord("visual-cp", "share");
    await page.route("**/project-share", route => route.fulfill({ json: snapshot }));
    const cases = [[-1.25, "燃料不足 1.3 gal"], [-0.05, "燃料不足 0.1 gal"],
      [-0.01, "燃料不足 < 0.1 gal"], [0, null], [null, null]] as const;
    for (const [index, [extra, expected]] of cases.entries()) {
      await page.goto("about:blank");
      snapshot.calculation.fuel_plan.extra_gal = extra;
      await page.goto("/#share=" + String(index).repeat(43));
      await expect(page.locator(".fuel-plan-heading")).toBeVisible();
      await expect(page.locator(".fuel-shortage")).toHaveText(
        expected ? [expected] : [],
        { timeout: 3000 },
      );
    }
  });

  test("#320 preserves post-copy edits when returning from another shared project in the same tab", async ({ page }) => {
    const snapshot = calculatedRecord("visual-cp", "share");
    let checks = 0;
    await page.route("**/project-share", route => {
      if (route.request().postDataJSON().action === "read") return route.fulfill({ json: snapshot });
      checks++;
      return route.fulfill({ json: {} });
    });
    await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404 }));
    const copy = page.getByRole("button", { name: "コピーして編集" });
    await page.goto("/#share=" + "x".repeat(43));
    await copy.click();
    const fuel = page.getByLabel("FUEL gal", { exact: true });
    await expect(fuel).toBeEnabled();
    await fuel.fill("83");
    await fuel.blur();
    const working = () => page.evaluate(key =>
      JSON.parse(sessionStorage.getItem(key) ?? "null")?.working?.project, artifactSessionKey);
    await expect.poll(async () => (await working())?.total_usable_fuel_gal).toBe(83);
    const { id } = await working();
    await page.goto("/#share=" + "y".repeat(43));
    await expect(copy).toBeVisible();
    await page.goBack();
    await expect(fuel).toBeEnabled();
    await expect(fuel).toHaveValue("83", { timeout: 5000 });
    expect((await working()).id).toBe(id);
    expect(checks).toBe(1);
  });
}
