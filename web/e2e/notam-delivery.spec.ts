import { expect, test, type Page, type Request } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { calculateForNotam } from "./helpers/notamCalculate";

async function goldenPlan(page: Page, beforeConfirm?: () => Promise<void>) {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('input[type=file][accept*=".kml"]').first()
    .setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await beforeConfirm?.();
  await confirmImportedDraft(page);
}

const panel = (page: Page) => page.getByRole("region", { name: "NOTAM", exact: true });

async function returnToNotamAfterCalculation(page: Page) {
  const result = page.getByLabel("計算済みNAV LOG");
  await expect(result).toBeFocused();
  await expect.poll(() => result.evaluate(el => el.getBoundingClientRect().top))
    .toBeLessThan(150);
  await panel(page).evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
}

test("route confirmation opens NOTAMs before calculation and acquisition switches to an hourly window", async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 950 });
  const requests = new Map<string, number>();
  page.on("request", request => {
    const url = new URL(request.url());
    const path = url.pathname + url.search;
    if (path.startsWith("/api/notam/")) requests.set(path, (requests.get(path) ?? 0) + 1);
  });
  await goldenPlan(page, async () => {
    await expect(panel(page)).toHaveCount(0);
    await expect(page.locator(".notam-map-point, .notam-map-area")).toHaveCount(0);
    expect(requests.size).toBe(0);
  });
  const preflight = page.getByRole("region", { name: "出発空港", exact: true });
  const preflightRow = preflight.getByRole("list", { name: "NOTAM", exact: true }).locator(".notam-row").filter({ hasText: /DEMO-RJFM-1/ });
  await expect(preflightRow.getByText("滑走路 09/27 は閉鎖", { exact: true })).toBeVisible();
  await expect(panel(page).getByRole("heading", { name: /有効期間要確認/ })).toHaveCount(0);
  await expect(preflightRow.locator(".notam-original")).toBeHidden();
  await preflightRow.locator("summary").click();
  await expect(preflightRow.getByText("E) RWY 09/27 CLSD", { exact: true })).toBeVisible();
  await preflightRow.locator("summary").click();
  await expect(preflightRow.locator(".notam-original")).toBeHidden();
  await preflightRow.locator("summary").click();
  await expect(preflight.getByText("該当なし", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("計算済みNAV LOG")).toHaveCount(0);
  await expect(page.locator(".notam-map-point:not(.is-selected)").first()).toBeVisible();
  await expect(page.locator(".notam-map-area:not(.is-selected)")).toHaveCount(1);
  await calculateForNotam(page, 1, true);
  await returnToNotamAfterCalculation(page);
  await expect(panel(page).getByText("適用条件は原文で要確認。", { exact: true })).toHaveCount(0);
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  const to = page.getByRole("region", { name: "目的地空港", exact: true });
  const fir = page.getByRole("region", { name: "経路沿い", exact: true });
  await expect(from.getByText("滑走路 09/27 は閉鎖", { exact: true })).toBeVisible();
  const fromAirport = from.locator("details.notam-disclosure");
  const toAirport = to.locator("details.notam-disclosure");
  await expect(fromAirport).toHaveJSProperty("open", true);
  await expect(toAirport).toHaveJSProperty("open", true);
  const routeGroup = fir.locator("details.notam-disclosure:not(.notam-broad)");
  const broad = fir.locator("details.notam-broad");
  await expect(routeGroup).toHaveJSProperty("open", true);
  await expect(broad).toHaveJSProperty("open", false);
  await expect(from.getByRole("heading", { name: "RJFM", exact: true })).toBeVisible();
  await expect(to.getByRole("heading", { name: "RJFS", exact: true })).toBeVisible();
  await expect(to.getByRole("list", { name: "NOTAM", exact: true }).getByRole("listitem")).toHaveCount(2);
  const firstNotice = from.locator(".notam-row").filter({ hasText: /DEMO-RJFM-1/ });
  await expect(firstNotice.locator(".notam-notice")).toHaveJSProperty("open", true);
  const source = firstNotice.getByRole("group", { name: "原文" });
  await expect(source.getByText("DEMO-RJFM-1 NOTAMR A1233/26", { exact: true })).toBeVisible();
  await expect(source.getByText(/^Q\) RJJJ\//)).toBeVisible();
  await expect(source.getByText("A) RJFM", { exact: true })).toBeVisible();
  await expect(source.getByText("E) RWY 09/27 CLSD", { exact: true })).toBeInViewport();
  expect(await firstNotice.locator(".notam-validity").textContent()).toMatch(
    /^FROM: [0-9]{4}\/[0-9]{2}\/[0-9]{2} [0-9]{2}:[0-9]{2} JST\nTO  : [0-9]{4}\/[0-9]{2}\/[0-9]{2} [0-9]{2}:[0-9]{2} JST$/);
  await expect(from.getByRole("list", { name: "NOTAM", exact: true }).getByText("DEMO-RJFM-1 NOTAMR A1233/26", { exact: true })).toBeVisible();
  await expect(firstNotice.getByRole("button")).toHaveCount(0);

  await expect(from.getByText("飛行時間外", { exact: false })).toHaveCount(0);
  await expect(from.getByText("TWY B CLSD NEAR 315300N1312600E", { exact: false })).toHaveCount(0);
  await expect.poll(() => requests.size).toBe(6);
  await expect(panel(page).locator(".notam-completion")).toHaveText("NOTAMを一部取得しました");
  const queried = [...requests.keys()].filter(path => path.includes("?"));
  expect(queried).toHaveLength(3);
  expect(new Set(queried.map(path => path.split("?")[1])).size).toBe(1);
  expect([...requests.values()]).toEqual([1, 1, 1, 1, 1, 1]);
  await expect(panel(page).locator(".ui-section-heading .notam-coverage")).toContainText("(I)");

  expect(await panel(page).evaluate(el => {
    const map = document.querySelector("#route-map-frame")!;
    const log = document.querySelector(".nav-log-focus-target")!;
    const airspace = document.querySelector(".aip-layer-control");
    const pane = el.closest(".planning-pane");
    const footer = pane?.querySelector(".planning-pane-footer");
    return !!(map.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !!(el.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING)
      && el.previousElementSibling === airspace
      && !!el.closest(".planning-pane-scroll")
      && footer?.parentElement === pane
      && !airspace?.hasAttribute("open");
  })).toBe(true);

  expect(await source.evaluate(el => {
    const desc = el.previousElementSibling!.getBoundingClientRect();
    return el.getBoundingClientRect().top >= desc.bottom;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("notam-desktop.png") });

  await page.getByRole("button", { name: "経路全体を表示" }).click();
  const area = fir.locator(".notam-row").filter({ hasText: /DEMO-RJJJ-1/ });
  const broadSummary = broad.locator(":scope > summary");
  await expect(broadSummary).toHaveText(/^広域等（\d+件）$/);
  await expect(broad.locator(".notam-list")).toBeHidden();
  await expect(area).toBeVisible();
  await broadSummary.press("Enter");
  await expect(fir.getByText("DEMO-RJJJ-2", { exact: true })).toBeVisible();
  await broadSummary.click();
  await expect(broad).toHaveJSProperty("open", false);
  await broadSummary.click();
  await routeGroup.locator(":scope > summary").click();
  await expect(area).toBeHidden();
  await expect(fir.getByRole("list", { name: "広域等" })).toBeVisible();
  await expect(fir.getByText("DEMO-RJJJ-FAR", { exact: true })).toHaveCount(0);
  await page.locator(".notam-map-area:not(.is-selected)").click();
  await expect(area).toBeFocused();
  await expect(area.locator(".notam-notice")).toHaveJSProperty("open", true);
  const selectedArea = page.locator(".notam-map-area.is-selected");
  await expect(selectedArea).toHaveAttribute("fill", "#3779ff");
  await expect(selectedArea).toHaveAttribute("stroke", "#0046bf");
  await expect(selectedArea).not.toHaveAttribute("stroke-dasharray", /.+/);
  await page.getByLabel("背景地図").selectOption("imagery");
  await expect(selectedArea).toHaveAttribute("fill", "#f6ed13");
  await expect(selectedArea).toHaveAttribute("stroke", "#f6ed13");
  await expect(selectedArea).not.toHaveAttribute("stroke-dasharray", /.+/);
  await page.getByLabel("背景地図").selectOption("map");
  await expect(selectedArea).toHaveAttribute("stroke", "#0046bf");
  await expect(page.locator(".notam-map-point:not(.is-selected)").first()).toBeVisible();

  const coordinate = from.locator(".notam-row").filter({ hasText: /DEMO-.+-2/ });
  await expect(coordinate.getByText("障害物の昼間標識が消失", { exact: true })).toBeVisible();
  await expect(coordinate.locator(".notam-original")).toBeHidden();
  await coordinate.locator("summary").focus();
  await coordinate.locator("summary").press("Enter");
  await expect(coordinate.locator(".notam-original")).toBeVisible();
  await expect(page.locator(".notam-map-point.is-selected")).toBeVisible();
  await expect(page.locator(".notam-map-area.is-selected")).toHaveCount(0);
  const yBeforePin = await page.evaluate(() => window.scrollY);
  const localTiles = page.locator('#route-map-frame img.leaflet-tile[src*="/15/"]');
  await expect(localTiles).toHaveCount(0);
  await coordinate.getByRole("button", { name: /の位置を地図で表示/ }).click();
  const point = page.locator(".notam-map-point.is-selected");
  await expect(point).toBeVisible();
  await expect(localTiles.first()).toBeAttached();
  expect(await point.evaluate(el => {
    const pin = el.getBoundingClientRect();
    const map = el.closest(".leaflet-container")!.getBoundingClientRect();
    return Math.hypot(pin.x + pin.width / 2 - map.x - map.width / 2,
      pin.y + pin.height / 2 - map.y - map.height / 2);
  })).toBeLessThan(12);
  await fromAirport.locator(":scope > summary").click();
  await expect(fromAirport).toHaveJSProperty("open", false);
  await expect(toAirport).toHaveJSProperty("open", true);
  await expect(coordinate).toBeHidden();
  await expect(point).toBeInViewport();
  await point.click();
  await expect(fromAirport).toHaveJSProperty("open", true);
  await expect(coordinate).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(yBeforePin);
  await area.getByRole("button", { name: /の位置を地図で表示/ }).click();
  await expect(page.locator(".notam-map-area.is-selected")).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const file = await download;
  await file.saveAs(info.outputPath("notam-example.kml"));
  const kml = await readFile((await file.path())!, "utf8");
  for (const tag of ['<Folder id="notam">', "<Polygon>", "<Point>", "<gx:Tour>"]) expect(kml).toContain(tag);
  expect(kml).toContain("DEMO-RJFM-2");
  expect(kml).not.toContain("DEMO-RJFM-3");

  const grip = page.getByRole("separator", { name: "地図の高さを調整" });
  await expect(grip).toBeHidden();
  await page.setViewportSize({ width: 390, height: 850 });
  const mapFrame = page.locator("#route-map-frame");
  const mobileList = panel(page);
  const headerBottom = await page.locator(".app-header").evaluate(el => el.getBoundingClientRect().bottom);
  await page.getByLabel("DATE", { exact: true }).evaluate(el => el.scrollIntoView({ block: "start" }));
  const inputScroll = await page.evaluate(() => scrollY);
  await expect.poll(() => mapFrame.evaluate(el => el.getBoundingClientRect().top)).toBe(headerBottom);
  await mobileList.evaluate(el => el.scrollIntoView({ block: "start" }));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(inputScroll);
  const gripBox = (await grip.boundingBox())!;
  const height = () => mapFrame.evaluate(el => el.getBoundingClientRect().height);
  const initialHeight = await height();
  const x = gripBox.x + gripBox.width / 2;
  const y = gripBox.y + gripBox.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 75, { steps: 4 });
  await page.mouse.up();
  await expect.poll(height).toBeCloseTo(initialHeight - 75, 0);
  await grip.press("ArrowDown");
  await expect.poll(height).toBeCloseTo(initialHeight - 50, 0);
  await mobileList.evaluate(el => el.scrollIntoView({ block: "start" }));
  const mapBottom = await mapFrame.evaluate(el => el.getBoundingClientRect().bottom);
  expect(await mobileList.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(mapBottom);
  expect(await mobileList.evaluate(el => el.previousElementSibling?.classList.contains("aip-layer-control"))).toBe(true);

  await expect(coordinate.locator("details")).toHaveJSProperty("open", true);
  await coordinate.locator("summary").evaluate(el => el.scrollIntoView({ block: "start" }));
  await coordinate.locator("summary").click();
  await coordinate.locator("summary").click();
  await expect(point).toBeInViewport();
  await coordinate.getByRole("button", { name: /の位置を地図で表示/ }).click();
  await point.click();
  await expect(coordinate).toBeFocused();
  await expect(coordinate).toBeInViewport();
  await expect(coordinate.locator(".notam-original pre")).toBeVisible();
  const wide = mobileList.getByRole("list", { name: "広域等" }).locator("summary").first();
  await wide.evaluate(el => el.scrollIntoView({ block: "start" }));
  await wide.click();
  await expect(wide.locator("..")).toHaveJSProperty("open", true);
  await expect(page.locator(".notam-map-point.is-selected")).toHaveCount(0);
  expect(await wide.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(mapBottom);
  expect(await mapFrame.evaluate(el => el.getBoundingClientRect().top)).toBe(headerBottom);
  expect([...requests.values()]).toEqual([1, 1, 1, 1, 1, 1]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("notam-mobile.png") });
  await page.locator(".nav-log-focus-target").evaluate(el => el.scrollIntoView({ block: "start" }));
  await expect.poll(() => mapFrame.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(headerBottom);
});

test("passive NOTAM areas do not intercept checkpoint clicks", async ({ page }) => {
  await goldenPlan(page);
  await page.getByRole("button", { name: "経路全体を表示" }).click();
  const overlay = page.locator(".notam-map-area:not(.is-selected)");
  await expect(overlay).toBeVisible();
  await page.getByRole("button", { name: "チェックポイントを追加", exact: true }).click();
  await expect(overlay).toHaveCSS("pointer-events", "none");
  const box = await overlay.boundingBox();
  if (!box) throw new Error("Expected a visible passive polygon");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator(".checkpoint-form").getByRole("textbox", { name: /^名称(?:\s|$)/ })).toBeFocused();
});

test("KML omits unknown or inconsistent validity and airport notices outside the airport event", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.route(/\/api\/notam\/airports\/RJFM\.json(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const iso = (minutes: number) => new Date(Date.parse(body.retrievedAtUtc) + minutes * 60_000).toISOString();
    const sample = body.notices[1];
    body.notices.push(
      { ...sample, id: "DEMO-UNKNOWN-TIME", validity: { startUtc: null, end: { kind: "unknown" } } },
      { ...sample, id: "DEMO-REVERSED-TIME", validity: { startUtc: iso(70), end: { kind: "fixed", utc: iso(65) } } },
      { ...sample, id: "DEMO-MIDFLIGHT", validity: { startUtc: iso(65), end: { kind: "fixed", utc: iso(70) } } },
    );
    await route.fulfill({ response, json: body });
  });
  await goldenPlan(page);
  await calculateForNotam(page, 1, true);
  const list = panel(page);
  await returnToNotamAfterCalculation(page);
  await expect(list).toHaveJSProperty("scrollTop", 0);
  await expect(page.locator("#route-map-frame")).toBeInViewport({ ratio: 0.99 });
  const mapBottom = await page.locator("#route-map-frame").evaluate(el => el.getBoundingClientRect().bottom);
  expect(await list.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(mapBottom);
  await expect(list.locator(".ui-section-heading")).toBeInViewport({ ratio: 0.99 });
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  await expect(from.getByText("DEMO-MIDFLIGHT", { exact: true })).toBeVisible();
  const reference = from.getByText("有効期間要確認（2件）", { exact: true });
  await expect(reference).toBeVisible();
  await expect(from.getByText("DEMO-UNKNOWN-TIME", { exact: true })).toBeVisible();
  await expect(from.getByText("DEMO-REVERSED-TIME", { exact: true })).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const kml = await readFile((await (await download).path())!, "utf8");
  expect(kml).toContain("DEMO-RJFM-2");
  expect(kml).not.toContain("DEMO-MIDFLIGHT");
  expect(kml).not.toContain("DEMO-UNKNOWN-TIME");
  expect(kml).not.toContain("DEMO-REVERSED-TIME");
});

test("partial flight overlap stays in the normal list when feed coverage is insufficient", async ({ page }) => {
  await page.route(/\/api\/notam\/airports\/RJFM\.json\?.+$/, async route => {
    const base = new URL(route.request().url());
    base.search = "";
    const response = await route.fetch({ url: base.href });
    const snapshot = await response.json();
    for (const notice of snapshot.notices) {
      if (Date.parse(notice.validity.end.utc) < Date.parse(snapshot.retrievedAtUtc)) continue;
      notice.validity.end = { kind: "permanent" };
      if (notice.source) notice.source.c = "PERM";
    }
    // The first notice ends ten minutes into the flight. The second is permanent.
    const end = new Date(Date.parse(snapshot.retrievedAtUtc) + 70 * 60_000).toISOString();
    snapshot.notices[0].validity.end = { kind: "fixed", utc: end };
    snapshot.notices[0].source.c = end;
    snapshot.coverage.toUtc = end;
    await route.fulfill({ response, json: snapshot });
  });
  await goldenPlan(page);
  await calculateForNotam(page, 1, true);
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  await expect(from.getByText("飛行予定時間の一部が取得範囲外です。")).toBeVisible();
  await expect(from.getByRole("button", { name: "再取得" })).toBeVisible();
  await expect(from.getByText("該当なし", { exact: true })).toHaveCount(0);
  const regular = from.getByRole("list", { name: "NOTAM", exact: true });
  await expect(regular.getByRole("listitem")).toHaveCount(2);
  await expect(regular.getByText("DEMO-RJFM-1", { exact: true })).toBeVisible();
  await expect(from.locator(".notam-reference")).toHaveCount(0);
  await expect(panel(page).locator(".ui-section-heading .notam-coverage")).toHaveCount(0);
  await expect(from.getByRole("group", { name: "取得範囲" })).toBeVisible();
  await expect(from.getByText("滑走路 09/27 は閉鎖", { exact: true })).toBeVisible();
});

test("a blocked airport feed does not delay NAV LOG or leak into a different route", async ({ page }) => {
  let releaseOld!: () => void;
  const settled = new Set<Request>();
  page.on("requestfinished", request => settled.add(request));
  page.on("requestfailed", request => settled.add(request));
  const hold = new Promise<void>(resolve => { releaseOld = resolve; });
  await page.route(/\/api\/notam\/airports\/RJFM\.json(?:\?.*)?$/, async request => {
    await hold;
    await request.continue().catch(() => {});
  });
  try {
    const requested = page.waitForRequest("**/api/notam/airports/RJFM.json");
    await goldenPlan(page);
    const oldRequest = await requested;
    await calculateForNotam(page, 1, true);
    await expect(page.getByRole("region", { name: "出発空港", exact: true })
      .getByText("取得中", { exact: true })).toBeVisible();
    page.on("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.locator(".notam-map-point, .notam-map-area")).toHaveCount(0);
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles({
      name: "different-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from('<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>' +
        '<coordinates>130.71917,31.80333,0 130.855,32.83733,0</coordinates></LineString></Placemark></kml>'),
    });
    await confirmImportedDraft(page);
    await expect(page.getByLabel("DATE", { exact: true })).toBeEditable();
    const replacement = page.getByRole("region", { name: "出発空港", exact: true });
    await expect(replacement.getByRole("heading", { name: "RJFK", exact: true })).toBeVisible();
    await expect(replacement.getByText("滑走路 09/27 は閉鎖", { exact: true })).toBeVisible();
    releaseOld();
    await expect.poll(() => settled.has(oldRequest)).toBe(true);
    await expect(panel(page).getByText("DEMO-RJFM-1 NOTAMR A1233/26", { exact: true })).toHaveCount(0);
  } finally {
    releaseOld();
  }
});
