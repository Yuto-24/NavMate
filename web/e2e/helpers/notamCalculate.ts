import { expect, type Page } from "@playwright/test";

export async function calculateForNotam(page: Page, hoursAhead = 1, golden = false) {
  const local = new Date(await page.evaluate(() => Date.now()) + (hoursAhead + 9) * 3_600_000).toISOString();
  await page.getByLabel("DATE", { exact: true }).fill(local.slice(0, 10));
  await page.getByLabel("ETD JST", { exact: true }).fill(local.slice(11, 16));
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  if (golden) {
    for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
      await page.getByLabel(name + "出発Legの計画高度", { exact: true }).fill(altitude);
    }
  } else {
    for (const input of await page.getByLabel(/出発Legの計画高度$/).all()) await input.fill("6500");
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeVisible();
  return local.slice(0, 16);
}
