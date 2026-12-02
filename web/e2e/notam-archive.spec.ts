import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import type { NotamCandidate } from "../src/notamRoute";

test("private NOTAM source review renders an expired archive without making a new upstream request", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const archivePath = process.env.NAVMATE_NOTAM_ARCHIVE_PATH;
  test.skip(!archivePath, "Private normalized archive is not supplied");
  const origin = new URL(baseURL ?? "");
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.username || origin.password) {
    throw new Error("Private NOTAM archive review requires a plain HTTP IPv4 loopback server");
  }
  await page.route("**/*", route => new URL(route.request().url()).origin === origin.origin
    ? route.continue() : route.abort());
  try {
    const fixture = JSON.parse(await readFile(archivePath!, "utf8")) as { notices: NotamCandidate[] };
    expect(fixture.notices.length).toBeGreaterThan(0);
    const candidates = fixture.notices.flatMap(n =>
      n.location.kind === "geographic" ? n.location.geometries.filter(g => g.kind === "point" && g.radiusM > 0) : []);
    expect(candidates.length).toBeGreaterThan(0);
    const [lat, lon] = candidates[0]!.at;
    let requestCount = 0;
    await page.route("**/review/notam.json", async route => {
      requestCount += 1;
      if (new URL(route.request().url()).search) return route.abort();
      return route.fulfill({ json: fixture });
    });
    // Keep the source input entirely in this private run: no screenshots, trace,
    // checks that print dispatch data, or archived notice text in source control.
    await page.goto("/");
    await enterImportWorkflow(page);
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles({
      name: "private-review-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>
        <coordinates>131.44861,31.87722,0 ${lon},${lat},0 130.71917,31.80333,0</coordinates>
        </LineString></Placemark></kml>`),
    });
    await confirmImportedDraft(page);
    await page.getByText("NOTAM（経路の左右各5 NM）", { exact: true }).click();
    await expect(page.getByText("検証用の過去データです。運航には使えません。", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "取得", exact: true }).click();
    await expect(page.getByText("取得データが最新か確認できません。", { exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "経路に関連するNOTAM" }).getByRole("listitem"))
      .toHaveCount(candidates.length);
    await expect(page.getByText(/位置などを要確認（[1-9][0-9]*件）/)).toBeVisible();
    expect(requestCount).toBe(1);
  } catch {
    // JSON parsing and locator diagnostics may contain private notice text.
    throw new Error("Private NOTAM review failed; source details suppressed");
  } finally {
    // Close before Playwright's failure artifact hooks can inspect this page.
    await page.close().catch(() => {});
  }
});
