import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { calculateForNotam } from "./helpers/notamCalculate";

async function goldenPlan(page: Page) {
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('input[type=file][accept*=".kml"]').first()
    .setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await confirmImportedDraft(page);
}

const panel = (page: Page) => page.getByRole("region", { name: "NOTAM", exact: true });

test("a calculated route shows compact original-text rows between MAP and NAV LOG", async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 950 });
  const requests = new Set<string>();
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/notam/")) requests.add(path);
  });
  await goldenPlan(page);
  await expect(panel(page)).toHaveCount(0);
  expect(requests.size).toBe(0);
  await calculateForNotam(page, 1, true);
  await expect(panel(page)).toBeFocused();
  await expect(panel(page).getByText("適用条件は原文で要確認。", { exact: true })).toHaveCount(1);
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  const to = page.getByRole("region", { name: "目的地空港", exact: true });
  const fir = page.getByRole("region", { name: "経路沿い", exact: true });
  await expect(from.getByText("滑走路 09/27 は閉鎖。", { exact: true })).toBeVisible();
  await expect(to.getByRole("list", { name: "目的地空港のNOTAM", exact: true }).getByRole("listitem")).toHaveCount(2);
  await expect(from.getByRole("group", { name: "NOTAM原文（E項）" })
    .getByText("RWY 09/27 CLSD", { exact: true })).toBeVisible();
  await expect(fir.getByText("DEMO-RJJJ-2", { exact: true })).toBeVisible();
  await expect(from.getByText("飛行時間外（1件）")).toBeVisible();
  await expect(from.getByText("TWY B CLSD NEAR 315300N1312600E", { exact: true })).toBeHidden();
  expect(requests.size).toBe(3);

  expect(await panel(page).evaluate(el => {
    const map = document.querySelector("#route-map-frame")!;
    const log = document.querySelector(".nav-log-focus-target")!;
    return !!(map.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !!(el.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !el.closest(".planning-pane");
  })).toBe(true);

  const coordinate = from.locator(".notam-row").filter({ hasText: /DEMO-.+-2/ });
  await coordinate.getByRole("button", { name: "地図で確認" }).click();
  await expect(page.locator(".notam-map-point")).toBeVisible();
  await page.locator(".notam-map-point").click();
  await expect(coordinate).toBeFocused();
  const area = fir.locator(".notam-row").filter({ hasText: /DEMO-RJJJ-1/ });
  await area.getByRole("button", { name: "地図で確認" }).click();
  await expect(page.locator(".notam-map-area")).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const file = await download;
  await file.saveAs(info.outputPath("notam-example.kml"));
  const kml = await readFile((await file.path())!, "utf8");
  for (const tag of ['<Folder id="notam">', "<Polygon>", "<Point>", "<gx:Tour>"]) expect(kml).toContain(tag);
  expect(kml).toContain("DEMO-RJFM-2");
  expect(kml).not.toContain("DEMO-RJFM-3");

  await panel(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("notam-desktop.png") });
  await page.setViewportSize({ width: 390, height: 850 });
  await coordinate.locator("pre").scrollIntoViewIfNeeded();
  await expect(coordinate.locator("pre")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("notam-mobile.png") });
});

test("KML omits unknown or inconsistent validity and airport notices outside the airport event", async ({ page }) => {
  await page.route("**/api/notam/airports/RJFM.json", async route => {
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
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  await expect(from.getByText("DEMO-MIDFLIGHT", { exact: true })).toBeVisible();
  const reference = from.getByText("適用未確認・参考（2件）", { exact: true });
  await expect(reference).toBeVisible();
  await expect(from.getByText("DEMO-UNKNOWN-TIME", { exact: true })).toBeHidden();
  await expect(from.getByText("DEMO-REVERSED-TIME", { exact: true })).toBeHidden();
  await reference.click();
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

test("outside coverage is not reported as a clear flight and its entries start folded", async ({ page }) => {
  await goldenPlan(page);
  await calculateForNotam(page, 30, true);
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  await expect(from.getByText("飛行時間を取得範囲でカバーできていません")).toBeVisible();
  await expect(from.getByText("該当なし", { exact: true })).toHaveCount(0);
  await expect(from.getByRole("list", { name: "出発空港のNOTAM", exact: true })).toHaveCount(0);
  await expect(from.getByText("適用未確認・参考（2件）")).toBeVisible();
  await expect(from.getByText("RWY 09/27 CLSD", { exact: true })).toBeHidden();
  await from.getByText("適用未確認・参考（2件）").click();
  await expect(from.getByText("RWY 09/27 CLSD", { exact: true })).toBeVisible();
});

test("a blocked airport feed does not delay NAV LOG or leak into a different route", async ({ page }) => {
  let releaseOld!: () => void;
  const hold = new Promise<void>(resolve => { releaseOld = resolve; });
  await page.route("**/api/notam/airports/RJFM.json", async request => {
    await hold;
    await request.continue().catch(() => {});
  });
  try {
    await goldenPlan(page);
    const requested = page.waitForRequest("**/api/notam/airports/RJFM.json");
    await calculateForNotam(page, 1, true);
    await requested;
    await expect(page.getByRole("region", { name: "出発空港", exact: true })
      .getByText("NOTAMを取得中", { exact: true })).toBeVisible();
    page.on("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles({
      name: "different-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from('<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>' +
        '<coordinates>130.71917,31.80333,0 130.855,32.83733,0</coordinates></LineString></Placemark></kml>'),
    });
    await confirmImportedDraft(page);
    await expect(page.getByLabel("DATE", { exact: true })).toBeEditable();
    releaseOld();
    await expect(panel(page)).toHaveCount(0);
  } finally {
    releaseOld();
  }
});
