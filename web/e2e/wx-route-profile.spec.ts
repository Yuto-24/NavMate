import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { test, artifactSessionKey } from "./helpers/localArtifact";
import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";

test("#376 WX updates live Planning inputs, uses FTD and returns to preview when inputs change", { tag: "@local-main" }, async ({ page }) => {
  await page.context().route("**/api/**", route => route.abort());
  await page.context().route("**/xyz/dem_png/**", route => route.abort());
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/");
  await enterImportWorkflow(page);
  const panel = page.locator(".wx-profile");
  await expect(panel).toHaveCount(0);
  await page.locator("#route-file").setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);

  const chart = panel.locator("figure");
  await expect(chart).toBeVisible();
  await expect(chart).toHaveAttribute("data-profile-kind", "preview");
  await expect(chart.locator(".wx-profile-marker")).toHaveCount(0);
  await expect(chart.getByRole("img", { name: "経路の距離と高度" })).toBeVisible();
  await expect(panel.getByText("表示条件", { exact: true })).toHaveCount(0);
  await expect(chart.locator(".wx-profile-altitude-key i")).toHaveCSS("border-top-style", "dashed");
  for (const width of [390, 700, 701, 768, 839, 840, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await panel.evaluate(element => {
      const workspace = element.closest(".route-workspace")!;
      const map = workspace.querySelector(".map-frame")!.getBoundingClientRect();
      const pane = workspace.querySelector(".planning-pane")!.getBoundingClientRect();
      const graph = element.getBoundingClientRect();
      const plot = element.querySelector("svg")!.getBoundingClientRect();
      if (innerWidth <= 700) return graph.width >= pane.width - 1 && graph.bottom <= pane.top + 1;
      return graph.top >= map.bottom - 1 && Math.abs(graph.right - map.right) <= 1 &&
        graph.right <= pane.left && Math.abs(graph.bottom - pane.bottom) <= 1 &&
        Math.abs(graph.bottom + scrollY - innerHeight) <= 12 && plot.height >= 220;
    })).toBe(true);
  }

  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  await expect(chart.locator("svg")).toContainText("09:00");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  await expect(chart.getByText("FTD 風", { exact: true })).toBeVisible();
  await expect(chart.locator("svg")).toContainText("270° / 30 kt");
  await expect(chart).not.toContainText(/\d+\.\d+ kt/);
  await expect(chart).not.toContainText("未接続");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    await input.fill(altitude!);
    await input.blur();
  }
  await expect(chart.locator("polyline title").filter({ hasText: "7,500 ft MSL" })).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-profile-kind", "preview");
  await page.emulateMedia({ colorScheme: "dark" });
  const calculate = page.getByRole("button", { name: "NAV LOGを作る", exact: true });
  await expect(calculate).toHaveCSS("background-color", "rgb(194, 65, 12)");
  await calculate.click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
  await expect(chart.locator(".wx-profile-marker").filter({ hasText: "EOC" })).toHaveCount(1);
  await chart.locator(".wx-profile-legend summary").click();
  await expect(chart.getByText("計算後（参考）", { exact: true })).toBeVisible();
  await expect(chart.locator(".wx-profile-altitude-key i")).toHaveCSS("border-top-style", "solid");
  const values = chart.getByRole("table", { name: "断面図の距離・高度・通過時刻" });
  await expect(values.getByRole("row").filter({ hasText: "出発" })).toContainText("2026/09/11 09:00");
  await expect(values.getByRole("row").filter({ hasText: "EOC" })).toContainText("2026/09/11");
  const output = page.locator(".wx-result");
  await expect(output.locator("svg")).toContainText("9,500");
  await expect(output.locator("svg")).toContainText("270° / 30 kt");
  await expect(output.locator(".wx-profile-marker").filter({ hasText: "EOC" })).toHaveCount(1);
  await expect(output.locator(".wx-stale")).toHaveCount(0);
  await page.getByLabel("ETD JST", { exact: true }).fill("10:30");
  await expect(chart).toHaveAttribute("data-profile-kind", "preview");
  await expect(chart.locator("svg")).toContainText("10:30");
  await expect(output.locator(".wx-stale")).toHaveText("再計算前の結果を表示中");
  await expect(output.locator("svg")).toContainText("09:00");
  await expect(output.locator("svg")).not.toContainText("10:30");
  const pending = page.waitForEvent("download");
  await output.getByRole("button", { name: "断面図をPNGで保存" }).click();
  const png = await pending;
  expect(png.suggestedFilename()).toMatch(/^navlog-profile_.*JST\.png$/);
  const bytes = readFileSync(await png.path());
  expect(bytes.toString("ascii", 1, 4)).toBe("PNG");
  expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(820);
  expect(bytes.length).toBeGreaterThan(12000);
  await expect(chart.locator(".wx-profile-marker")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "NAV LOGを再計算", exact: true }))
    .toHaveCSS("background-color", "rgb(194, 65, 12)");
});

test("#376 WX FORECAST samples real MSM at multiple heights before altitude or NAV LOG", { tag: "@local-main" }, async ({ page }) => {
  await page.context().route("**/xyz/dem_png/**", route => route.fulfill({
    contentType: "image/png", path: resolve("e2e/fixtures/terrain/dem-signed.png"),
  }));
  // Leave a gap on the RJFM–米ノ津 leg while the rest of the route has elevation.
  await page.context().route("**/xyz/dem_png/14/14149/*.png", route => route.fulfill({ status: 404 }));
  const fixture = resolve("../tests/fixtures/msm-portable");
  const catalog = JSON.parse(readFileSync(resolve(fixture, "catalog.json"), "utf8"));
  let requests = 0;
  let payloads = 0;
  await page.context().route("**/weather/msm/catalog.json", route => {
    requests++;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      ...catalog, generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }) });
  });
  await page.context().route("**/weather/msm/*.npz", route => {
    payloads++;
    return route.fulfill({
      contentType: "application/octet-stream",
      body: readFileSync(resolve(fixture, new URL(route.request().url()).pathname.split("/").at(-1)!)),
    });
  });
  await page.addInitScript(() => {
    const endpoint = window as unknown as { wxQueries: { run: string | null }[] };
    endpoint.wxQueries = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      postMessage(message: { path?: string[]; argumentList?: { value: { run: string | null } }[] },
        transfer?: Transferable[]) {
        if (message.path?.[0] === "getWxProfile" && message.argumentList?.[0] && !("moisture" in message.argumentList[0].value)) {
          endpoint.wxQueries.push(message.argumentList[0].value);
        }
        super.postMessage(message, transfer ?? []);
      }
    };
  });
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  const editable = ["RJFM", "米ノ津", "玉名"].map(name =>
    page.getByLabel(`${name}出発Legの計画高度`, { exact: true }));
  for (const field of editable) { await field.fill(""); await field.blur(); await expect(field).toHaveValue(""); }
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-16");
  await page.getByLabel("ETD JST", { exact: true }).fill("12:00");
  const panel = page.locator(".wx-profile");
  await expect.poll(() => requests).toBeGreaterThan(0);
  await expect(panel).toBeVisible();
  const chart = panel.locator("figure");
  await expect(chart).toHaveAttribute("data-profile-kind", "preview");
  await expect(page.locator(".nav-log-table")).toHaveCount(0);
  await expect.poll(async () => chart.locator(".wx-profile-forecast-wind").count())
    .toBeGreaterThan(0);
  expect(payloads).toBeGreaterThan(0);
  expect(await chart.locator(".wx-profile-waypoint").count()).toBeGreaterThan(3);
  await chart.locator(".wx-profile-legend summary").click();
  await expect(chart.getByText("地形（地理院）", { exact: true })).toBeVisible();
  await expect(chart.locator(".wx-profile-terrain")).toHaveCount(2);
  await expect(chart.getByText("湿域データなし", { exact: true })).toBeVisible();
  const winds = chart.getByRole("table", { name: "予報風（kt）" });
  await expect(winds.getByRole("row").filter({ has: page.getByRole("cell", { name: "2000", exact: true }) }).first()).toContainText("2026/09/16 12:");
  await expect(winds.getByRole("row").filter({ has: page.getByRole("cell", { name: "11000", exact: true }) }).first()).toContainText("kt");
  await expect(winds.getByRole("row").filter({ has: page.getByRole("cell", { name: "1000", exact: true }) }).last()).toContainText("kt");
  const plotted = await chart.locator(".wx-profile-forecast-wind").allTextContents();
  const distances = await chart.locator(".wx-profile-forecast-wind").evaluateAll(winds =>
    [...new Set(winds.map(wind => Number(wind.getAttribute("data-distance-nm"))))]);
  expect(distances.length).toBeGreaterThan(1);
  expect(plotted).toHaveLength(distances.length * 11);
  expect(distances.every(distance => distance > 0)).toBe(true);
  expect(new Set(plotted).size).toBeGreaterThan(8);
  const total = requests;
  const axis = chart.locator("svg text[x='50']");
  await expect(axis.filter({ hasText: /^11,000$/ })).toHaveCount(1);
  await editable[1]!.fill("20000");
  await expect(axis.filter({ hasText: /^20,000$/ })).toHaveCount(1);
  await expect(axis.filter({ hasText: /^1[2-9],000$/ }).first()).toBeVisible();
  await editable[1]!.fill("7500");
  await expect(axis.filter({ hasText: /^20,000$/ })).toHaveCount(0);
  await expect(chart.locator("polyline title").filter({ hasText: "7,500 ft MSL" })).toHaveCount(1);
  expect(await chart.locator(".wx-profile-forecast-wind").allTextContents()).toEqual(plotted);
  expect(requests).toBe(total);
  await expect(chart.locator(".wx-profile-wind-key")).toHaveAttribute("title", /MSM · 20260915210000 UTC/);
  await page.getByLabel("ETD JST", { exact: true }).fill("12:30");
  await expect(chart.locator(".wx-profile-forecast-wind")).toHaveCount(0);
  await expect(winds.getByRole("row").filter({ has: page.getByRole("cell", { name: "2000", exact: true }) }).first()).toContainText("2026/09/16 12:");
  await editable[0]!.fill("6500");
  await editable[2]!.fill("6500");
  await editable[2]!.blur();
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
  await expect(chart.locator(".wx-profile-forecast-wind")).toHaveCount(plotted.length);
  await expect(chart.locator(".wx-profile-wind-key")).toHaveAttribute("title", /MSM · 20260915210000 UTC/);
  const values = chart.getByRole("table", { name: "断面図の距離・高度・通過時刻" });
  await expect(values.getByRole("columnheader", { name: "通過時刻（JST）" })).toHaveCount(1);
  await expect(values.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "出発", exact: true }) }))
    .toContainText("2026/09/16 12:30");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const bottomGap = await page.locator(".app-shell").evaluate(shell =>
      document.documentElement.scrollHeight - (shell.getBoundingClientRect().bottom + window.scrollY));
    expect(bottomGap, `blank space below NAV LOG at ${width}px`).toBeLessThanOrEqual(1);
  }
  const lastQuery = () => page.evaluate(() => (window as unknown as {
    wxQueries: { run: string | null; stations: { time: string }[] }[];
  }).wxQueries.at(-1));
  await expect.poll(async () => (await lastQuery())?.run).toBe("20260915210000");
  const output = page.locator(".wx-result");
  await expect(output.locator(".wx-profile-wind-key")).toHaveAttribute("title", /MSM · 20260915210000 UTC/);
  await expect(output.locator("svg")).toContainText("9,500");
  await expect(output.locator("svg")).not.toContainText("11,000");
  expect(await page.evaluate(() => (window as any).wxQueries.filter((q: any) => q.run === "20260915210000").length)).toBe(1);
  await page.getByLabel("ETD JST", { exact: true }).fill("12:45");
  await expect(output.locator(".wx-stale")).toBeVisible();
  await expect(output.locator("svg")).toContainText("12:30");
  await expect(chart).toHaveAttribute("data-profile-kind", "preview");
  await expect.poll(async () => (await lastQuery())?.run).toBeNull();
  await expect(winds.getByRole("row").filter({ has: page.getByRole("cell", { name: "2000", exact: true }) }).first()).toContainText("2026/09/16 12:");
});

test("#55 fillMissing updates direct ground after a failed first sample", { tag: "@local-main" }, async ({ page }) => {
  let attempts = 0;
  await page.route("**/xyz/dem_png/**", route => {
    if (!route.request().url().endsWith("/14174/6660.png")) return route.fulfill({ status: 404 });
    return ++attempts === 1 ? route.fulfill({ status: 503 }) : route.fulfill({
      contentType: "image/png", path: resolve("e2e/fixtures/terrain/dem-signed.png"),
    });
  });
  await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
  await expect.poll(() => attempts).toBe(2);
  await expect(page.locator(".wx-result .wx-profile-terrain-point")).toHaveCount(1, { timeout: 5000 });
});

test("#55 restoring a changed route does not fetch the previous route's DEM", { tag: "@local-main" }, async ({ page }) => {
  const tiles = new Set<string>();
  await page.route("**/xyz/dem_png/**", route => {
    tiles.add(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404 });
  });
  await openCalculatedProject(page, calculatedRecord("ftd-with-terrain"));
  await page.getByRole("button", { name: "経路を編集", exact: true }).click();
  const list = page.getByRole("list", { name: "経路リスト" });
  await list.getByRole("button", { name: "米ノ津を削除" }).click();
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.locator(".wx-result .wx-stale")).toBeVisible();
  await page.reload();
  tiles.clear();
  await enterImportWorkflow(page);
  await expect(page.locator(".wx-result .wx-stale")).toBeVisible();
  await expect(page.locator(".wx-profile .wx-profile-terrain-key")).toHaveText("地形データなし");
  expect(tiles.has("/xyz/dem_png/14/14123/6647.png")).toBe(false);
});

test("#376 WX cancels obsolete fetches and does not block FORECAST NAV LOG", { tag: "@local-main" }, async ({ page }) => {
  const fixture = resolve("../tests/fixtures/msm-portable");
  const catalog = JSON.parse(readFileSync(resolve(fixture, "catalog.json"), "utf8"));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let hold = false;
  let held = 0;
  await page.context().route("**/weather/msm/catalog.json", async route => {
    // Hold two chart fetches as ETD changes, then allow the independent
    // calculation's catalogue request through.
    const shouldWait = hold && held < 2;
    if (shouldWait) { held++; await pending; }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({
      ...catalog, generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    }) }).catch(error => { if (!shouldWait) throw error; });
  });
  await page.context().route("**/weather/msm/*.npz", route => route.fulfill({
    contentType: "application/octet-stream",
    body: readFileSync(resolve(fixture, new URL(route.request().url()).pathname.split("/").at(-1)!)),
  }));
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  const date = page.getByLabel("DATE", { exact: true });
  const etd = page.getByLabel("ETD JST", { exact: true });
  hold = true;
  await date.fill("2026-09-16");
  await etd.fill("12:00");
  const panel = page.locator(".wx-profile");
  try {
    await expect.poll(() => held).toBeGreaterThan(0);
    await expect(panel.locator("[aria-live=polite]").filter({ hasText: "WX を取得しています" })).toBeVisible();
    await etd.fill("12:15");
    // Reaches the next catalog before either held route is released.
    await expect.poll(() => held).toBe(2);
    for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
      const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
      await input.fill(altitude!);
      await input.blur();
    }
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toBeVisible();
    await expect(panel.locator("figure")).toHaveAttribute("data-profile-kind", "calculated");
    await expect(panel.locator(".wx-profile-forecast-wind").first()).toBeVisible();
  } finally {
    finish();
  }
});

for (const vorEnabled of [true, false]) {
  const mode = vorEnabled ? "ON" : "OFF";
  test(`#376 WX cross-section handles partial regional moisture failure, refetch, and FTD (VOR Tracking Mode ${mode})`,
    { tag: "@local-main" }, async ({ page }) => checkRegionalMoisture(page, vorEnabled));
}

async function routeHokkaidoWeather(page: Page, failRegion40: () => boolean) {
  const fixture = resolve("../tests/fixtures/wx-hokkaido");
  const catalog = JSON.parse(readFileSync(resolve(fixture, "catalog.json"), "utf8"));
  const wx = "wx/20261226090000/0/";
  const requests: string[] = [];
  await page.context().route("**/xyz/dem_png/**", route => route.fulfill({
    contentType: "image/png", path: resolve("e2e/fixtures/terrain/dem-signed.png"),
  }));
  await page.context().route("**/weather/msm/**", route => {
    const path = new URL(route.request().url()).pathname.split("/weather/msm/")[1]!;
    if (path === "catalog.json") return route.fulfill({ json: {
      ...catalog, generated_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    } });
    if (path.startsWith("wx/")) requests.push(path);
    if (!/^(?:wx\/20261226090000\/0\/(?:39|40)\/)?(?:catalog\.json|[a-f0-9]{64}\.npz)$/.test(path)) {
      return route.fulfill({ status: 404 });
    }
    if (failRegion40() && path.startsWith(wx + "40/") && path.endsWith(".npz")) {
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ path: resolve(fixture, path) });
  });

  return { fixture, wx, requests };
}

async function checkRegionalMoisture(page: Page, vorEnabled: boolean) {
  let recover = false;
  const { fixture, wx, requests } = await routeHokkaidoWeather(page, () => !recover);
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve(fixture, "RJCC-RJCM.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-12-26");
  await page.getByLabel("ETD JST", { exact: true }).fill("21:30");
  const vor = page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true });
  await vor.setChecked(vorEnabled);
  await expect(vor).toBeChecked({ checked: vorEnabled });
  const departure = vorEnabled ? "CHE" : "RJCC";
  const altitude = page.getByLabel(`${departure}出発Legの計画高度`, { exact: true });
  await altitude.fill("7500");
  await altitude.blur();
  const chart = page.locator(".wx-profile figure");
  const bands = chart.locator(".wx-profile-dew-band");
  const retry = chart.getByRole("button", { name: "湿域を再取得" });
  await expect(retry).toBeVisible();
  await expect(chart.locator(".wx-profile-forecast-wind").first()).toBeVisible();
  await expect(chart.locator("polyline title").filter({ hasText: "7,500 ft MSL" })).toHaveCount(1);
  await expect(bands.first()).toBeAttached();
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
  await expect(retry).toBeVisible();
  const easternCoverage = () => chart.evaluate(figure => {
    const plot = figure.querySelector(".wx-profile-dew-missing")!.getBoundingClientRect();
    return Array.from(figure.querySelectorAll(".wx-profile-dew-band")).some(band =>
      band.getBoundingClientRect().right > plot.left + plot.width * 0.9);
  });
  await expect(bands.first()).toBeAttached();
  expect(await easternCoverage()).toBe(false);
  recover = true;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(bands.first()).toBeAttached();
  expect(await easternCoverage()).toBe(true);
  await expect(chart.locator(".wx-profile-wind-key")).toHaveAttribute("title", /MSM · 20261226090000 UTC/);
  await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
  expect(new Set(requests.filter(path => path.endsWith("catalog.json")))).toEqual(
    new Set([wx + "39/catalog.json", wx + "40/catalog.json"]));

  const before = requests.length;
  await page.getByLabel("気象モード").selectOption("FTD");
  await expect(bands).toHaveCount(0);
  await page.getByLabel("ETD JST", { exact: true }).fill("21:45");
  await expect(chart.locator("svg")).toContainText("21:45");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
  await expect(chart.locator("svg")).toContainText("270° / 30 kt");
  await expect(bands).toHaveCount(0);
  expect(requests).toHaveLength(before);
}

async function calculateHokkaido(page: Page) {
  const { fixture } = await routeHokkaidoWeather(page, () => false);
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve(fixture, "RJCC-RJCM.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-12-26");
  const etd = page.getByLabel("ETD JST", { exact: true });
  await etd.fill("21:30");
  const altitude = page.getByLabel(/出発Legの計画高度$/);
  await altitude.fill("7500");
  await altitude.blur();
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  return etd;
}

test("#375 shows Planning ground during SEA evaluation", { tag: "@local-main" }, async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  await page.route("**/xyz/dem_png/14/14654/6028.png", async route => {
    held = true;
    await pending;
    await route.fallback();
  });
  try {
    await calculateHokkaido(page);
    await expect.poll(() => held).toBe(true);
    const planning = page.locator(".wx-profile");
    await expect(planning.locator("figure")).toHaveAttribute("data-profile-kind", "calculated");
    await expect(page.locator(".wx-result .wx-profile-terrain").first()).toBeVisible();
    await expect(page.locator(".wx-result .wx-ridge").first()).toBeAttached();
    await expect(planning.locator(".wx-profile-terrain").first()).toBeVisible({ timeout: 5000 });
    await expect(planning.locator(".wx-ridge")).toHaveCount(0);
  } finally {
    release();
  }
});

test("#375 restores Planning and NAV LOG WX independently after ETD edit and reload", { tag: "@local-main" }, async ({ page }) => {
  const etd = await calculateHokkaido(page);
  const saved = page.locator(".wx-result");
  const planning = page.locator(".wx-profile");
  const lastCalculation = () => page.evaluate(key =>
    JSON.parse(sessionStorage.getItem(key)!).working.last_calculation, artifactSessionKey);
  await expect(saved.locator(".wx-profile-dew-band").first()).toBeAttached();
  const original = await lastCalculation();
  expect(original.project.selected_forecast_run_id).toBe("20261226090000");
  const navLog = await readNavLogWithoutSea(page);

  await etd.fill("21:45");
  await etd.blur();
  await expect(saved.locator(".wx-stale")).toBeVisible();
  await expect(planning.locator(".wx-profile-dew-band").first()).toBeAttached();
  await page.reload();
  await expect(etd).toHaveValue("21:45");
  for (const [chart, time] of [[planning, "21:45"], [saved, "21:30"]] as const) {
    await expect(chart.locator("svg")).toContainText(time);
    await expect(chart.locator(".wx-profile-wind-key")).toHaveAttribute("title", /MSM · 20261226090000 UTC/);
    await expect(chart.locator(".wx-profile-forecast-wind").first()).toBeVisible();
    await expect(chart.locator(".wx-profile-dew-band").first()).toBeAttached();
    await expect(chart.locator(".wx-profile-retry")).toHaveCount(0);
  }
  expect(await lastCalculation()).toEqual(original);
  expect(await readNavLogWithoutSea(page)).toEqual(navLog);
});
