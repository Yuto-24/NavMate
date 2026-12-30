import { routeEndpoint } from "./helpers/routeEndpoint";
import { clickMapCoordinate } from "./helpers/mapCoordinate";
import { expectPlanningLayout } from "./helpers/planningLayout";
import { openProjectMenu } from "./helpers/header";
import { confirmImportedDraft } from "./helpers/importWorkflow";
import { mapZoom, revealAirport, selectAirport, zoomMapTo } from "./helpers/mapCandidates";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deferPlanningRender, installPlanningRenderDelay } from "./helpers/planningRender";
import { artifactSessionKey } from "./helpers/localArtifact";
import type { SeaTerrain } from "../src/sea";
import { expectConfirmation } from "./helpers/confirmations";

test.beforeEach(async ({ page }) => {
  page.on("console", message => { if (message.type() === "error") console.log(message.text()); });
  await page.addInitScript(() => {
    const Original = Worker;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", event => {
          if (event.data?.name === "throw") console.error("Local worker failure", String(event.data.value?.value?.message ?? event.data.value));
        });
      }
    };
  });
});

async function expectReadyDraft(page: Page) {
  // The startup map also shows the draft heading and is replaced after bootstrap.
  const workspace = page.locator(".route-workspace").filter({ has: page.locator("#route-map-frame") });
  await expect(workspace.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible({ timeout: 120_000 });
}
async function start(page: Page) {
  await page.goto("/");
  await expectReadyDraft(page);
}
const strip = (page: Page) => page.getByRole("list", { name: "経路リスト" });
async function pick(page: Page, latitude: number, longitude: number) {
  const view = await page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!));
  const frame = (await page.locator(".route-map").boundingBox())!;
  const project = (lat: number, lon: number) => {
    const scale = 256 * 2 ** view.zoom;
    const sine = Math.sin(lat * Math.PI / 180);
    return [scale * (lon + 180) / 360, scale * (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI))];
  };
  const target = project(latitude, longitude), center = project(view.latitude, view.longitude);
  await page.mouse.click(frame.x + frame.width / 2 + target[0]! - center[0]!, frame.y + frame.height / 2 + target[1]! - center[1]!);
}

for (const width of [390, 1100, 1440]) {
  test(`#545 fit the displayed route after navigating the map at ${width}px`, { tag: "@map-detail" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await start(page);
    const fit = page.getByRole("button", { name: "経路全体を表示", exact: true });
    const map = page.locator(".route-map");
    await selectAirport(page, "RJFM");
    await selectAirport(page, "RJFK");
    await expect(fit).toHaveCount(0);
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    const edit = page.getByRole("button", { name: "経路を編集", exact: true });
    const background = page.getByRole("combobox", { name: "背景地図" });
    await expect(fit).toBeVisible();
    await expect(fit).toHaveText("");
    await expect(page.locator(".map-route-edit")).toHaveText("経路を編集");
    const button = (await fit.boundingBox())!;
    const picker = (await background.boundingBox())!;
    const editBox = (await edit.boundingBox())!;
    expect([picker.y, editBox.y]).toEqual([button.y, button.y]);
    expect([button.height, picker.height, editBox.height]).toEqual([44, 44, 44]);
    expect(editBox.x + editBox.width).toBeLessThan(picker.x);
    expect(picker.x + picker.width).toBeLessThan(button.x);

    const legend = page.getByRole("group", { name: "RJFMガイダンス凡例" });
    await expect(legend).toHaveCount(0);
    await zoomMapTo(page, 6);
    const frame = (await map.boundingBox())!;
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width / 4, frame.y + frame.height / 4, { steps: 5 });
    await page.mouse.up();
    const activate = width === 390 ? () => fit.click() : () => fit.press("Enter");
    await activate();
    const line = (await page.locator(".planning-route-line").first().boundingBox())!;
    const zoom = (await map.locator(".leaflet-control-zoom").boundingBox())!;
    const credit = (await map.locator(".leaflet-control-attribution").boundingBox())!;
    const availableLeft = zoom.x + zoom.width + 8;
    const availableTop = button.y + button.height + 12;
    const availableRight = frame.x + frame.width - 28;
    const availableBottom = credit.y - 12;
    // Leaflet rounds projected coordinates to the nearest pixel.
    expect(line.x).toBeGreaterThanOrEqual(availableLeft - 1);
    expect(line.y).toBeGreaterThanOrEqual(availableTop - 1);
    expect(line.x + line.width).toBeLessThanOrEqual(availableRight + 1);
    expect(line.y + line.height).toBeLessThanOrEqual(availableBottom + 1);
    expect(2 * line.width > availableRight - availableLeft ||
      2 * line.height > availableBottom - availableTop).toBe(true);

    await edit.click();
    await expect(strip(page).locator("li")).toHaveCount(2);
    await expect(fit).toHaveCount(0);
  });
}

test("Leaflet zoom controls contain long-press styling without blocking map interaction", { tag: "@map-detail" }, async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await start(page);
  const zoomButtons = page.locator("#route-map-frame .leaflet-control-zoom a");
  await expect(zoomButtons).toHaveCount(2);
  const attribution = page.locator("#route-map-frame .leaflet-control-attribution");
  const leaflet = attribution.getByRole("link", { name: "Leaflet", exact: true });
  const osm = attribution.getByRole("link", { name: "OpenStreetMap", exact: true });
  await expect(leaflet).toHaveCount(0);
  await expect(osm).toBeVisible();
  await expect(osm).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
  const frame = page.locator("#route-map-frame");
  expect(await frame.evaluate(root => [root, ...root.querySelectorAll("*")].every(element => {
    const style = getComputedStyle(element);
    return (style.userSelect || style.getPropertyValue("-webkit-user-select")) === "none"
      && (!CSS.supports("-webkit-touch-callout", "none") || style.getPropertyValue("-webkit-touch-callout") === "none");
  }))).toBe(true);
  const stylesheetHref = await page.locator('link[rel="stylesheet"]').getAttribute("href");
  expect(stylesheetHref).not.toBeNull();
  const stylesheet = await page.request.get(new URL(stylesheetHref!, page.url()).href);
  expect(stylesheet.ok()).toBe(true);
  expect(await stylesheet.text()).toMatch(
    /\.map-frame\s+\*\s*\{[^}]*-webkit-touch-callout:\s*none/s,
  );
  await expect(page.locator("body")).not.toHaveCSS("user-select", "none");
  await expect(page.locator(".map-route-controls h2")).not.toHaveCSS("user-select", "none");

  // Prepare the route before panning, while its airport markers are in view.
  await page.getByRole("button", { name: "Zoom out" }).click();
  await selectAirport(page, "RJFM");
  await selectAirport(page, "RJFK");
  const map = page.locator(".route-map");
  await map.scrollIntoViewIfNeeded();
  const mapBounds = (await map.boundingBox())!;
  await expect(map).toHaveCSS("touch-action", "none");
  const getMapViewport = () => page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"));
  await expect.poll(getMapViewport).not.toBeNull();
  const centerBeforePan = await getMapViewport();
  await page.mouse.move(mapBounds.x + mapBounds.width / 2, mapBounds.y + mapBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(mapBounds.x + mapBounds.width / 2 + 28, mapBounds.y + mapBounds.height / 2 + 16, { steps: 3 });
  await page.mouse.up();
  await expect.poll(getMapViewport).not.toBe(centerBeforePan);

  const initialZoom = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).zoom as number,
  );
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(async () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).zoom as number,
  )).toBe(initialZoom - 1);

  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.locator(".flight-plan-section")).toBeVisible();
  await expect(frame.getByRole("group", { name: "RJFMガイダンス凡例" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "RJFM空域データ注記" })).toHaveCount(0);
  await expect(attribution).toBeVisible();
  await expect(osm).toBeVisible();
  await expect(attribution).toHaveCSS("user-select", "none");
});

for (const width of [1100, 1440]) {
  test(`MAP to Planning and NAV LOG, reload, save and reopen at ${width}px`, { tag: "@local-main" }, async ({ page }, info) => {
    test.setTimeout(360_000);
    const local = info.config.metadata.applicationMode === "local";
    if (local) await installPlanningRenderDelay(page);
    const api: string[] = [];
    if (local) await page.context().route("**/api/**", route => { api.push(route.request().url()); return route.abort(); });
    await page.setViewportSize({ width, height: 1100 });
    await start(page);
    await expect(page.getByLabel("DATE", { exact: true })).toHaveCount(0);
    const draftInput = (await page.locator(".input-rail").boundingBox())!;
    const draftRoute = (await page.locator(".route-workspace").boundingBox())!;
    await expectPlanningLayout(page, width);
    const before = await page.locator(".route-map").boundingBox();
    expect(before!.height).toBeGreaterThanOrEqual(300);
    await revealAirport(page, "RJFM");
    const viewport = await page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"));
    await selectAirport(page, "RJFM");
    await expect(strip(page).locator("li")).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"))).toBe(viewport);
    await zoomMapTo(page, 8);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).zoom)).toBe(7);
    await pick(page, 32.115635, 130.337678);
    await expect(strip(page)).toContainText("WP1");
    await pick(page, 32.893463, 130.536873);
    await expect(strip(page)).toContainText("WP2");
    // At zoom 7, use map background east of the airport/VREP clusters.
    await pick(page, 33.05, 131.1);
    await expect(strip(page)).toContainText("WP3");
    await expect(strip(page).locator("li")).toHaveCount(4);
    await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeDisabled();
    await page.locator(".route-workspace").screenshot({ path: info.outputPath("map-draft.png") });
    await page.reload();
    await expect(page.getByText("NavMateを起動しています", { exact: true })).toHaveCount(0, { timeout: 120_000 });
    await expect(strip(page).locator("li")).toHaveCount(4, { timeout: 90_000 });
    await selectAirport(page, "RJFS");
    await expect(strip(page).locator("li")).toHaveCount(5);
    if (local) await deferPlanningRender(page);
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(page.getByLabel("DATE", { exact: true })).toBeInViewport();
    await expect(page.getByLabel("DATE", { exact: true })).toBeFocused();
    if (local) {
      expect(await page.evaluate(() => (window as any).planningRenderDelay.delayed)).toBeGreaterThan(0);
      expect(await page.evaluate(() => (window as any).planningRenderDelay.focusFrameBeforeCommit)).toBe(true);
    }
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    const input = (await page.locator(".input-rail").boundingBox())!;
    const route = (await page.locator(".route-workspace").boundingBox())!;
    const readiness = (await page.locator(".status-rail").boundingBox())!;
    await expectPlanningLayout(page, width);
    await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
    await expect(page.getByLabel("気象モード")).toHaveValue("FORECAST");
    await page.getByLabel("気象モード").selectOption("FTD");
    for (const [name, altitude] of [["RJFM", "7500"], ["WP1", "7500"], ["WP2", "6500"]]) {
      await page.getByLabel(`${name}出発Legの計画高度`, { exact: true }).fill(altitude!);
    }
    await page.getByLabel("WP3のVREP通過高度", { exact: true }).fill("6500");
    await page.getByRole("button", { name: "チェックポイントを追加", exact: true }).click();
    await clickMapCoordinate(page, 32.0, 130.9);
    const cp = page.locator(".checkpoint-form");
    await cp.getByLabel("名称", { exact: true }).fill("MAP CP");
    await cp.getByRole("button", { name: "追加", exact: true }).click();
    await expect(page.getByRole("button", { name: "MAP CPを編集", exact: true })).toBeVisible();
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toBeVisible();
    await expect(page.locator("#readiness-details .issue-blocker")).toHaveCount(0);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("NavMateを起動しています", { exact: true })).toHaveCount(0, { timeout: 120_000 });
    await expect(page.locator(".nav-log-table")).toBeVisible();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    const projectId = await page.locator("[data-project-open][aria-current]").getAttribute("data-project-open");
    const savedView = await page.evaluate(id => localStorage.getItem(`autonavlog.map-viewport.v1.anonymous.project.${id}`), projectId);
    const newWork = page.getByRole("button", { name: "新規", exact: true });
    const load = page.locator(`[data-project-open="${projectId}"]`);
    const discard = "作成中の変更を破棄しますか？";
    await expectConfirmation(page, null, async () => {
      await newWork.click();
      await expectReadyDraft(page);
    });
    expect(await page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"))).toBe(savedView);
    await selectAirport(page, "RJFM");
    await zoomMapTo(page, (await mapZoom(page)) + 1);
    await openProjectMenu(page);
    await expectConfirmation(page, discard, async () => {
      await load.click();
      await expect(strip(page).locator("li")).toHaveText([/RJFM/]);
      await expect(page.locator(".nav-log-table")).toHaveCount(0);
    }, "dismiss");
    await openProjectMenu(page);
    await expect(load).toBeEnabled();
    await expectConfirmation(page, discard, async () => {
      await load.click();
      await expect(page.locator(".nav-log-table")).toBeVisible();
      await expect(page.getByRole("button", { name: "MAP CPを編集", exact: true })).toBeVisible();
    });
    await expect.poll(() => page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"))).toBe(savedView);
    // A synced/older Project without a device preference must not open at another route.
    await page.evaluate(id => {
      localStorage.removeItem(`autonavlog.map-viewport.v1.anonymous.project.${id}`);
      localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last", JSON.stringify({ latitude: 35.68, longitude: 139.76, zoom: 12 }));
    }, projectId);
    await page.reload();
    await expect(page.locator(".nav-log-table")).toBeVisible({ timeout: 120_000 });
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).longitude)).toBeLessThan(132);
    const fitted = await page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"));
    await page.reload();
    await expect(page.locator(".nav-log-table")).toBeVisible({ timeout: 120_000 });
    expect(await page.evaluate(() => localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last"))).toBe(fitted);
    await expectConfirmation(page, null, async () => {
      await newWork.click();
      await expectReadyDraft(page);
    });
    await page.evaluate(id => {
      localStorage.removeItem(`autonavlog.map-viewport.v1.anonymous.project.${id}`);
      localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last", JSON.stringify({ latitude: 35.68, longitude: 139.76, zoom: 12 }));
    }, projectId);
    await page.reload();
    await expectReadyDraft(page);
    await openProjectMenu(page);
    await expectConfirmation(page, null, async () => {
      await load.click();
      await expect(page.locator(".nav-log-table")).toBeVisible();
    });
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!).longitude)).toBeLessThan(132);
    expect(api).toEqual([]);
    await page.screenshot({ path: info.outputPath("map-route.png"), fullPage: true });
  });
}

test("MAP to Planning and NAV LOG #523 two legs, CP, save/reload and Google Earth output", { tag: "@local-main" }, async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "" }));
  await start(page);
  await selectAirport(page, "RJFO");
  await clickMapCoordinate(page, 33.029605, 130.444088);
  await selectAirport(page, "RJFS");
  await expect(strip(page).locator("li")).toHaveCount(3);
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.locator('input[aria-label$="出発Legの計画高度"]').first().fill("6500");
  await page.getByRole("radio", { name: "1000 fpm", exact: true }).check();
  const table = page.locator(".nav-log-table");
  const savedState = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  await page.getByRole("button", { name: "チェックポイントを追加", exact: true }).click();
  await clickMapCoordinate(page, 33.28, 131.1);
  const cp = page.locator(".checkpoint-form");
  await cp.getByLabel("名称", { exact: true }).fill("TWO LEG CP");
  await cp.getByRole("button", { name: "追加", exact: true }).click();
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(table).toContainText("TWO LEG CP");
  const calculated = await savedState();
  expect(calculated.project.route_nodes).toHaveLength(3);
  expect(calculated.project.sections).toHaveLength(2);
  expect(calculated.outcome.check_point_projections).toHaveLength(1);
  await expect(page.getByRole("button", { name: "飛行段階を編集" })).toHaveCount(0);
  await expect(page.locator(".timeline-leg").first().locator(".timeline-leg-metrics")).toContainText("Dist");
  await expect(table).toContainText("RCA");
  await expect(table).toContainText("EOC");
  expect(calculated.outcome.check_point_projections[0].section_id).toBe(calculated.project.sections[0].id);
  // The CP pick can leave the MAP zoomed in on a single Leg. Zoom out so
  // the path is not clipped at the edge while checking both phase markers.
  await zoomMapTo(page, (await mapZoom(page)) - 2);
  const routeLine = page.locator(".planning-route-line");
  await expect(routeLine).toBeVisible();
  const markerAlignment = await routeLine.evaluate((line: SVGPathElement) => {
    const positions = Array.from(line.parentElement!.querySelectorAll<SVGPathElement>(
      'path[stroke="#9b5b13"][fill="#9b5b13"], path[stroke="#0c7c78"][fill="#ffffff"], path[stroke="#b42318"][fill="#ffffff"]',
    ));
    return positions.map(marker => {
      const box = marker.getBBox();
      return { stroke: marker.getAttribute("stroke"), d: marker.getAttribute("d"),
        onRoute: line.isPointInStroke(new DOMPoint(box.x + box.width / 2, box.y + box.height / 2)) };
    });
  });
  expect(markerAlignment).toHaveLength(3);
  expect(markerAlignment).toEqual(expect.arrayContaining(
    ["#0c7c78", "#b42318", "#9b5b13"].map(stroke => expect.objectContaining({ stroke, onRoute: true })),
  ));
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("NavMateを起動しています", { exact: true })).toHaveCount(0, { timeout: 120_000 });
  await expect(table).toBeVisible();
  const restored = await savedState();
  expect(restored.outcome).toEqual(calculated.outcome);
  expect(restored.project.sections).toEqual(calculated.project.sections);
  expect(restored.project.visual_references).toEqual(calculated.project.visual_references);

  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const download = await pending;
  const text = readFileSync((await download.path())!, "utf8");
  const kml = await page.evaluate(text => {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    return {
      errors: doc.querySelectorAll("parsererror").length,
      paths: Array.from(doc.querySelectorAll('Folder[id="flightPath"] > Placemark'))
        .map(p => ({ phase: p.querySelector('Data[name="phase"] value')?.textContent ?? null,
          points: p.querySelector("LineString > coordinates")!.textContent!.trim().split(/\s+/).map(p => p.split(",").map(Number)) })),
      markers: Array.from(doc.querySelectorAll('Data[name="kind"] value')).map(p => p.textContent),
    };
  }, text);
  expect(kml.errors).toBe(0);
  expect([...new Set(kml.paths.map(path => path.phase))]).toEqual(["CLIMB", "CRUISE", "DESCENT", "VISUAL_ARRIVAL"]);
  expect(kml.markers).toEqual(expect.arrayContaining(["RCA", "EOC", "CHECK_POINT"]));
  for (let index = 1; index < kml.paths.length; index++) {
    expect(kml.paths[index]!.points[0]).toEqual(kml.paths[index - 1]!.points.at(-1));
  }
  const descent = kml.paths.find(path => path.phase === "DESCENT")!;
  expect(descent.points[0]![2]).toBeCloseTo(6500 * 0.3048, 6);
  const arrival = restored.last_calculation.outcome.sections.find((zone: any) => zone.phase === "DESCENT")
    .performance_metadata.target_altitude_ft_msl;
  expect(descent.points.at(-1)![2]).toBeCloseTo(arrival * 0.3048, 6);
});

for (const width of [390, 1440]) {
  test(`#172 reorders intermediate waypoints up and down by occurrence while keeping FROM and TO fixed at ${width}px`,
    { tag: "@map-detail" }, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await start(page);
      await selectAirport(page, "RJFM");
      await clickMapCoordinate(page, 31.98, 131.3);
      const swap = strip(page).getByRole("button", { name: /を入れ替え$/ });
      await clickMapCoordinate(page, 31.74, 131.54);
      await expect(strip(page).locator("li")).toHaveCount(3);
      await expect(swap).toHaveCount(0);
      await selectAirport(page, "RJFM");
      const rows = strip(page).locator("li");
      const confirm = page.getByRole("button", { name: "経路を確定", exact: true });
      const edit = page.getByRole("button", { name: "経路を編集", exact: true });
      const line = page.locator(".planning-route-line").first();
      await expect(rows).toHaveCount(4);
      await expect(swap).toHaveCount(1);
      await expect(swap).toHaveAccessibleName("2番目のWP1と3番目のWP2を入れ替え");
      await expect(line).toHaveAttribute("d", /L/);
      const before = await line.getAttribute("d");
      const pencils = strip(page).getByRole("button", { name: /の名前を変更$/ });
      await expect(pencils).toHaveCount(2);
      const draft = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).mapRouteDraft, artifactSessionKey);
      const original = await draft();
      await pencils.first().click();
      const dialog = page.getByRole("dialog", { name: "地点名を変更" });
      const input = dialog.getByLabel("地点名", { exact: true });
      const save = dialog.getByRole("button", { name: "保存" });
      await expect(input).toHaveValue("WP1");
      await input.fill("  ");
      await expect(save).toBeDisabled();
      await input.fill("点".repeat(101));
      await expect(save).toBeDisabled();
      await input.fill(" 北側 ");
      for (const key of ["Enter", "Escape"]) {
        await input.dispatchEvent("keydown", { key, isComposing: true });
        await expect(dialog).toBeVisible();
      }
      await save.click();
      await expect(pencils.first()).toBeFocused();
      await expect.poll(draft).toEqual([original[0], { ...original[1], user_name: "北側" }, ...original.slice(2)]);
      await expect(page.locator(".route-map-label").filter({ hasText: "北側" })).toBeVisible();
      await expect(line).toHaveAttribute("d", before!);
      await pencils.last().click();
      await input.fill("取消対象");
      await dialog.getByRole("button", { name: "取消" }).click();
      await expect(swap).toHaveAccessibleName("2番目の北側と3番目のWP2を入れ替え");
      await swap.click();
      await expect(rows).toContainText(["RJFM", "WP2", "北側", "RJFM"]);
      await expect(line).not.toHaveAttribute("d", before!);
      await confirm.click();
      await edit.click();
      await expect(rows).toContainText(["RJFM", "WP2", "北側", "RJFM"]);
      await expect(swap).toHaveAccessibleName("2番目のWP2と3番目の北側を入れ替え");
      await swap.press("Enter");
      await expect(rows).toContainText(["RJFM", "北側", "WP2", "RJFM"]);
      await confirm.click();
      await edit.click();
      await expect(rows).toContainText(["RJFM", "北側", "WP2", "RJFM"]);
    });
}

test("#172 resets the name when a renamed intermediate airport becomes the arrival", { tag: "@map-detail" }, async ({ page }) => {
  await start(page);
  await selectAirport(page, "RJFM");
  await selectAirport(page, "RJFK");
  await selectAirport(page, "RJFM");
  const rows = strip(page).locator("li");
  await rows.nth(1).getByRole("button", { name: /の名前を変更$/ }).click();
  const dialog = page.getByRole("dialog", { name: "地点名を変更" });
  await dialog.getByLabel("地点名", { exact: true }).fill("通過空港");
  await dialog.getByRole("button", { name: "保存" }).click();
  const confirm = page.getByRole("button", { name: "経路を確定", exact: true });
  const edit = page.getByRole("button", { name: "経路を編集", exact: true });
  await confirm.click();
  await edit.click();
  await expect(rows.nth(1)).toContainText("通過空港");
  await rows.last().getByRole("button", { name: /を削除$/ }).click();
  await expect(rows).toContainText(["RJFM", "RJFK"]);
  await expect(strip(page).getByRole("button", { name: /の名前を変更$/ })).toHaveCount(0);
  await confirm.click();
  await edit.click();
  await expect(rows).toContainText(["RJFM", "RJFK"]);
});

test("repeated airport occurrence removal, clear and new-work cancellation", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await selectAirport(page, "RJFM");
  await zoomMapTo(page, 9);
  await pick(page, 31.98, 131.3);
  await selectAirport(page, "RJFM");
  await pick(page, 32.01, 131.3);
  await selectAirport(page, "RJFM");
  await expect(strip(page).locator("li")).toHaveCount(5);
  await page.getByRole("button", { name: "3番目のRJFMを削除" }).click();
  await expect(strip(page).locator("li")).toHaveCount(4);
  await expect(strip(page).locator("li").last()).toContainText("RJFM");
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "経路をクリア" }).click();
  await expect(strip(page).locator("li")).toHaveCount(4);
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(strip(page).locator("li")).toHaveCount(4);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "経路をクリア" }).click();
  await expect(strip(page)).toHaveCount(0);
});


test("direct airport route survives failed local persistence and can be saved", { tag: "@local-main" }, async ({ page }, info) => {
  test.skip(info.config.metadata.applicationMode !== "local", "Local repository failure path");
  test.setTimeout(180_000);
  await start(page);
  const initialView = await page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!));
  expect(initialView.latitude).toBeCloseTo(31.8772, 2);
  expect(initialView.longitude).toBeCloseTo(131.4486, 2);
  await selectAirport(page, "RJFM");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await selectAirport(page, "RJFK");
  await expect(strip(page).locator("li")).toHaveCount(2);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      if (this.name === "projects") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("injected disk failure", "UnknownError");
      }
      return put.apply(this, args);
    };
  });
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toBeInViewport();
  await expect(page.locator(".timeline-stop")).toHaveCount(2);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("NavMateを起動しています", { exact: true })).toHaveCount(0, { timeout: 120_000 });
  await expect(page.locator(".timeline-stop")).toHaveCount(2);
});

for (const width of [1100, 1440]) {
  test(`Issue 235: click the OMARU marker and restore the draft at ${width}px`, { tag: "@local-manual" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 });
    await start(page);
    await expect(page.locator('.map-route-controls .field-hint')).toHaveCount(0);
    await selectAirport(page, "RJFM");
    await zoomMapTo(page, 9);
    const marker = page.locator('.vrep-draft-marker[title="小丸"]');
    for (let attempt = 0; attempt < 12 && !await marker.count(); attempt++) {
      const cluster = page.locator('.candidate-cluster').filter({ has: page.locator('[data-candidates~="RJFM:OMARU"]') });
      const zoom = await mapZoom(page);
      await cluster.click();
      await expect.poll(() => mapZoom(page)).not.toBe(zoom);
    }
    await marker.hover();
    await expect(page.getByRole('tooltip')).toHaveText('小丸');
    await marker.click();
    await expect(strip(page).locator('li')).toHaveCount(2);
    await expect(strip(page).locator('li').nth(1)).toContainText('小丸');
    await page.reload();
    await expect(strip(page).locator('li')).toHaveCount(2);
    await expect(strip(page).locator('li').nth(1)).toContainText('小丸');
    await expect(marker).toHaveCount(1);
    await marker.click();
    // Each explicit click is an occurrence, just like existing VREP markers.
    await expect(strip(page).locator('li')).toHaveCount(3);
    await selectAirport(page, 'RJFO');
    await page.getByRole('button', { name: '経路を確定', exact: true }).click();
    await expect(page.getByLabel('DATE', { exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/issue235-omaru-map-${width}.png` });
  });
}

for (const manualVor of [false, true]) {
  test(`MAP to Planning and NAV LOG: VOR defaults follow FROM but preserve explicit ${manualVor}`, { tag: "@local-main" }, async ({ page }) => {
    test.setTimeout(180_000);
    await start(page);
    const golden = readFileSync(resolve("../tests/fixtures/issue_43_golden.kml"), "utf8");
    const coordinates = golden.match(/<coordinates>([\s\S]*?)<\/coordinates>/)![1]!.trim().split(/\s+/);
    const points = manualVor ? coordinates : ["130.7194444444,31.8033333333,0", ...coordinates.slice(1)];
    const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><LineString><coordinates>${points.join(" ")}</coordinates></LineString></Placemark></Document></kml>`;
    await page.locator('#route-file').setInputFiles({ name: "departure.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml) });
    await confirmImportedDraft(page);
    const vor = page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true });
    await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", manualVor ? /^RJFM/ : /^RJFK/);
    await expect(vor).toBeChecked({ checked: !manualVor });
    await vor.setChecked(manualVor);
    // Main's unified KML/MAP flow changes FROM through the confirmed-route draft.
    for (const from of ["RJFM", "RJFK"]) {
      await page.getByRole("button", { name: "経路を編集", exact: true }).click();
      page.once("dialog", dialog => dialog.accept());
      await page.getByRole("button", { name: "経路をクリア", exact: true }).click();
      await revealAirport(page, from);
      await selectAirport(page, from);
      await selectAirport(page, "RJFS");
      await page.getByRole("button", { name: "経路を確定", exact: true }).click();
      await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", new RegExp(`^${from}`));
      await expect(vor).toBeChecked({ checked: manualVor });
    }
    await page.reload();
    await expect(vor).toBeChecked({ checked: manualVor, timeout: 120_000 });
    await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
    await page.getByLabel("気象モード").selectOption("FTD");
    // Confirmed KML routes require valid leg inputs before a named save.
    await expect(page.getByLabel(/出発Legの計画高度$/).first()).toBeVisible();
    for (const altitude of await page.getByLabel(/出発Legの計画高度$/).all()) {
      if (await altitude.isEditable() && !(await altitude.inputValue())) await altitude.fill("6500");
    }
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    const projectId = await page.locator("[data-project-open][aria-current]").getAttribute("data-project-open");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expectReadyDraft(page);
    await openProjectMenu(page);
    await page.locator(`[data-project-open="${projectId}"]`).click();
    await expect(vor).toBeChecked({ checked: manualVor });
    await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", /^RJFK/);
  });
}

test("MAP to Planning and NAV LOG: new map departures default to VOR except RJFM", { tag: "@local-main" }, async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  for (const from of ["RJFK", "RJFM"]) {
    await selectAirport(page, from);
    await selectAirport(page, "RJFS");
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(routeEndpoint(page, "FROM")).toHaveAttribute("title", new RegExp(`^${from}`));
    await expect(page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true }))
      .toBeChecked({ checked: from !== "RJFM" });
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expectReadyDraft(page);
  }
});

for (const width of [390, 1100, 1440]) {
  const details = { tag: width === 1100 ? "@local-main" : "@map-detail" };
  test(`MAP to Planning and NAV LOG: VOR Tracking Mode ${width === 1100 ? "survives reload" : "label and placement"} at ${width}px`, details, async ({ page }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 1100 });
    await start(page);
    await expect(page.getByRole("region", { name: "経路地図とLeg設定" })).toBeVisible();
    await revealAirport(page, "RJFM");
    await selectAirport(page, "RJFM");
    // The calculation case needs WP3 as its VREP. At zoom 7 it hits a candidate cluster.
    await zoomMapTo(page, width === 1100 ? 8 : 7);
    await pick(page, 32.115635, 130.337678);
    await pick(page, 32.893463, 130.536873);
    await pick(page, 33.029605, 130.444088);
    if (width === 1100) await expect(strip(page)).toContainText("WP3");
    await selectAirport(page, "RJFS");
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    const vor = page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true });
    await expect(vor).not.toBeChecked();
    await page.locator(".flight-plan-section").screenshot({ path: info.outputPath("vor-planning.png") });
    const layout = await vor.evaluate(checkbox => {
      const bounds = (element: Element) => element.getBoundingClientRect().toJSON();
      const label = checkbox.closest("label")!;
      return {
        checkbox: bounds(checkbox), label: bounds(label), text: bounds(label.querySelector("span")!),
        headings: [...document.querySelectorAll(".planning-pane .ui-section-heading")].map(bounds),
        date: bounds(document.querySelector(".flight-date-field input")!),
        form: bounds(document.querySelector(".flight-plan-section .form-grid")!),
      };
    });
    expect(layout.checkbox.width).toBeCloseTo(17, 0);
    expect(layout.checkbox.height).toBeCloseTo(17, 0);
    expect(layout.text.x).toBeGreaterThan(layout.checkbox.right);
    expect(Math.abs((layout.text.top + layout.text.bottom) / 2
      - (layout.checkbox.top + layout.checkbox.bottom) / 2)).toBeLessThanOrEqual(2);
    expect(layout.label.x).toBeCloseTo(layout.date.x, 0);
    expect(layout.label.bottom).toBeLessThanOrEqual(layout.date.top);
    expect(layout.headings.length).toBeGreaterThanOrEqual(2);
    for (const heading of layout.headings.slice(1)) {
      expect(heading.x).toBeCloseTo(layout.headings[0]!.x, 0);
      expect(heading.width).toBeCloseTo(layout.headings[0]!.width, 0);
    }
    expect(layout.headings[1]!.height).toBeCloseTo(layout.headings[0]!.height, 0);
    expect(layout.label.right).toBeLessThanOrEqual(layout.form.right + 1);
    // Clicking the visible text must activate the independent checkbox label.
    await page.getByText("VOR Tracking Mode", { exact: true }).click();
    await expect(vor).toBeChecked();
    await page.getByText("VOR Tracking Mode", { exact: true }).click();
    await expect(vor).not.toBeChecked();
    // The checkbox geometry changes with width. One viewport exercises the Worker handoff.
    if (width !== 1100) return;
    await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
    await page.getByLabel("気象モード").selectOption("FTD");
    for (const [name, altitude] of [["RJFM", "6500"], ["WP1", "7500"], ["WP2", "6500"]]) {
      await page.getByLabel(`${name}出発Legの計画高度`, { exact: true }).fill(altitude!);
    }
    await vor.check();
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toBeVisible();
    await expect(page.locator(".nav-log-table")).toContainText("MZE");
    await expect(routeEndpoint(page, "TO")).toHaveText(/^RJFS/);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    const projectId = await page.locator("[data-project-open][aria-current]").getAttribute("data-project-open");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expectReadyDraft(page);
    await openProjectMenu(page);
    await page.locator(`[data-project-open="${projectId}"]`).click();
    await expect(vor).toBeChecked();
    await expect(page.locator(".nav-log-table")).toContainText("MZE");
    await page.reload();
    await expect(vor).toBeChecked({ timeout: 120_000 });
    await expect(page.locator(".nav-log-table")).toContainText("MZE");
    await vor.uncheck();
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toContainText("RJFM");
  });
}

test("#658 nationwide airport icons support route creation and editing", { tag: "@local-manual" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last", JSON.stringify({
      latitude: 42.7, longitude: 142.15, zoom: 7,
    }));
  });
  await start(page);
  await expect(page.getByRole("region", { name: "経路地図とLeg設定" })).toBeVisible();
  await selectAirport(page, "RJCC");
  await selectAirport(page, "RJCB");
  await expect(strip(page).locator("li")).toHaveCount(2);
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByRole("button", { name: "経路を編集", exact: true })).toBeVisible();
  await expect(page.locator(".timeline-stop")).toHaveCount(2);
  const vor = page.getByRole("checkbox", { name: "VOR Tracking Mode" });
  await expect(vor).toBeChecked();
  await expect(routeEndpoint(page, "FROM")).toHaveText("CHE");
  await vor.uncheck();
  await expect(routeEndpoint(page, "FROM")).toHaveText("RJCC");
  await vor.check();
  await expect(routeEndpoint(page, "FROM")).toHaveText("CHE");
  await page.reload();
  await expect(vor).toBeChecked({ timeout: 120_000 });
  await expect(routeEndpoint(page, "FROM")).toHaveText("CHE");
  await page.getByRole("button", { name: "経路を編集", exact: true }).click();
  await expect(strip(page).locator("li")).toHaveCount(2);
  await strip(page).locator("li").last().getByRole("button").click();
  await selectAirport(page, "RJEC");
  await expect(strip(page)).toContainText("RJEC");
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByRole("button", { name: "経路を編集", exact: true })).toBeVisible();
  await expect(page.locator(".timeline-stop").last()).toContainText("RJEC");
});

test("MAP to Planning and NAV LOG: #658 KML restricts VOR and preserves an adopted pattern altitude", { tag: "@local-main" }, async ({ page }) => {
  // Keep the synthetic recovery edit separate from background terrain commits.
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await start(page);
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark>
    <LineString><coordinates>139.775333,35.552,0 143.05,42.72,0 143.22,42.733333,0</coordinates></LineString>
  </Placemark></Document></kml>`;
  await page.locator("#route-file").setInputFiles({
    name: "haneda-obihiro.kml",
    mimeType: "application/vnd.google-earth.kml+xml",
    buffer: Buffer.from(kml),
  });
  await confirmImportedDraft(page);
  await expect(routeEndpoint(page, "TO")).toHaveAttribute("title", "RJCB 帯広");
  await expect(page.getByRole("checkbox", { name: "VOR Tracking Mode" })).toBeDisabled();
  const pattern = page.getByLabel("今回採用する場周経路高度", { exact: true });
  await expect(pattern).toHaveValue("1500");
  const vrep = page.getByLabel(/のVREP通過高度$/);
  await expect(vrep).toHaveValue("2600");
  const fuel = page.getByLabel("FUEL gal", { exact: true });
  await expect(fuel).toHaveValue("90");
  // RJTT–WP1 exceeds the 250 NM SEA interval limit. WP1–RJCB is evaluated and saved last.
  await expect.poll(() => page.evaluate(key => {
    const project = JSON.parse(sessionStorage.getItem(key)!).working.project;
    const records = Object.values(project.metadata.sea?.records ?? {}) as { terrain: SeaTerrain }[];
    return records.length === project.sections.length && records.some(record => record.terrain.evaluated);
  }, artifactSessionKey)).toBe(true);
  await page.addInitScript(key => {
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    const project = saved.working.project;
    const plan = project.metadata.ui_state.arrival_plan;
    plan.selected_pattern_altitude_ft_msl = null;
    plan.selected_pattern_altitude_source = null;
    saved.form.destinationPatternAltitudeFtMsl = "";
    saved.form.totalUsableFuelGal = "";
    const last = project.sections.at(-1);
    last.planned_altitude_ft_msl = 3000;
    saved.projectDraft.sections.at(-1).planned_altitude_ft_msl = 3000;
    saved.altitudeInputs[last.id] = "3000";
    sessionStorage.setItem(key, JSON.stringify(saved));
  }, artifactSessionKey);
  await page.reload();
  await expect(pattern).toHaveValue("1500", { timeout: 60_000 });
  await expect(vrep).toHaveValue("2600");
  await expect(fuel).toHaveValue("");
  await page.getByLabel("気象モード").selectOption("FTD");
  const date = page.getByLabel("DATE", { exact: true });
  await date.fill("2030-01-01");
  await fuel.fill("1");
  const calculate = page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ });
  await calculate.click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const shortage = page.locator(".fuel-plan-heading .fuel-shortage");
  await expect(shortage).toHaveText(/^燃料不足 .+ gal$/);
  await expect(page.locator(".variation-notice")).toContainText("2029-12-31");
  await expect(page.locator(".nav-log-section")).not.toContainText("Caution");
  await expect(calculate).toBeEnabled();
  await openProjectMenu(page);
  const save = page.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(page.getByText("プロジェクトを保存しました。", { exact: true })).toBeVisible();
  await date.fill("2026-12-24");
  await fuel.fill("90");
  await calculate.click();
  await expect(shortage).toHaveCount(0);
  await expect(page.locator(".variation-notice")).toHaveCount(0);
  await pattern.fill("1700");
  await expect.poll(() => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!)
    .working.project.metadata.ui_state.arrival_plan?.selected_pattern_altitude_ft_msl, artifactSessionKey)).toBe(1700);
  await pattern.fill("");
  await openProjectMenu(page);
  await save.click();
  await expect(page.locator("#app-notification-region").getByText("場周経路高度は飛行場標高より高い100 ft単位で入力してください。", { exact: true })).toBeVisible();
});
