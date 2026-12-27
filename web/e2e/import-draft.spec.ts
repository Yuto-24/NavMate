import { readFileSync } from "node:fs";
import { confirmImportedDraft, expectImportedDraft } from "./helpers/importWorkflow";
import { expectPlanningLayout } from "./helpers/planningLayout";
import { selectAirport } from "./helpers/mapCandidates";
import { clickMapCoordinate } from "./helpers/mapCoordinate";
import { openProjectMenu } from "./helpers/header";
import { expect, test, type Page } from "@playwright/test";

const route = (name: string, coordinates = "131.4486,31.8772,0 131.2,32,0 130.7194,31.8034,0") =>
  `<Placemark><name>${name}</name><LineString><coordinates>${coordinates}</coordinates></LineString></Placemark>`;
const kml = (...routes: string[]) => `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${routes.join("")}</Document></kml>`;
const strip = (page: Page) => page.getByRole("list", { name: "経路リスト" });
const snapshot = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("autonavlog.working-session.v1")!));
async function upload(page: Page, text: string) {
  await page.locator('#route-file').setInputFiles({ name: "route.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(text) });
}
async function start(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible({ timeout: 90_000 });
}

test("#731 Fukuoka VOR departure survives Google Earth export and reimport", { tag: "@local-manual" }, async ({ page, browser }) => {
  await start(page);
  await upload(page, kml(route("RJFF-RJFO", "130.451667,33.584444,0 131.62,33.55,0 131.737222,33.479444,0")));
  await confirmImportedDraft(page);
  await page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true }).check();
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const file = await download;
  const exported = readFileSync(await file.path(), "utf8");
  expect(exported).toContain("<coordinates>130.38962777777778,33.67620833333333,");
  const fresh = await browser.newPage();
  try {
    await start(fresh);
    await upload(fresh, exported);
    await expectImportedDraft(fresh, "connected_lines:0");
    await expect(strip(fresh).locator("li").first()).toContainText("RJFF");
    await expect(strip(fresh).locator("li").last()).toContainText("RJFO");
    await expect(fresh.getByRole("button", { name: "経路を確定", exact: true })).toBeEnabled();
  } finally {
    await fresh.close();
  }
});

for (const width of [1100, 1440]) test(`#176 import Draft single route, reload and Planning order at ${width}`, { tag: "@local-main" }, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  const longLeg = width === 1100;
  const viewport = { latitude: 32.0707164417, longitude: 138.4486111111, zoom: 10 };
  await start(page);
  await upload(page, kml(route("one", longLeg
    ? "131.4486111111,31.8772222222,0 145.4486111111,31.8772222222,0 132.1,33.48,0 131.7372222222,33.4794444444,0"
    : undefined)));
  await expect(strip(page).locator("li")).toHaveCount(longLeg ? 4 : 3);
  await expect(page.getByRole("dialog", { name: "経路選択", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("地図とKML記載順を確認しました")).toHaveCount(0);
  expect((await snapshot(page)).working.project).toBeNull();
  const before = (await snapshot(page)).mapRouteDraft;
  if (longLeg) {
    // View the Python WGS84 midpoint after reopening the same Draft. The
    // chord between equal-latitude endpoints is over 150 px away at zoom 10.
    await page.evaluate(view => localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last", JSON.stringify(view)), viewport);
  }
  await page.reload();
  await expect(strip(page).locator("li")).toHaveCount(longLeg ? 4 : 3);
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  const planningMap = page.locator(".route-map");
  const routeLine = planningMap.locator(".planning-route-line");
  const crossesMidpoint = () => routeLine.evaluate((line: SVGPathElement) => {
    const box = line.closest(".route-map")!.getBoundingClientRect();
    const center = new DOMPoint(box.left + box.width / 2, box.top + box.height / 2);
    return line.isPointInStroke(center.matrixTransform(line.getScreenCTM()!.inverse()));
  });
  if (longLeg) await expect.poll(crossesMidpoint).toBe(true);
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Google Earth からペースト", exact: true })).toHaveCount(0);
  const input = (await page.getByRole("complementary", { name: "経路と飛行計画" }).boundingBox())!;
  const map = (await page.getByRole("region", { name: "経路地図とLeg設定" }).boundingBox())!;
  const readiness = (await page.locator(".status-rail").boundingBox())!;
  await expectPlanningLayout(page, width);
  if (!longLeg) return;
  const project = (await snapshot(page)).working.project;
  const namesAndCoordinates = (points: typeof before) =>
    points.map(({ name, latitude_deg, longitude_deg }: { name: string; latitude_deg: number; longitude_deg: number }) =>
      [name, latitude_deg, longitude_deg]);
  expect(namesAndCoordinates(project.route_nodes)).toEqual(namesAndCoordinates(before));

  const rulers = planningMap.locator(".checkpoint-distance-ruler");
  await expect(rulers).toHaveCount(0);
  await expect(routeLine).toBeVisible();
  await expect.poll(crossesMidpoint).toBe(true);
  await page.getByRole("button", { name: "経路を編集", exact: true }).click();
  await expect(strip(page)).toBeVisible();
  await expect.poll(crossesMidpoint).toBe(true);
  await strip(page).locator("li").nth(1).getByRole("button", { name: /を削除$/ }).click();
  await expect.poll(crossesMidpoint).toBe(false);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(crossesMidpoint).toBe(true);
  // The middle Leg crosses this longitude near 32.903°. Pick beside it,
  // inside the existing 10 NM checkpoint association limit.
  for (const [index, latitude] of [viewport.latitude + 0.025, 32.95].entries()) {
    await page.getByRole("button", { name: "チェックポイントを追加" }).click();
    await clickMapCoordinate(page, latitude, viewport.longitude);
    const editor = page.locator(".checkpoint-form");
    await editor.getByLabel("名称", { exact: true }).fill(`LONG LEG ${index + 1} CP`);
    const add = editor.getByRole("button", { name: "追加", exact: true });
    await expect(add).toBeEnabled();
    await add.click();
    await expect(planningMap.locator(".checkpoint-confirmed-marker")).toHaveCount(index + 1);
    const dash = planningMap.locator('path[stroke="#9b5b13"][stroke-dasharray="5 5"]').nth(index);
    await expect.poll(() => dash.evaluate((path: SVGPathElement) => path.getTotalLength())).toBeGreaterThan(4);
    const abeam = planningMap.locator('path[stroke="#9b5b13"][fill="#9b5b13"]').nth(index);
    await expect(abeam).toBeVisible();
    await expect(rulers).toHaveCount(index + 1);
    const ruler = rulers.nth(index);
    await expect(ruler).toHaveCSS("pointer-events", "none");
    const rulerGeometry = await ruler.evaluate((line: SVGPathElement, index) => {
      const marker = line.parentElement!.querySelectorAll<SVGPathElement>('path[stroke="#9b5b13"][fill="#9b5b13"]')[index]!;
      const point = marker.getBBox();
      return {
        containsAbeam: line.isPointInStroke(new DOMPoint(point.x + point.width / 2, point.y + point.height / 2)),
        strokes: line.getAttribute("d")!.match(/M/g)?.length,
      };
    }, index);
    expect(rulerGeometry).toEqual({ containsAbeam: true, strokes: 7 });
    expect(await routeLine.evaluate((line: SVGPathElement, index) => {
      const centerOnRoute = (selector: string) => {
        const point = line.parentElement!.querySelectorAll<SVGPathElement>(selector)[index]!.getBBox();
        return line.isPointInStroke(new DOMPoint(point.x + point.width / 2, point.y + point.height / 2));
      };
      return {
        abeam: centerOnRoute('path[stroke="#9b5b13"][fill="#9b5b13"]'),
        actual: centerOnRoute(".checkpoint-confirmed-marker"),
      };
    }, index)).toEqual({ abeam: true, actual: false });
    const cp = (await snapshot(page)).working.project.visual_references[index];
    expect(cp.linked_section_id).toBe(project.sections[index].id);
  }
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  await expect(page).toHaveTitle(/NavMate/);
  await planningMap.screenshot({ path: info.outputPath("wgs84-kml-planning-map.png") });
  const [firstRuler, middleRuler] = await rulers.evaluateAll(paths => paths.map(path => path.getAttribute("d")));
  const background = page.getByLabel("背景地図");
  const routeGeometry = await routeLine.getAttribute("d");
  await background.selectOption("imagery");
  await expect(routeLine).toHaveCSS("stroke", "rgb(233, 246, 255)");
  await expect(routeLine).toHaveCSS("filter", /rgb\(16, 28, 40\)/);
  await expect(rulers.first()).toHaveCSS("stroke", "rgb(255, 226, 149)");
  await expect(rulers.first()).toHaveCSS("stroke-width", "2.5px");
  await expect(rulers.first()).toHaveCSS("stroke-opacity", "1");
  await expect(rulers.first()).toHaveCSS("pointer-events", "none");
  await expect(routeLine).toHaveAttribute("d", routeGeometry!);
  await expect(rulers.first()).toHaveAttribute("d", firstRuler!);
  await background.selectOption("map");
  await expect(routeLine).toHaveCSS("stroke", "rgb(23, 59, 94)");
  await expect(rulers.first()).toHaveCSS("stroke", "rgb(65, 86, 102)");
  await expect(rulers.first()).toHaveCSS("stroke-width", "1.5px");
  await page.getByRole("button", { name: "LONG LEG 2 CPを編集", exact: true }).click();
  await clickMapCoordinate(page, 32.95, viewport.longitude + 0.08);
  await page.locator(".checkpoint-form").getByRole("button", { name: "保存", exact: true }).click();
  await expect(rulers.nth(1)).not.toHaveAttribute("d", middleRuler!);
  await expect(rulers.first()).toHaveAttribute("d", firstRuler!);
  page.once("dialog", async dialog => {
    expect(dialog.message()).toBe("チェックポイント「LONG LEG 1 CP」を削除しますか？");
    await dialog.accept();
  });
  await page.getByRole("button", { name: "LONG LEG 1 CPを削除", exact: true }).click();
  await expect(rulers).toHaveCount(1);
  await expect(planningMap.locator(".checkpoint-confirmed-marker")).toHaveCount(1);
  expect((await snapshot(page)).working.outcome).toBeNull();
});

test("#176 invalid, cancelled and repeated import preserve the old Draft until a valid choice", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await upload(page, kml(route("old")));
  await expect(strip(page).locator("li")).toHaveCount(3);
  const before = (await snapshot(page)).mapRouteDraft;
  page.on("dialog", dialog => {
    expect(dialog.message()).toBe("作成中の変更を破棄しますか？");
    void dialog.accept();
  });
  await upload(page, "invalid KML");
  await expect(page.getByRole("alert").first()).toBeVisible();
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  // The parser reduces a large collinear route to a small display preview. It
  // must not silently become the final MAP route or replace the existing Draft.
  const oversized = Array.from({ length: 2100 }, (_, i) =>
    `${131.4486 - i * 0.0001},${31.8772 + i * 0.00001},0`).join(" ");
  await upload(page, kml(route("oversized", oversized)));
  await expect(page.getByRole("alert").first()).toContainText("座標数の上限（500点）");
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  // A line and Polygon remain separate parser candidates.
  const multiple = kml(route("one"), `<Placemark><name>two</name><Polygon><outerBoundaryIs><LinearRing><coordinates>130.7194,31.8034,0 131.1,31.8,0 131.4486,31.8772,0 130.7194,31.8034,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`);
  await upload(page, multiple);
  const dialog = page.getByRole("dialog", { name: "経路選択", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("option", { name: "経路を選択してください", exact: true })).toBeAttached();
  await expect(page.getByText("経路候補を読み込みました。地図と記載順を確認してください。", { exact: true })).toHaveCount(0);
  await dialog.getByRole("combobox").selectOption("polygon:0");
  await page.reload();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox")).toHaveValue("polygon:0");
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  await upload(page, multiple);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox").selectOption("polygon:0");
  await dialog.getByRole("button", { name: "KMLを取り込む", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("経路候補を読み込みました。地図と記載順を確認してください。", { exact: true })).toBeVisible();
  await expect(strip(page).locator("li").first()).toContainText("RJFK");
  expect((await snapshot(page)).working.project).toBeNull();
});

test("#176 unmatched imported endpoints survive reload without enabling confirmation", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await upload(page, kml(route("unmatched", "140,40,0 131.2,32,0 130.7194,31.8034,0")));
  await expect(page.getByRole("alert")).toContainText("KML始点から5 NM以内");
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeDisabled();
  await page.reload();
  await expect(strip(page).locator("li")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeDisabled();
  expect((await snapshot(page)).working.project).toBeNull();
  expect((await snapshot(page)).mapRouteDraft).toEqual([]);
});

for (const restorePending of [false, true]) test(`#176 #170 unmatched TO becomes editable and confirms after airport selection (old pending: ${restorePending})`, { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await upload(page, kml(route("unmatched TO", "131.4486,31.8772,0 131.2,32,0 131.1,31.9,0")));
  await expect(strip(page).locator("li")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeDisabled();
  const before = (await snapshot(page)).mapRouteDraft;
  expect(before.map((point: { name: string }) => point.name)).toEqual(["RJFM", "WP1", "WP2"]);
  expect(before.slice(1).map((point: { latitude_deg: number; longitude_deg: number }) =>
    [point.latitude_deg, point.longitude_deg])).toEqual([[32, 131.2], [31.9, 131.1]]);
  if (restorePending) {
    // Reproduce the previous version's selected preview, with no adopted Draft.
    await page.evaluate(() => {
      const key = "autonavlog.working-session.v1";
      const session = JSON.parse(sessionStorage.getItem(key)!);
      session.pendingImportDraft = true;
      session.mapRouteDraft = [];
      sessionStorage.setItem(key, JSON.stringify(session));
    });
  }
  await page.reload();
  await expect(strip(page).locator("li")).toHaveCount(3);
  await expect.poll(async () => (await snapshot(page)).pendingImportDraft).toBe(false);
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  await selectAirport(page, "RJFM");
  await expect(strip(page).locator("li")).toHaveCount(4);
  expect((await snapshot(page)).mapRouteDraft.slice(0, 3)).toEqual(before);
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
  const project = (await snapshot(page)).working.project;
  expect(project.route_nodes.map((point: { name: string }) => point.name)).toEqual(["RJFM", "WP1", "WP2", "RJFM"]);
});

test("#176 denied Clipboard falls back to manual paste without losing the Draft", { tag: "@local-main" }, async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { readText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) } }));
  await start(page);
  await upload(page, kml(route("old")));
  await expect(strip(page).locator("li")).toHaveCount(3);
  const before = (await snapshot(page)).mapRouteDraft;
  page.on("dialog", dialog => {
    expect(dialog.message()).toBe("作成中の変更を破棄しますか？");
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Google Earth からペースト", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
  await page.getByRole("dialog").getByRole("button", { name: "閉じる", exact: true }).click();
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
});

test("#176 parser warnings remain visible on the Map and after reload", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await upload(page, kml(route("A", "131.4486,31.8772,0 131.1,31.9,0"),
    route("B", "131.1,31.90015,0 130.7194,31.8034,0")));
  await expect(page.locator(".map-input-rail .inline-warning")).toContainText("対応するPointがないまま");
  await expect(strip(page).locator("li")).toHaveCount(3);
  await page.reload();
  await expect(page.locator(".map-input-rail .inline-warning")).toContainText("対応するPointがないまま");
});

test("#176 distant import fits once and ordinary Draft editing retains the view", { tag: "@map-detail" }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last",
    JSON.stringify({ latitude: 35, longitude: 139, zoom: 12 })));
  await start(page);
  const viewport = () => page.evaluate(() => JSON.parse(localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")!));
  await upload(page, kml(route("one")));
  await expect(strip(page).locator("li")).toHaveCount(3);
  await expect.poll(async () => (await viewport()).longitude).toBeLessThan(133);
  const fitted = await viewport();
  await strip(page).getByRole("button", { name: "2番目のWP1を削除", exact: true }).click();
  await expect(strip(page).locator("li")).toHaveCount(2);
  expect(await viewport()).toEqual(fitted);
});

test("#176 empty Clipboard cannot offer a previously imported KML for replacement", { tag: "@local-main" }, async ({ page }) => {
  await page.addInitScript(text => {
    let reads = 0;
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { readText: () => Promise.resolve(reads++ === 0 ? text : "") } });
  }, kml(route("clipboard")));
  await start(page);
  await page.getByRole("button", { name: "Google Earth からペースト", exact: true }).click();
  await expect(strip(page).locator("li")).toHaveCount(3);
  const before = (await snapshot(page)).mapRouteDraft;
  page.on("dialog", dialog => {
    expect(dialog.message()).toBe("作成中の変更を破棄しますか？");
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Google Earth からペースト", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け", exact: true });
  await expect(dialog.getByRole("textbox", { name: "KML/XML", exact: true })).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "貼付KMLを読み込む", exact: true })).toBeDisabled();
  expect((await snapshot(page)).mapRouteDraft).toEqual(before);
});

test("#176 #361 #293 selected names survive Draft edits, reload, confirmation and saved Project reopening", { tag: "@local-main" }, async ({ page }) => {
  await start(page);
  await upload(page, kml(
    `<Folder><name>other</name>${route("START→OTHER→END")}</Folder>`,
    `<Folder><name>selected</name>${route("START→REMOVE→KEEP→END",
      "131.4486,31.8772,0 131.2,32,0 131,32.1,0 130.7194,31.8034,0")}</Folder>`,
  ));
  const choice = page.getByRole("dialog", { name: "経路選択", exact: true });
  await choice.getByRole("combobox").selectOption("line:1");
  await page.reload();
  await expect(choice.getByRole("combobox")).toHaveValue("line:1");
  await choice.getByRole("button", { name: "KMLを取り込む", exact: true }).click();
  await expect(strip(page)).toContainText("KEEP");
  await strip(page).getByRole("button", { name: "2番目のREMOVEを削除", exact: true }).click();
  await expect(strip(page).locator("li")).toHaveCount(3);
  const draft = (await snapshot(page)).mapRouteDraft;
  expect(draft.map((point: any) => point.name)).toEqual(["RJFM", "KEEP", "RJFK"]);
  await page.reload();
  await expect(strip(page)).toContainText("KEEP");
  expect((await snapshot(page)).mapRouteDraft).toEqual(draft);
  await page.getByRole("button", { name: "経路を確定", exact: true }).click();
  await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
  const names = async () => (await snapshot(page)).working.project.route_nodes.map((node: any) => node.name);
  expect(await names()).toEqual(["RJFM", "KEEP", "RJFK"]);
  const projectName = page.getByLabel("プロジェクト", { exact: true });
  await expect(projectName).toHaveValue(/_RJFM-RJFK_KEEP$/);
  const editor = page.locator(".route-name-edit").first();
  await editor.click();
  await page.locator(".route-name-editor input").fill("MY POINT");
  await page.locator(".route-name-save").click();
  await expect.poll(names).toEqual(["RJFM", "MY POINT", "RJFK"]);
  await expect(projectName).toHaveValue(/_RJFM-RJFK_MY POINT$/);
  // Saving the offered automatic name does not opt out of future updates.
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  expect((await snapshot(page)).working.project.metadata.project_name_auto).toBe(true);
  await openProjectMenu(page);
  await projectName.fill("Imported names");
  await editor.click();
  await page.locator(".route-name-editor input").fill("RENAMED");
  await page.locator(".route-name-save").click();
  await expect.poll(names).toEqual(["RJFM", "RENAMED", "RJFK"]);
  await expect(projectName).toHaveValue("Imported names");
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Imported names");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  const project = (await snapshot(page)).working.project;
  await page.reload();
  await openProjectMenu(page);
  await expect(page.getByLabel("保存済み", { exact: true })).toBeVisible();
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption(project.id);
  // Make restoration observable instead of matching the still-open Project.
  await projectName.fill("Unsaved rename");
  await Promise.all([
    page.waitForEvent("dialog").then(async dialog => {
      expect(dialog.message()).toBe("作成中の変更を破棄しますか？");
      await dialog.accept();
    }),
    page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "保存済みプロジェクトを開きました。" })).toBeVisible();
  await expect.poll(names).toEqual(["RJFM", "RENAMED", "RJFK"]);
  await expect(projectName).toHaveValue("Imported names");
  const reopened = (await snapshot(page)).working.project;
  expect(reopened.route_nodes).toEqual(project.route_nodes);
  expect(reopened.sections).toEqual(project.sections);
});
