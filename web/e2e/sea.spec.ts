import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { seaNeedsEvaluation, type SeaTerrain } from "../src/sea";
import { expect } from "@playwright/test";
import { resolve } from "node:path";
import { test, artifactSessionKey } from "./helpers/localArtifact";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { openProjectMenu } from "./helpers/header";

test.beforeEach(async ({ page }) => {
  // Only SEA downloads should satisfy the pending and reuse assertions. The WX
  // profile has independent coverage in wx-route-profile.spec.ts.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (url, init) => init?.priority === "low" && String(url).includes("/xyz/dem_png/")
      ? Promise.resolve(new Response(null, { status: 404 }))
      : fetch(url, init);
  });
});

for (const width of [1100, 1440]) {
  const restore = width === 1100 ? "reopen saved plan" : "reload";
  test(`#314 SEA automatic/unknown, ${restore}, recalculation and workflow positions (${width}px)`, { tag: "@sea-detail" }, async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    // Keep all SEA intervals pending until the loading state has been observed.
    let releaseTerrain!: () => void;
    const terrainGate = new Promise<void>(resolve => { releaseTerrain = resolve; });
    let heldFirstTile = false;
    await page.route("**/xyz/dem_png/**", async route => {
      heldFirstTile = true;
      await terrainGate;
      const unavailable = width === 1100 && route.request().url().endsWith("/14169/6660.png");
      await route.fulfill({ status: unavailable ? 503 : 404, body: "fixture missing" });
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    await enterImportWorkflow(page);
    await page.locator('#route-file').setInputFiles(resolve("e2e/fixtures/terrain/sea-route.kml"));
    await confirmImportedDraft(page);
    await expect.poll(() => heldFirstTile).toBe(true); // #526 starts before NAV LOG calculation.
    await expect(page.locator(".nav-log-table")).toHaveCount(0);
    await page.getByLabel("気象モード").selectOption("FTD");
    await page.getByLabel("地上風向 ° FROM").fill("360");
    await page.getByLabel("地上風速 kt").fill("15");
    await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
    await page.getByLabel("5,000 ft風速 kt").fill("30");
    for (const input of await page.locator('input[aria-label$="出発Legの計画高度"]').all()) {
      await input.fill("2500"); await input.blur();
    }
    if (width === 1100) {
      await openProjectMenu(page);
      await page.getByLabel("プロジェクト", { exact: true }).fill("SEA pending");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    }
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    const table = page.locator(".nav-log-table");
    await expect(table).toBeVisible();
    await expect(page.locator(".nav-log-sea-table")).toHaveCount(0);
    const headers = await table.locator("thead th").allTextContents();
    expect(headers.slice(headers.indexOf("TO"), headers.indexOf("TO") + 3)).toEqual(["TO", "SEAft MSL", "PAft"]);
    await expect(page.getByText("経路の左右3 NM", { exact: false })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "地形を再取得" })).toHaveClass(/secondary-button/);
    await expect(page.locator(".sea-panel details, .sea-panel input, .sea-panel code")).toHaveCount(0);
    await expect(page.getByText("地形点KML・DEMの取得状況と出典", { exact: true })).toHaveCount(0);
    const pending = table.locator(".nav-log-sea-cell").filter({ hasText: "取得中" }).first();
    await expect(pending).toBeVisible();
    await expect(pending.locator(".sea-loading-icon")).toBeVisible();
    await expect(page.locator(".sea-warning")).toHaveCount(0);
    const readWorking = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
    const before = await readWorking();
    expect(before.last_calculation).toBeTruthy();
    releaseTerrain();
    // Acquisition has a 60 s budget; assert completion before the settled UI.
    await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
    const first = table.locator('.nav-log-sea-cell[data-display-text="未確定"]').first();
    await expect(first).toHaveAttribute("data-display-text", "未確定");
    await expect(table.locator(".sea-loading-icon")).toHaveCount(0);
    await expect(first.locator("input, button")).toHaveCount(0);
    await expect(page.locator(".sea-warning").first()).toContainText("SEAは未確定です");
    const settled = await readWorking();
    expect(settled.last_calculation).toEqual(before.last_calculation);
    const result = before.outcome;
    const records = Object.values(settled.project.metadata.sea.records) as { terrain: SeaTerrain }[];
    expect(records.some(record => record.terrain.missing > 0)).toBe(true);
    expect(records.some(record => record.terrain.not_acquired > 0)).toBe(width === 1100);
    if (width === 1100) {
      await expect(page.locator(".sea-caution-panel")).toHaveCount(0);
      await openProjectMenu(page);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
      await page.getByRole("button", { name: "新規", exact: true }).click();
      await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
      await openProjectMenu(page);
      await page.getByLabel("保存済み", { exact: true }).selectOption(before.project.id);
      await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
    } else {
      await page.reload();
      await enterImportWorkflow(page);
    }
    await expect(first).toHaveAttribute("data-display-text", "未確定");
    const restored = await readWorking();
    expect(restored.project.route_nodes).toEqual(before.project.route_nodes);
    expect(restored.project.sections).toEqual(before.project.sections);
    expect(restored.project.total_usable_fuel_gal).toEqual(before.project.total_usable_fuel_gal);
    expect(restored.project.ftd_weather).toEqual(before.project.ftd_weather);
    expect(restored.outcome).toEqual(result);
    expect(restored.last_calculation).toEqual(before.last_calculation);
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
    const again = (await readWorking()).outcome;
    expect(again.summary).toEqual(result.summary);
    expect(again.fuel_plan).toEqual(result.fuel_plan);
    // Sample one frame, as in expectPlanningLayout: recalculation scrolls smoothly.
    const [map, pane, navlog, sea] = await page.evaluate(() =>
      [".map-frame", ".planning-pane", ".nav-log-scroll", ".sea-panel"].map(selector => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
    expect(map!.x + map!.width).toBeLessThanOrEqual(pane!.x + 2);
    expect(Math.abs(map!.y - pane!.y)).toBeLessThan(3);
    expect(navlog!.y).toBeGreaterThan(map!.y + map!.height);
    expect(sea!.y).toBeGreaterThan(navlog!.y);
    await expect(first).toHaveAttribute("data-display-text", "未確定");
    if (width === 1440) {
      // Seed two CPs on one physical Leg, then let the real Local engine project
      // and calculate them. Identical names must not merge the SEA intervals.
      await page.evaluate(key => {
        const session = JSON.parse(sessionStorage.getItem(key)!);
        const project = session.working.project;
        const section = project.sections[1];
        const start = project.route_nodes.find((node: any) => node.id === section.from_node_id);
        const end = project.route_nodes.find((node: any) => node.id === section.to_node_id);
        for (const fraction of [0.3, 0.7]) project.visual_references.push({
          id: crypto.randomUUID(), name: "SEA CP", role: "CHECK_POINT", source: "WEB_MANUAL",
          linked_section_id: section.id,
          latitude_deg: start.latitude_deg + fraction * (end.latitude_deg - start.latitude_deg),
          longitude_deg: start.longitude_deg + fraction * (end.longitude_deg - start.longitude_deg),
        });
        sessionStorage.setItem(key, JSON.stringify(session));
      }, artifactSessionKey);
      await page.reload();
      await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
      const cpRows = table.locator('tr[data-row-type="CALCULATION_ZONE"]').filter({ has: page.locator('.route-to-cell', { hasText: /^SEA CP$/ }) });
      await expect(cpRows).toHaveCount(2);
      const cpCells = cpRows.locator(".nav-log-sea-cell");
      await expect(cpCells).toHaveCount(2);
      await expect(cpCells.locator("input")).toHaveCount(0);
      await page.reload();
      await expect(cpCells).toHaveCount(2);
      await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
      // EOC is between these CPs: the last cruise interval ends at EOC, not at the second CP.
      await expect(cpCells).toHaveText(["未確定", ""]);
      const eocSea = table.locator('tr[data-row-type="CALCULATION_ZONE"]').filter({
        has: page.locator('.route-to-cell', { hasText: /^EOC$/ }),
      }).locator(".nav-log-sea-cell");
      await expect(eocSea).toHaveText("未確定");
      const state = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
      expect(state.outcome.check_point_projections).toHaveLength(2);
      // The last CP-to-TP interval ends after cruise; only three intervals overlap cruise.
      await expect(table.locator(".nav-log-sea-cell").filter({ hasText: /未確定|[0-9]/ }))
        .toHaveCount(3);
    }
    await page.locator(".nav-log-section").screenshot({ path: `/tmp/issue485-sea-${width}.png` });
    expect(errors).toEqual([]);
  });
}

for (const partial of [false, true]) {
test(`#314 #496 ${partial ? "partial" : "complete"} DEM, automatic values and retained diagnostics without detail UI`, { tag: "@sea-detail" }, async ({ page }) => {
  const display = partial ? "1100*" : "1100";
  // Allow initial readiness, reload recovery, and explicit DEM reacquisition to complete.
  test.setTimeout(300_000);
  const { deflateSync } = await import("node:zlib");
  // Numeric RGB fixture, 30.48 m = exactly 100 ft. PNG chunks have genuine CRCs.
  const crc = (data: Buffer) => {
    let c = 0xffffffff;
    for (const b of data) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0); }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (name: string, data: Buffer) => {
    const type = Buffer.from(name), length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); sum.writeUInt32BE(crc(Buffer.concat([type, data])));
    return Buffer.concat([length, type, data, sum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(256); header.writeUInt32BE(256, 4); header[8] = 8; header[9] = 2;
  const encodeTile = (centimetres: number) => {
    const raw = Buffer.alloc(256 * 769);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      raw.writeUIntBE(partial && x % 2 === 0 ? 0x800000 : centimetres, y * 769 + x * 3 + 1, 3);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  };
  let png = encodeTile(3048);
  const tileRequests: string[] = [];
  await page.route("**/xyz/dem_png/**", route => {
    tileRequests.push(route.request().url());
    return route.fulfill({ contentType: "image/png", body: png });
  });
  await page.goto("/"); await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(resolve("e2e/fixtures/terrain/sea-route.kml"));
  await confirmImportedDraft(page);
  // Finish the full-route acquisition before this test measures requests for changed cruise bounds.
  await expect.poll(() => page.evaluate(key => {
    const project = JSON.parse(sessionStorage.getItem(key)!).working.project;
    const records = Object.values(project.metadata.sea?.records ?? {}) as { terrain: SeaTerrain }[];
    return records.length === project.sections.length && records.every(record => record.terrain.evaluated);
  }, artifactSessionKey), { timeout: 90_000 }).toBe(true);
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360"); await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270"); await page.getByLabel("5,000 ft風速 kt").fill("30");
  for (const input of await page.locator('input[aria-label$="出発Legの計画高度"]').all()) {
    await input.fill("2500"); await input.blur();
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  const first = page.locator(".nav-log-sea-cell").filter({ hasText: /未確定|[0-9]/ }).first();
  await expect(first).toHaveAttribute("data-display-text", display, { timeout: 90_000 });
  // Results now arrive per interval; capture the saved project only after all finish.
  await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
  await expect(first.locator("input")).toHaveCount(0);
  const legend = page.locator(".wx-result .wx-profile-legend");
  await legend.locator("summary").click();
  const evidence = legend.getByRole("table", { name: "巡航区間のSEA根拠" });
  await expect(evidence).toBeVisible();
  const row = evidence.locator("tbody tr").first();
  await expect(row.locator("td").nth(0)).toHaveText(partial ? "100 部分欠測" : "100");
  await expect(row.locator("td").nth(1)).toHaveText(display);
  await legend.locator("summary").click();
  const saved = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working.project.metadata.sea, artifactSessionKey);
  const records = Object.values(saved.records) as { terrain: { complete: boolean; evaluated: boolean; required: number; valid: number; provenance: { url: string; acquiredAt: string; sha256: string }[] } }[];
  const terrain = records[0]!.terrain;
  expect(terrain.complete).toBe(!partial);
  expect(terrain.required).toBeGreaterThan(0);
  if (partial) expect(terrain.valid).toBeLessThan(terrain.required);
  else expect(terrain.valid).toBe(terrain.required);
  expect(terrain.provenance.length).toBeGreaterThan(0);
  const { createHash } = await import("node:crypto");
  for (const source of terrain.provenance) {
    expect(source.url).toMatch(/^https:\/\/cyberjapandata\.gsi\.go\.jp\/xyz\/dem_png\/14\/\d+\/\d+\.png$/);
    expect(Number.isFinite(Date.parse(source.acquiredAt))).toBe(true);
    expect(source.sha256).toBe(createHash("sha256").update(png).digest("hex"));
    await expect(page.getByText(source.sha256, { exact: true })).toHaveCount(0);
  }
  await expect(page.locator(".sea-panel details, .sea-panel input, .sea-panel code")).toHaveCount(0);
  await page.reload();
  await enterImportWorkflow(page);
  await expect(first).toHaveAttribute("data-display-text", display);
  const cautionPanel = page.locator(".sea-caution-panel");
  await expect(cautionPanel).toHaveCount(0);
  const restored = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working.project.metadata.sea, artifactSessionKey);
  expect(restored).toEqual(saved);
  const reacquire = page.getByRole("button", { name: "地形を再取得" });
  const readSea = () => page.evaluate(key =>
    JSON.parse(sessionStorage.getItem(key)!).working.project.metadata.sea, artifactSessionKey);
  const recalculate = () => page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();

  const peakButton = first.getByRole("button");
  const marker = page.locator(".route-map .sea-peak-marker");
  const popup = page.locator(".route-map .sea-peak-popup");
  await expect(marker.first()).toBeVisible();
  const count = await marker.count();
  await marker.first().click();
  await expect(popup).toContainText("最高標高 30.48 m・国土地理院 DEM10B");
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(marker).toHaveCount(count);
  await peakButton.click();
  await expect(marker.first()).toBeInViewport();
  await expect(popup).toContainText(`SEA ${display} ft`);
  await expect(popup).toContainText("最高標高 30.48 m・国土地理院 DEM10B");
  await expect(peakButton).toHaveAttribute("aria-pressed", "true");

  // Fuel changes leave RCA/EOC unchanged; the saved terrain should remain reusable.
  const beforeFuelChange = tileRequests.length;
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await fuel.fill("89");
  await expect(marker).toHaveCount(0);
  await expect(page.locator(".wx-result .wx-stale")).toBeVisible();
  await expect(legend.locator(".wx-terrain-legend table")).toHaveCount(0);
  await recalculate();
  await expect(marker).toHaveCount(count);
  await expect(popup).toHaveCount(0);
  await expect(first).toHaveAttribute("data-display-text", display);
  await expect(reacquire).toBeEnabled({ timeout: 90_000 });
  expect(await readSea()).toEqual(restored);
  expect(tileRequests).toHaveLength(beforeFuelChange);

  // On this fixture the wind moves the cruise bounds. Permit requests for newly
  // evaluated intervals only, without coupling the test to a fixed tile count.
  const beforeWindChange = tileRequests.length;
  await page.getByLabel("地上風速 kt").fill("16");
  await recalculate();
  await expect(first).toHaveAttribute("data-display-text", display);
  type TerrainRecord = (typeof records)[number];
  const isNewRecord = ([key]: [string, TerrainRecord]) => !(key in restored.records);
  const readRecords = async () => Object.entries((await readSea()).records as Record<string, TerrainRecord>);
  // Automatic acquisition starts after the calculation paints, so wait for
  // an evaluated new record before using the button as the completion signal.
  await expect.poll(async () => (await readRecords()).some(entry =>
    isNewRecord(entry) && entry[1].terrain.evaluated), { timeout: 90_000 }).toBe(true);
  await expect(reacquire).toBeEnabled({ timeout: 90_000 });
  const recalculated = await readRecords();
  for (const [key, record] of recalculated.filter(entry => !isNewRecord(entry))) {
    expect(record).toEqual(restored.records[key]);
  }
  const changedCoverage = new Set(recalculated.filter(isNewRecord).flatMap(([, record]) =>
    record.terrain.provenance.map(source => source.url)));
  const windRequests = tileRequests.slice(beforeWindChange);
  expect(windRequests.length).toBeGreaterThan(0);
  expect(windRequests.filter(url => !changedCoverage.has(url))).toEqual([]);
  // A saved number remains readable while an explicit reacquisition is in flight.
  let releaseRetry!: () => void;
  const retryGate = new Promise<void>(resolve => { releaseRetry = resolve; });
  let heldRetryTile = false;
  await page.route("**/xyz/dem_png/**", async route => {
    if (!heldRetryTile) {
      heldRetryTile = true;
      await retryGate;
    }
    await route.fallback();
  });
  await page.getByRole("button", { name: "地形を再取得" }).click();
  await expect(first.locator(".sea-loading-icon")).toBeVisible();
  await expect.poll(() => heldRetryTile).toBe(true);
  await expect(marker).toHaveCount(0);
  await expect(first).toContainText(display);
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("SEA pending");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working.project.name,
    artifactSessionKey)).toBe("SEA pending");
  await fuel.fill("1");
  await recalculate();
  // Editing inputs can retire the earlier acquisition. Whether the pending
  // icon survives is not the contract; a late result must not undo the edit.
  const persistedCalculation = () => page.evaluate(key => {
    const working = JSON.parse(sessionStorage.getItem(key)!).working;
    return {
      name: working.project.name,
      fuel: working.project.total_usable_fuel_gal,
      calculatedFuel: working.outcome?.fuel_plan?.total_usable_gal,
    };
  }, artifactSessionKey);
  const expectedCalculation = { name: "SEA pending", fuel: 1, calculatedFuel: 1 };
  await expect.poll(persistedCalculation).toEqual(expectedCalculation);
  releaseRetry();
  await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
  await expect(first.locator(".sea-loading-icon")).toHaveCount(0);
  await expect(first).toHaveAttribute("data-display-text", display);
  await expect(fuel).toHaveValue("1");
  await expect.poll(persistedCalculation).toEqual(expectedCalculation);
  await expect(cautionPanel).toHaveCount(0);
  await expect(page.locator(".sea-reference-note")).toHaveCount(partial ? 1 : 0);
  if (partial) {
    for (const width of [1100, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      const [map, pane, navlog, note] = await page.evaluate(() =>
        [".map-frame", ".planning-pane", ".nav-log-scroll", ".sea-reference-note"].map(selector => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
          return { x, y, width, height };
        }));
      expect(map!.x + map!.width).toBeLessThanOrEqual(pane!.x + 2);
      expect(Math.abs(map!.y - pane!.y)).toBeLessThan(3);
      expect(navlog!.y).toBeGreaterThan(map!.y + map!.height);
      expect(note!.y).toBeGreaterThanOrEqual(navlog!.y + navlog!.height);
      await page.locator(".nav-log-section").screenshot({ path: test.info().outputPath(`sea-reference-${width}.png`) });
    }
    // Project JSON excludes diagnostics; verify retained terrain and the rendered reference values.
    const retained = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working.project.metadata.sea.records, artifactSessionKey);
    expect(Object.values(retained).every((item: any) => item.terrain.evaluated && item.terrain.missing > 0)).toBe(true);
    const values = await page.locator('.nav-log-sea-cell[data-display-text]:not([data-display-text=""])')
      .evaluateAll(cells => cells.map(cell => cell.getAttribute("data-display-text")));
    expect(values.length).toBeGreaterThan(0);
    expect(values.every(value => value === "1100*")).toBe(true);
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(first).toHaveAttribute("data-display-text", display);
  }
  // Restore an old manual override alongside complete high terrain: only the
  // automatic reference participates, while saved navigation values stay intact.
  await page.evaluate(key => {
    const session = JSON.parse(sessionStorage.getItem(key)!);
    for (const record of Object.values(session.working.project.metadata.sea.records) as any[]) {
      record.manual_ft = 1;
      record.terrain.maximum_m = 3048;
    }
    const points = Object.values(session.working.project.metadata.sea.coordinates) as { dem: number[] }[];
    for (const point of points) point.dem = points[0]!.dem;
    session.working.outcome.rjfm_inbound_guidance = {
      status: "WARNING", message: "試験用の経路延長案内",
    };
    sessionStorage.setItem(key, JSON.stringify(session));
  }, artifactSessionKey);
  await page.reload();
  await enterImportWorkflow(page);
  await expect(first).toHaveAttribute("data-display-text", partial ? "11000*" : "11000");
  await expect(cautionPanel).toHaveCount(1);
  await expect(page.locator(".nav-log-focus-target + .rjfm-inbound-guidance")).toBeVisible();
  const tableToFooter = partial
    ? ".nav-log-scroll + .sea-reference-note + .nav-log-footer"
    : ".nav-log-scroll + .nav-log-footer";
  await expect(page.locator(`.nav-log-section > ${tableToFooter} > .sea-caution-panel`)).toBeVisible();
  await expect(cautionPanel).toHaveAccessibleName("巡航高度が自動SEA未満");
  await expect(page.locator(".fuel-plan-heading .fuel-shortage")).toBeVisible();
  await page.setViewportSize({ width: 844, height: 1000 });
  const desktop = await cautionPanel.evaluate(panel => {
    const note = panel.getBoundingClientRect();
    const fuel = document.querySelector(".fuel-plan-section")!.getBoundingClientRect();
    const terrain = document.querySelector(".sea-panel")!.getBoundingClientRect();
    return note.left > fuel.right && note.top === fuel.top && note.bottom <= terrain.top
      && note.left === terrain.left && note.right === terrain.right;
  });
  expect(desktop).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const rows = page.locator(".sea-caution");
  const highSeaCells = page.locator(`.nav-log-sea-cell[data-display-text="${partial ? "11000*" : "11000"}"]`);
  const highSeaCount = await highSeaCells.count();
  expect(highSeaCount).toBeGreaterThan(1);
  await expect(marker).toHaveCount(1);
  for (const cell of [highSeaCells.first(), highSeaCells.nth(1)]) {
    await cell.evaluate(el => el.scrollIntoView({ block: "start" }));
    await expect(marker).not.toBeInViewport();
    await cell.getByRole("button").click();
    await expect(cell.getByRole("button")).toHaveAttribute("aria-pressed", "true");
    await expect(marker).toBeInViewport();
  }
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(highSeaCount);
  await expect(cautionPanel.locator(".sea-caution")).toHaveCount(highSeaCount);
  await expect(rows).toHaveText(Array.from({ length: highSeaCount }, () =>
    /^.+ → .+ 巡航 2500 ft < SEA 11000 ft$/));
  const highCautions = await rows.allTextContents();
  expect(new Set(highCautions).size).toBe(highSeaCount);
  if (partial) {
    await page.setViewportSize({ width: 390, height: 844 });
    const fits = await cautionPanel.evaluate(panel => {
      const { left, right } = panel.getBoundingClientRect();
      const log = document.querySelector(".nav-log-scroll")!.getBoundingClientRect();
      const fuel = document.querySelector(".fuel-plan-section")!.getBoundingClientRect();
      return left === log.left && right === log.right && panel.scrollWidth <= panel.clientWidth
        && panel.getBoundingClientRect().bottom <= fuel.top;
    });
    expect(fits).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => {
      const texts: string[] = [];
      (window as any).__seaPngTexts = texts;
      const original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
        texts.push(text);
        return original.call(this, text, x, y, maxWidth!);
      };
    });
    const pngDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "PNG", exact: true }).click();
    expect((await pngDownload).suggestedFilename()).toMatch(/\.png$/);
    const texts = await page.evaluate(() => (window as any).__seaPngTexts as string[]);
    expect(texts).toContain("11000*");
    expect(texts.join("")).toContain("実際のSEAは表示値より高い可能性があります。");
    expect(texts.join("")).not.toMatch(/Caution|燃料不足|巡航高度が自動SEA未満|巡航 2500 ft/);
  }
  const altitude = page.locator(".nav-log-table").getByRole("spinbutton", { name: /計画高度$/ }).first();
  await altitude.fill("3500");
  // The NAV LOG editor commits on blur. The existing caution still applies to the committed altitude.
  await expect(rows.first()).toContainText("巡航 2500 ft < SEA 11000 ft");
  await altitude.blur();
  await expect(cautionPanel).toHaveCount(0);
  // This short route has no valid RCA/EOC at 3,500 ft. A stale reference
  // must not produce a caution until valid cruise bounds are restored.
  await expect(page.locator(".issue-item[data-issue-code=RCA_BEYOND_FIRST_TURN]")).toBeVisible();
  await expect(cautionPanel).toHaveCount(0);
  await altitude.fill("2500");
  await altitude.blur();
  // The real DEM fixture, not the injected legacy record, drives recovered
  // cruise evaluation. Verify valid SEA and no stale caution before re-fetching.
  await expect(first).toHaveAttribute("data-display-text", display, { timeout: 90_000 });
  await expect(reacquire).toBeEnabled({ timeout: 90_000 });
  await expect(cautionPanel).toHaveCount(0);
  const beforeExplicitRetry = tileRequests.length;
  await peakButton.click();
  await expect(marker.first()).toBeVisible();
  let nextTile!: () => void;
  let requests = 0;
  if (partial) {
    await page.route("**/xyz/dem_png/**", async route => {
      requests++;
      if (requests === 2 || requests === 3) await new Promise<void>(resolve => { nextTile = resolve; });
      await route.fallback();
    });
  }
  await reacquire.click();
  await expect(popup).toHaveCount(0);
  await expect.poll(() => tileRequests.length).toBeGreaterThan(beforeExplicitRetry);
  if (partial) {
    await expect.poll(() => requests).toBe(2);
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAccessibleName(/暫定、標高 30.48 m/);
    const original = await marker.elementHandle();
    const start = await marker.evaluate(el => el.style.transform);
    png = encodeTile(91_440);
    nextTile();
    await expect.poll(() => requests).toBe(3);
    await expect(marker).toHaveAccessibleName(/暫定、標高 914.4 m/);
    expect(await marker.evaluate((el, old) => el === old, original)).toBe(true);
    expect(await marker.evaluate(el => el.style.transform)).not.toBe(start);
    nextTile();
  }
  await expect(reacquire).toBeEnabled({ timeout: 90_000 });
  await expect(first).toHaveAttribute("data-display-text", partial ? "4000*" : display);
  await expect(marker.first()).toHaveAccessibleName(/確定、標高/);
  await expect(marker.and(page.locator(".is-provisional"))).toHaveCount(0);
  if (partial) {
    await expect(rows).toHaveText(highCautions.map(text => text.replace("11000 ft", "4000 ft")));
    await peakButton.click();
    await expect(popup).toContainText("最高標高 914.4 m・国土地理院 DEM10B");
    await page.getByRole("button", { name: "経路を編集", exact: true }).click();
    await expect(marker).toHaveCount(0);
    await expect(popup).toHaveCount(0);
  } else {
    await expect(cautionPanel).toHaveCount(0);
    // Reject the second save through the real geometry check after one interval committed.
    await page.evaluate(() => {
      const post = Worker.prototype.postMessage;
      let saves = 0;
      Worker.prototype.postMessage = function(message, ...options: any[]) {
        if (message.type === "APPLY" && message.argumentList?.[0]?.value === "updateSea" && ++saves === 2) {
          message.argumentList[1].value.geometry_key = "stale";
          Worker.prototype.postMessage = post;
        }
        return post.call(this, message, ...options);
      };
    });
    await reacquire.click();
    await expect(page.getByText(/地形データを反映できませんでした/)).toBeVisible();
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAccessibleName(/確定、標高 30.48 m/);
    await expect(page.locator(".nav-log-sea-cell button")).toHaveCount(1);
    await peakButton.click();
    await expect(popup).toContainText("SEA 1100 ft");
    await reacquire.click();
    await expect(reacquire).toBeEnabled({ timeout: 90_000 });
    await expect(marker).toHaveCount(count);
  }
});

}

test("#314 #485 #526 final visual CP intervals leave SEA blank outside cruise", { tag: "@local-main" }, async ({ page }) => {
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await openCalculatedProject(page, calculatedRecord("visual-cp"));
  const rows = page.locator(".nav-log-table tr[data-sea-only]");
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
  const last = page.locator('.nav-log-table tr[data-row-type="PHYSICAL_LEG_SUMMARY"]').last();
  await expect(last.locator(".nav-log-sea-cell")).toHaveText("");
  await expect(page.locator(".sea-warning").filter({ hasText: /VISUAL CP/ })).toHaveCount(0);
  // Only settled evidence must survive unchanged. Restore can still evaluate other intervals.
  const records: Record<string, { terrain: SeaTerrain }> = await page.evaluate(key =>
    JSON.parse(sessionStorage.getItem(key)!).working.project.metadata.sea.records, artifactSessionKey);
  const settled = Object.fromEntries(Object.entries(records).filter(([, record]) => !seaNeedsEvaluation(record.terrain)));
  expect(Object.keys(settled).length).toBeGreaterThan(0);
  await page.reload();
  await expect(last.locator(".nav-log-sea-cell")).toHaveText("");
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole("button", { name: "地形を再取得" })).toBeEnabled({ timeout: 90_000 });
  const restored = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  expect(restored.outcome.check_point_projections).toHaveLength(2);
  expect(restored.project.metadata.sea.records).toEqual(expect.objectContaining(settled));
});
