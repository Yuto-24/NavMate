import { expectMobileMapBeforePane } from "./helpers/planningLayout";
import { expect, test, type Page } from "@playwright/test";
import { aipCategories, aipPreferenceKey } from "../src/aipAirspace";
import { openProjectMenu } from "./helpers/header";
import { selectAirport, zoomMapTo } from "./helpers/mapCandidates";

const preference = "autonavlog.map-background.v1";
const viewport = "autonavlog.map-viewport.v1.anonymous.last";
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const tiles = (page: Page, source: string) => page.locator(`.leaflet-tile[src*="/${source}/"]`);
const aipRequests = (urls: string[]) => urls.flatMap(url => {
  const id = new URL(url).pathname.match(/^\/reference\/aip\/(.+)-[a-f0-9]{64}\.geojson$/)?.[1];
  return id ? [id] : [];
});
async function start(page: Page) {
  await page.goto("/");
  await expect(page.getByLabel("背景地図")).toBeVisible({ timeout: 90_000 });
}
async function mockTiles(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", route => route.fulfill({ contentType: "image/png", body: image }));
  await page.route("https://cyberjapandata.gsi.go.jp/**", route => route.fulfill({ contentType: "image/png", body: image }));
}

for (const width of [1100, 1440]) {
  test(`#243 imagery preserves route, viewport, airspace and workflow at ${width}px`, { tag: "@local-main" }, async ({ page }) => {
    await mockTiles(page);
    await page.setViewportSize({ width, height: 1100 });
    await start(page);
    await selectAirport(page, "RJFM");
    await selectAirport(page, "RJFK");
    const strip = page.getByRole("list", { name: "経路リスト" });
    const routeBefore = await strip.innerText();
    const viewBefore = await page.evaluate(key => localStorage.getItem(key), viewport);
    const map = await page.locator(".route-map").elementHandle();
    await page.getByLabel("背景地図").selectOption("imagery");
    await expect(tiles(page, "lndst").first()).toBeVisible();
    expect(await page.evaluate(key => localStorage.getItem(key), viewport)).toBe(viewBefore);
    expect(await strip.innerText()).toBe(routeBefore);
    expect(await map!.evaluate(el => el === document.querySelector(".route-map"))).toBe(true);
    const attribution = page.locator(".leaflet-control-attribution");
    await expect(attribution).not.toContainText(/GEBCO|Leaflet|特別管制区/);
    const gsi = attribution.getByRole("link", { name: "地理院タイル" });
    await expect(gsi).toHaveAttribute("href", "https://maps.gsi.go.jp/development/ichiran.html");
    await attribution.getByRole("link", { name: "OpenStreetMap" }).focus();
    await page.keyboard.press("Tab");
    await expect(gsi).toBeFocused();
    await expect(gsi).toHaveCSS("outline", "rgb(24, 79, 145) solid 2px");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(gsi).toHaveCSS("outline", "rgb(115, 208, 255) solid 2px");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(gsi).toHaveCSS("outline-color", "rgb(24, 79, 145)");
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    await expect(page.locator(".rjfm-pca-boundary")).toBeAttached();
    const paths = await page.locator(".leaflet-overlay-pane path").elementHandles();
    await page.getByLabel("背景地図").selectOption("map");
    await expect(tiles(page, "lndst")).toHaveCount(0);
    await expect(page.locator(".leaflet-control-attribution")).not.toContainText("地理院タイル");
    await page.getByLabel("背景地図").selectOption("imagery");
    // Airspace may finish loading during the switch; existing overlays must survive.
    for (const path of paths) expect(await path.evaluate(element => element.isConnected)).toBe(true);
    const mapBox = (await page.locator(".map-frame").boundingBox())!;
    const pane = (await page.locator(".planning-pane").boundingBox())!;
    expect(mapBox.x + mapBox.width).toBeLessThanOrEqual(pane.x + 2);
    expect(Math.abs(mapBox.y - pane.y)).toBeLessThanOrEqual(2);
    await page.reload();
    await expect(page.getByLabel("背景地図")).toHaveValue("imagery", { timeout: 90_000 });
    await expect(page.locator(".rjfm-pca-boundary")).toBeAttached();
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expect(page.getByLabel("背景地図")).toHaveValue("imagery");
  });
}

test("#243 missing photos reveal satellite, provider failure reveals map, zoom boundaries remain operable", { tag: "@map-detail" }, async ({ page }) => {
  await mockTiles(page);
  await page.addInitScript(({ preference, viewport }) => {
    localStorage.setItem(preference, "imagery");
    localStorage.setItem(viewport, JSON.stringify({ latitude: 31.8772, longitude: 131.4486, zoom: 13 }));
  }, { preference, viewport });
  await start(page);
  await expect(tiles(page, "lndst").first()).toBeVisible();
  await expect(tiles(page, "seamlessphoto")).toHaveCount(0);
  await page.route("**/seamlessphoto/**", route => route.fulfill({ status: 404, body: "missing" }));
  await zoomMapTo(page, 14);
  const photoLayer = page.locator('.leaflet-tile-pane > .leaflet-layer[style*="z-index: 3"]');
  await expect(photoLayer.locator('img[src^="data:image"]')).not.toHaveCount(0);
  await expect(tiles(page, "lndst").first()).toBeVisible();
  await expect(page.locator(".leaflet-control-attribution")).not.toContainText("© Axelspace");
  await zoomMapTo(page, 19);
  await expect(tiles(page, "lndst").first()).toHaveAttribute("src", /\/lndst\/13\//);
  await page.unroute("**/seamlessphoto/**");
  await zoomMapTo(page, 17);
  await zoomMapTo(page, 19);
  await expect(tiles(page, "seamlessphoto").first()).toHaveAttribute("src", /\/seamlessphoto\/18\//);
  await page.route("https://cyberjapandata.gsi.go.jp/**", route => route.abort());
  // Request a fresh native zoom; decoded images may survive layer remounts.
  await zoomMapTo(page, 12);
  await expect(page.locator('.leaflet-layer[style*="z-index: 2"] img[src^="data:image"]')).not.toHaveCount(0);
  await expect(page.locator('.leaflet-tile[src*="tile.openstreetmap.org"]').first()).toBeVisible();
  await zoomMapTo(page, 2);
  await zoomMapTo(page, 1);
  await expect(tiles(page, "lndst")).toHaveCount(0);
  await expect(page.locator(".leaflet-control-attribution")).not.toContainText("地理院タイル");
  await zoomMapTo(page, 0);
  await expect(page.locator('.leaflet-tile[src*="tile.openstreetmap.org"]').first()).toBeVisible();
});

test("#243 invalid or blocked device preferences do not prevent switching; outside Japan uses map", { tag: "@local-main" }, async ({ page }) => {
  await mockTiles(page);
  const gsiRequests: string[] = [];
  page.on("request", request => { if (request.url().includes("cyberjapandata.gsi.go.jp")) gsiRequests.push(request.url()); });
  await page.addInitScript(({ preference, viewport }) => {
    localStorage.setItem(preference, "invalid");
    localStorage.setItem(viewport, JSON.stringify({ latitude: 51.5, longitude: -0.12, zoom: 14 }));
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === preference) throw new DOMException("blocked", "SecurityError");
      return original.call(this, key, value);
    };
  }, { preference, viewport });
  await start(page);
  await expect(page.getByLabel("背景地図")).toHaveValue("map");
  await page.getByLabel("背景地図").selectOption("imagery");
  await expect(page.getByLabel("背景地図")).toHaveValue("imagery");
  await expect(page.locator('.leaflet-tile[src*="tile.openstreetmap.org"]').first()).toBeVisible();
  expect(gsiRequests).toEqual([]);
  await zoomMapTo(page, 15);
});

async function expectAirspacePane(page: Page, width: number) {
  const control = page.locator(".planning-pane-scroll > .aip-layer-control");
  await expect(control).toHaveCount(1);
  await expect(page.locator(".map-frame .aip-layer-control")).toHaveCount(0);
  const boxes = await page.evaluate(() => {
    const map = document.querySelector(".map-frame")!.getBoundingClientRect();
    const pane = document.querySelector(".planning-pane")!.getBoundingClientRect();
    const control = document.querySelector(".aip-layer-control")!;
    const route = document.querySelector(".map-route-controls, .route-timeline")!;
    return { map: { top: map.top, right: map.right, bottom: map.bottom },
      pane: { top: pane.top, left: pane.left },
      followsRoute: Boolean(route.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING),
      overflow: document.documentElement.scrollWidth - innerWidth };
  });
  expect(boxes.followsRoute).toBe(true);
  expect(boxes.overflow).toBeLessThanOrEqual(1);
  if (width > 700) {
    expect(boxes.map.right).toBeLessThanOrEqual(boxes.pane.left + 2);
    expect(Math.abs(boxes.map.top - boxes.pane.top)).toBeLessThanOrEqual(2);
  } else await expectMobileMapBeforePane(page);
}

for (const width of [1100, 1440]) {
  test(`#312 restricted airspace hover preserves raw limits and map editing at ${width}px`, { tag: "@local-main" }, async ({ page }, info) => {
    await mockTiles(page);
    await page.setViewportSize({ width, height: 1000 });
    const reference = page.waitForResponse(response => /Restricted_area_Airspace_restrictions-.*\.geojson$/.test(response.url()));
    await start(page);
    const source = await (await reference).json();
    await selectAirport(page, "RJFM");
    await selectAirport(page, "RJFK");
    await zoomMapTo(page, 7);
    const paths = page.locator(".aip-Restricted_area_Airspace_restrictions");
    await expect(paths).toHaveCount(89);
    const map = page.locator(".route-map");
    await map.scrollIntoViewIfNeeded();
    // A real hit inside the published geometry proves the pane passes pointer events correctly.
    const point = await map.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const paths = [...element.querySelectorAll(".aip-Restricted_area_Airspace_restrictions")];
      for (let x = bounds.left + 60; x < bounds.right - 60; x += 4) {
        for (let y = bounds.top + 70; y < bounds.bottom - 60; y += 4) {
          const hit = document.elementFromPoint(x, y);
          const index = paths.indexOf(hit!);
          if (index >= 0) return { x, y, index };
        }
      }
      return null;
    });
    expect(point).not.toBeNull();
    const attributes = source.features[point!.index].properties.source_attributes;
    await page.mouse.move(point!.x, point!.y);
    const tooltip = page.getByRole("tooltip").filter({ hasText: attributes.ID_NAME });
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText(`区分: ${attributes.AREA}`);
    await expect(tooltip).toContainText(`下限: ${attributes.ALT_LOWER}`);
    await expect(tooltip).toContainText(`上限: ${attributes.ALT_UPPER}`);
    await expect(tooltip).toContainText("使用状況・NOTAMは別途確認");
    const box = (await tooltip.boundingBox())!;
    expect(box.width).toBeGreaterThan(150);
    expect(box.width).toBeLessThanOrEqual(280);
    expect(box.height).toBeLessThan(180);
    await page.screenshot({ path: info.outputPath(`restricted-hover-${width}.png`) });
    const strip = page.getByRole("list", { name: "経路リスト" });
    const count = await strip.getByRole("listitem").count();
    await page.mouse.click(point!.x, point!.y);
    await expect(strip.getByRole("listitem")).toHaveCount(count + 1);
    // Drag beginning on the airspace still pans and must not add another waypoint.
    const before = await page.evaluate(key => localStorage.getItem(key), viewport);
    await page.mouse.move(point!.x, point!.y);
    await page.mouse.down();
    await page.mouse.move(point!.x + 35, point!.y + 25, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), viewport)).not.toBe(before);
    await expect(strip.getByRole("listitem")).toHaveCount(count + 1);
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
    await page.getByText("空域表示", { exact: true }).click();
    await page.getByLabel("飛行制限空域", { exact: true }).uncheck();
    await expect(paths).toHaveCount(0);
    await page.getByLabel("飛行制限空域", { exact: true }).check();
    // The same details remain bound after toggling and background changes.
    await page.getByLabel("背景地図").selectOption("imagery");
    await paths.nth(point!.index).dispatchEvent("mouseover");
    await expect(tooltip).toContainText(`上限: ${attributes.ALT_UPPER}`);
    await page.getByLabel("飛行制限空域", { exact: true }).uncheck();
    await expect(tooltip).toHaveCount(0);
  });
}

for (const width of [390, 1100, 1440]) {
  test(`#312 #502 airspace pane preserves creation, Planning, re-edit and reload at ${width}px`, { tag: "@local-main" }, async ({ page }, info) => {
    await mockTiles(page);
    await page.setViewportSize({ width, height: 1100 });
    const requests: string[] = [];
    page.on("request", request => requests.push(request.url()));
    await start(page);
    const civil = page.locator(".aip-Civil_training_and_testing_areas");
    const pca = page.getByLabel("特別管制区（PCA）", { exact: true });
    const tca = page.getByLabel("TCA（一部収録・図上近似）", { exact: true });
    const sectors = page.locator(".tca-airspace");
    const summary = page.getByText("空域表示", { exact: true });
    const control = page.locator(".aip-layer-control");
    await expect(control).not.toHaveAttribute("open");
    await expect(civil).toHaveCount(132);
    await expect(page.locator(".aip-airspace.leaflet-interactive:not(.aip-Restricted_area_Airspace_restrictions)")).toHaveCount(0);
    await expect(page.locator(".rjfm-training-airspace")).toHaveCount(0);
    await expectAirspacePane(page, width);
    await summary.click();
    await expectAirspacePane(page, width);
    await expect(control).not.toContainText("AIRAC");
    await expect(control).not.toContainText("Shapefile");
    const styles = await control.locator("label").evaluateAll(labels => labels.map(label => {
      const style = getComputedStyle(label);
      const input = label.querySelector("input")!;
      return { height: label.getBoundingClientRect().height, font: style.fontFamily,
        weight: style.fontWeight, select: style.getPropertyValue("user-select") || style.getPropertyValue("-webkit-user-select"), checkbox: input.getBoundingClientRect().height };
    }));
    for (const style of styles) {
      expect(style.height).toBeLessThanOrEqual(36);
      expect(style.font).toContain("Noto Sans JP");
      expect(style.weight).toBe("500");
      expect(style.select).toBe("none");
      expect(style.checkbox).toBe(17);
    }
    await expect(tca).toBeChecked();
    await expect(sectors).toHaveCount(2);
    await expect(page.locator(".tca-airspace.leaflet-interactive")).toHaveCount(0);
    await tca.uncheck();
    await expect(sectors).toHaveCount(0);
    await expect(civil).toHaveCount(132);
    const defaults = ["Civil_training_and_testing_areas", "Approach_control_area_CIVIL", "Approach_control_area_MIL", "Restricted_area_Airspace_restrictions", "Take_off_flight_path_area"];
    for (const [id, label] of aipCategories) {
      await expect(page.getByLabel(label, { exact: true })).toBeChecked({ checked: defaults.includes(id) });
      if (defaults.includes(id)) await expect(page.locator(`.aip-${id}`).first()).toBeAttached();
      else await expect(page.locator(`.aip-${id}`)).toHaveCount(0);
    }
    expect(aipRequests(requests).sort()).toEqual(defaults.sort());
    await expect(pca).toBeChecked();
    await expect(page.locator(".pca-airspace").first()).toBeAttached();
    await page.emulateMedia({ colorScheme: "dark" });
    await pca.focus();
    await page.keyboard.press("Space");
    await expect(pca).not.toBeChecked();
    await expect(pca).toHaveCSS("background-color", "rgb(36, 41, 54)");
    await expect(page.locator(".pca-airspace")).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(pca).toBeChecked();
    await summary.click();
    await selectAirport(page, "RJFM");
    await selectAirport(page, "RJFK");
    await summary.click();
    await expect(control).toHaveAttribute("open");
    const confirmRoute = page.getByRole("button", { name: "経路を確定", exact: true });
    await expect(confirmRoute).toHaveCSS("background-color", "rgb(194, 65, 12)");
    await confirmRoute.click();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    await expect(control).not.toHaveAttribute("open");
    await expectAirspacePane(page, width);
    await summary.click();
    await expectAirspacePane(page, width);
    await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
    await expect(page.locator(".rjfm-pca-exclusion")).toHaveCount(0);
    await expect(tca).not.toBeChecked();
    await tca.check();
    await pca.uncheck();
    await expect(sectors).toHaveCount(2);
    await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(0);
    await pca.check();
    await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
    for (const background of ["map", "imagery"]) {
      await page.getByLabel("背景地図").selectOption(background);
      for (const [id, label] of aipCategories) {
        await test.step(`${background}: ${label}`, async () => {
          const checkbox = page.getByLabel(label, { exact: true });
          await checkbox.check();
          const shape = page.locator(`.aip-${id}`).first();
          await expect(shape).toBeAttached();
          const stroke = await shape.evaluate(el => getComputedStyle(el).stroke);
          await expect(checkbox).toHaveCSS("border-top-color", stroke);
          await expect(checkbox).toHaveCSS("background-color", stroke);
          await expect(shape).not.toHaveAttribute("stroke", "#315caa");
          await expect(shape).toHaveAttribute("stroke-width", background === "imagery" ? "2.5" : "1.5");
          await checkbox.uncheck();
          await expect(page.locator(`.aip-${id}`)).toHaveCount(0);
        });
      }
      await expect(page.locator(".tca-edge")).toHaveAttribute("stroke-width", background === "imagery" ? "1.5" : "1.15");
      await expect(page.locator(".tca-sector")).toHaveAttribute("stroke-width", background === "imagery" ? "3.25" : "2.8");
      await expect(sectors.first()).not.toHaveAttribute("stroke-dasharray", "6 4");
      await expect(tca).toHaveCSS("border-top-color", await sectors.first().evaluate(el => getComputedStyle(el).stroke));
      const boundary = page.locator(".rjfm-pca-boundary");
      await expect(boundary).toHaveAttribute("stroke-width", "1.5");
      await expect(boundary).toHaveCSS("filter", "none");
      const pcaStroke = await boundary.evaluate(el => getComputedStyle(el).stroke);
      await expect(pca).toHaveCSS("border-top-color", pcaStroke);
      await expect(pca).toHaveCSS("background-color", pcaStroke);
    }
    await page.getByLabel("背景地図").selectOption("map");
    await pca.uncheck();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(pca).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await page.getByLabel("回廊", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`airspace-planning-${width}.png`), fullPage: true });
    await summary.click();
    await page.getByRole("button", { name: "経路を編集", exact: true }).click();
    await expect(page.locator(".route-workspace.is-route-building")).toBeVisible();
    await summary.click();
    await expectAirspacePane(page, width);
    await expect(pca).not.toBeChecked();
    await expect(page.locator(".aip-airspace, .pca-airspace")).toHaveCount(0);
    await expect(tca).toBeChecked();
    await tca.uncheck();
    await expect(sectors).toHaveCount(0);
    await pca.check();
    await expect(page.locator(".rjfm-pca-boundary")).toHaveCount(1);
    await pca.uncheck();
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    await expect(control).not.toHaveAttribute("open");
    await page.getByRole("button", { name: "経路を編集", exact: true }).click();
    await page.getByRole("button", { name: "地図を全画面表示", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "全画面の経路地図" })).toBeVisible();
    await expect(page.locator(".map-frame .aip-layer-control")).toHaveCount(0);
    await page.getByRole("button", { name: "地図の全画面表示を終了", exact: true }).click();
    await start(page);
    await summary.click();
    await expect(pca).not.toBeChecked();
    await expect(page.locator(".aip-airspace, .pca-airspace")).toHaveCount(0);
    await expect(sectors).toHaveCount(0);
    await expect(control.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await expectAirspacePane(page, width);
    expect(aipRequests(requests).sort()).toEqual(aipCategories.map(([id]) => id).sort());
    expect(requests.some(url => url.includes('kokuarea_minkankunren'))).toBe(false);
  });
}

for (const hidden of [[], ["Civil_training_and_testing_areas", "Approach_control_area_MIL", "Take_off_flight_path_area", "FIR"]]) {
  test(`#312 #502 existing AIP preference ${JSON.stringify(hidden)} survives reload and Project switches`, { tag: "@local-main" }, async ({ page }) => {
    await mockTiles(page);
    await start(page);
    await page.evaluate(hidden => localStorage.setItem("autonavlog.aip-layers.v1", JSON.stringify(hidden)), hidden);
    await start(page);
    const assertSavedPreference = async () => {
      await page.getByText("空域表示", { exact: true }).click();
      for (const [id, label] of aipCategories) {
        await expect(page.getByLabel(label, { exact: true })).toBeChecked({ checked: !hidden.includes(id) });
      }
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.aip-layers.v1")!))).toEqual(hidden);
      await page.getByText("空域表示", { exact: true }).click();
    };
    await assertSavedPreference();
    await selectAirport(page, "RJFM");
    await selectAirport(page, "RJFK");
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    await openProjectMenu(page);
    await page.getByLabel("プロジェクト", { exact: true }).fill("Airspace preference");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await assertSavedPreference();
    await openProjectMenu(page);
    await page.getByLabel("保存済み", { exact: true }).selectOption({ label: "Airspace preference" });
    await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
    await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
    await assertSavedPreference();
    await start(page);
    await assertSavedPreference();
  });
}

test("#312 #542 AIP requests follow saved visibility and isolate a failed layer", { tag: "@local-main" }, async ({ page }) => {
  await mockTiles(page);
  const civil = "Civil_training_and_testing_areas";
  const restricted = "Restricted_area_Airspace_restrictions";
  const approach = "Approach_control_area_CIVIL";
  const corridor = "Corridors";
  const hidden = aipCategories.map(([id]) => id).filter(id => id !== civil && id !== restricted);
  await page.addInitScript(({ key, hidden }) => {
    localStorage.setItem(key, JSON.stringify(hidden));
  }, { key: aipPreferenceKey, hidden });
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await page.route(`**/reference/aip/${restricted}-*.geojson`, route => route.abort());
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/reference/aip/${approach}-*.geojson`, async route => {
    await pending;
    await route.fallback();
  });
  await page.route(`**/reference/aip/${corridor}-*.geojson`, route =>
    route.fulfill({ json: { type: "FeatureCollection", features: [] } }));

  await start(page);
  await page.getByText("空域表示", { exact: true }).click();
  const status = page.locator(".aip-layer-options [role=status]");
  const civilPaths = page.locator(`.aip-${civil}`);
  await expect(status).toContainText("AIP空域を読み込めませんでした。");
  await expect(civilPaths).toHaveCount(132);
  await expect(page.locator(`.aip-${restricted}`)).toHaveCount(0);
  expect(aipRequests(requests).sort()).toEqual([civil, restricted].sort());

  await page.getByLabel("飛行制限空域", { exact: true }).uncheck();
  const approachToggle = page.getByLabel("進入管制空域（民間）", { exact: true });
  const approachPaths = page.locator(`.aip-${approach}`);
  try {
    await approachToggle.check();
    await expect(status).toHaveText("AIP空域を読み込み中…");
    await expect(approachPaths).toHaveCount(0);
    await expect(civilPaths).toHaveCount(132);
  } finally {
    release();
  }
  await expect(approachPaths.first()).toBeAttached();
  await approachToggle.uncheck();
  await expect(approachPaths).toHaveCount(0);
  await approachToggle.check();
  await expect(approachPaths.first()).toBeAttached();

  await page.getByLabel("回廊", { exact: true }).check();
  await expect(status).toContainText("AIP空域を読み込めませんでした。");
  await expect(page.locator(`.aip-${corridor}`)).toHaveCount(0);
  await expect(approachPaths.first()).toBeAttached();
  await expect(civilPaths).toHaveCount(132);
  expect(aipRequests(requests).sort()).toEqual([civil, restricted, approach, corridor].sort());

  const corridorToggle = page.getByLabel("回廊", { exact: true });
  await corridorToggle.uncheck();
  let releaseRetry!: () => void;
  const retryPending = new Promise<void>(resolve => { releaseRetry = resolve; });
  await page.route(`**/reference/aip/${corridor}-*.geojson`, async route => {
    await retryPending;
    await route.abort();
  });
  try {
    await corridorToggle.check();
    await expect(status).toHaveText("AIP空域を読み込み中…");
    await expect(civilPaths).toHaveCount(132);
  } finally {
    releaseRetry();
  }
  await expect(status).toContainText("AIP空域を読み込めませんでした。");
  await selectAirport(page, "RJFM");
  await selectAirport(page, "RJFK");
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.locator(".route-workspace.is-route-building")).toHaveCount(0);
});
