import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { chromium, devices, expect, webkit } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "../e2e/helpers/importWorkflow.ts";

const { values, positionals } = parseArgs({
  options: { fixed: { type: "boolean" } },
  allowPositionals: true,
});
assert.equal(positionals.length, 1);
const url = new URL(positionals[0]);
assert.equal(url.protocol, "https:");
const originalRun = "20261226090000";
const extendedRun = "20261226120000";

for (const engine of [chromium, webkit]) {
  for (const vorEnabled of [true, false]) await checkPreview(engine, vorEnabled);
}

async function checkPreview(engine, vorEnabled) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      ...(engine === webkit ? devices["iPad (gen 7)"] : { viewport: { width: 1440, height: 960 } }),
      locale: "ja-JP", timezoneId: "Asia/Tokyo",
    });
    const files = new Set();
    page.on("response", response => {
      const { origin, pathname } = new URL(response.url());
      if (origin === url.origin && pathname.startsWith("/weather/")) {
        console.log(engine.name(), response.status(), pathname);
        if (response.ok()) files.add(pathname);
      }
    });
    await page.goto(url.href, { timeout: 90_000 });
    await enterImportWorkflow(page);
    const kml = await page.evaluate(async () => {
      const response = await fetch("/RJCC-RJCM.kml");
      if (!response.ok) throw Error(String(response.status));
      return response.text();
    });
    await page.locator("#route-file").setInputFiles({
      name: "RJCC-RJCM.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml),
    });
    await confirmImportedDraft(page);
    const chart = page.locator(".wx-profile figure");
    const date = page.getByLabel("DATE", { exact: true });
    const etd = page.getByLabel("ETD JST", { exact: true });
    const vor = page.getByRole("checkbox", { name: "VOR Tracking Mode", exact: true });
    await vor.setChecked(vorEnabled);
    await expect(vor).toBeChecked({ checked: vorEnabled });
    const departure = vorEnabled ? "CHE" : "RJCC";
    const altitude = page.getByLabel(`${departure}出発Legの計画高度`, { exact: true });
    await altitude.fill("7500");
    await altitude.blur();
    const bands = chart.locator(".wx-profile-dew-band");
    const windRetry = chart.getByRole("button", { name: "再取得", exact: true });
    const moistureRetry = chart.getByRole("button", { name: "湿域を再取得", exact: true });
    const retry = windRetry.or(moistureRetry);
    const windKey = chart.locator(".wx-profile-wind-key");
    const windSpeed = chart.locator(".wx-profile-forecast-wind text")
      .filter({ hasText: /^\d+$/, visible: true }).first();
    for (const [day, time, run, window] of [
      values.fixed ? ["2026-12-28", "09:00", extendedRun, 36] : [null, null, extendedRun, null],
      ["2026-12-27", "15:00", extendedRun, 12],
      ["2026-12-26", "21:30", originalRun, 0],
    ]) {
      if (day) {
        await etd.fill("");
        await expect(bands).toHaveCount(0);
        await expect(retry).toHaveCount(0);
        await date.fill(day);
        await etd.fill(time);
        await etd.blur();
      }
      console.log(engine.name(), vorEnabled ? "ON" : "OFF", departure, await date.inputValue(), await etd.inputValue());
      await expect(bands.or(retry).first()).toBeAttached({ timeout: 90_000 });
      if (await retry.count()) {
        console.error(await windRetry.count() ? "wind" : "moisture", await retry.first().textContent());
        process.exitCode = 1;
        continue;
      }
      await expect(windSpeed).toBeVisible({ timeout: 90_000 });
      await expect(bands.first()).toBeAttached();
      await expect(windKey).toHaveAttribute("title", new RegExp(run));
      if (window !== null) {
        for (const region of [39, 40]) {
          const prefix = `/weather/msm/wx/${run}/${window}/${region}/`;
          assert.ok([...files].some(file => file.startsWith(prefix) && file.endsWith(".npz")), prefix);
        }
      }
    }
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator(".nav-log-table")).toBeVisible({ timeout: 90_000 });
    await expect(chart).toHaveAttribute("data-profile-kind", "calculated");
    await expect(bands.first()).toBeAttached({ timeout: 90_000 });
    await expect(windSpeed).toBeVisible({ timeout: 90_000 });
    await expect(retry).toHaveCount(0);
    await expect(windKey).toHaveAttribute("title", new RegExp(originalRun));
  } finally {
    await browser.close();
  }
}
