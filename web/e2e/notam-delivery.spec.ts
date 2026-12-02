import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";

test("confirmed route shows both airports, links the original to the map and exports geometry", async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 950 });
  const requests = new Set<string>();
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/notam/")) requests.add(path);
  });
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('input[type=file][accept*=".kml"]').first()
    .setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await confirmImportedDraft(page);
  const from = page.getByRole("region", { name: "出発空港", exact: true });
  const to = page.getByRole("region", { name: "目的地空港", exact: true });
  await expect(from.getByText("取得できたNOTAM 2件", { exact: true })).toBeVisible();
  await expect(to.getByText("取得できたNOTAM 2件", { exact: true })).toBeVisible();
  expect([...requests]).toHaveLength(2);
  await from.getByText(/^DEMO-.+-1$/).click();
  await expect(from.getByText("滑走路 09/27 は閉鎖。", { exact: true })).toBeVisible();
  await expect(from.getByText("RWY 09/27 CLSD", { exact: true })).toBeVisible();
  await from.getByText(/^DEMO-.+-2$/).click();
  const coordinate = from.locator("details").filter({ hasText: /DEMO-.+-2/ });
  await coordinate.getByRole("button", { name: "地図で確認" }).click();
  await expect(page.locator(".notam-map-point")).toBeVisible();
  await coordinate.locator("summary").click();
  await expect(coordinate.locator("pre")).toBeHidden();
  await page.locator(".notam-map-point").click();
  await expect(coordinate.locator("pre")).toBeVisible();
  await page.getByText("経路沿い（左右各5 NM）", { exact: true }).click();
  await expect(page.getByText("すべてのNOTAMを取得できていない可能性があります。")).toBeVisible();
  await page.getByText(/^位置などを要確認（/).click();
  const area = page.locator("details").filter({ has: page.locator("summary", { hasText: /^DEMO-RJJJ-1/ }) }).last();
  await area.locator("summary").click();
  await area.getByRole("button", { name: "地図で確認" }).click();
  await expect(page.locator(".notam-map-area")).toBeVisible();

  const next = new Date(Date.now() + 3_600_000 + 9 * 3_600_000).toISOString();
  await page.getByLabel("DATE", { exact: true }).fill(next.slice(0, 10));
  await page.getByLabel("ETD JST", { exact: true }).fill(next.slice(11, 16));
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(name + "出発Legの計画高度", { exact: true }).fill(altitude);
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Google Earth", exact: true }).click();
  const file = await download;
  await file.saveAs(info.outputPath("notam-example.kml"));
  const kml = await readFile((await file.path())!, "utf8");
  expect(kml).toContain('<Folder id="notam">');
  expect(kml).toContain("<Polygon>");
  expect(kml).toContain("<Point>");
  expect(kml).toContain("<gx:Tour>");
  expect([...requests]).toHaveLength(3);

  await page.setViewportSize({ width: 390, height: 850 });
  await coordinate.locator("pre").scrollIntoViewIfNeeded();
  await expect(coordinate.locator("pre")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("notam-mobile.png") });
});

test("a blocked airport feed neither blocks planning nor leaks into the next confirmed route", async ({ page }) => {
  let oldRequested!: () => void;
  let releaseOld!: () => void;
  const started = new Promise<void>(resolve => { oldRequested = resolve; });
  const hold = new Promise<void>(resolve => { releaseOld = resolve; });
  await page.route("**/api/notam/airports/RJFM.json", async request => {
    oldRequested();
    await hold;
    await request.continue().catch(() => {});
  });
  try {
    await page.goto("/");
    await enterImportWorkflow(page);
    const input = page.locator('input[type=file][accept*=".kml"]').first();
    await input.setInputFiles("../tests/fixtures/issue_43_golden.kml");
    await confirmImportedDraft(page);
    await started;
    await expect(page.getByRole("region", { name: "出発空港", exact: true })
      .getByText("NOTAMを取得中", { exact: true })).toBeVisible();
    await expect(page.getByLabel("DATE", { exact: true })).toBeEditable();
    page.on("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await input.setInputFiles({
      name: "different-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from('<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>' +
        '<coordinates>130.71917,31.80333,0 130.855,32.83733,0</coordinates></LineString></Placemark></kml>'),
    });
    await confirmImportedDraft(page);
    await expect(page.getByRole("region", { name: "出発空港", exact: true })
      .getByText("取得できたNOTAM 2件", { exact: true })).toBeVisible();
    releaseOld();
    await expect(page.getByText("DEMO-RJFM-1", { exact: true })).toHaveCount(0);
  } finally {
    releaseOld();
  }
});
