import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { calculateForNotam } from "./helpers/notamCalculate";
import type { NotamCandidate } from "../src/notamRoute";

test("private NOTAM source review renders an expired archive without making a new upstream request", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const archivePath = process.env.NAVMATE_NOTAM_ARCHIVE_PATH;
  test.skip(!archivePath, "Private normalized archive is not supplied");
  const origin = new URL(baseURL ?? "");
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.username || origin.password) {
    throw new Error("Private NOTAM archive review requires a plain HTTP IPv4 loopback server");
  }
  try {
    // Local boot needs the usual runtime dependencies. Block external traffic
    // before reading, serving or displaying any private source in this context.
    await page.goto("/");
    await enterImportWorkflow(page);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort());
    const fixture = JSON.parse(await readFile(archivePath!, "utf8")) as { notices: NotamCandidate[]; expiresAtUtc: string; status: "complete" | "partial" };
    expect(fixture.notices.length).toBeGreaterThan(0);
    const candidates = fixture.notices.flatMap(n =>
      n.location.kind === "geographic" ? n.location.geometries.flatMap(geometry =>
        geometry.kind === "point" && geometry.radiusM > 0 ? [{ geometry, notice: n }] : []) : []);
    if (!candidates.length) {
      expect(fixture.notices.every(n => n.location.kind === "unresolved")).toBe(true);
    }
    const [lat, lon] = candidates[0]?.geometry.at ?? [31.88, 131.05];
    let requestCount = 0;
    await page.route(url => url.origin === origin.origin && url.pathname === "/review/notam.json", async route => {
      requestCount += 1;
      if (new URL(route.request().url()).search) return route.abort();
      return route.fulfill({ json: fixture });
    });
    // Keep the source input entirely in this private run: no screenshots, trace,
    // checks that print dispatch data, or archived notice text in source control.
    const expiration = Date.parse(fixture.expiresAtUtc);
    expect(Number.isFinite(expiration)).toBe(true);
    await page.clock.setFixedTime(new Date(Math.max(Date.now(), expiration + 1_000)));
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles(!candidates.length
      ? "../tests/fixtures/issue_43_golden.kml" : {
      name: "private-review-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>
        <coordinates>131.44861,31.87722,0 ${lon},${lat},0 130.71917,31.80333,0</coordinates>
        </LineString></Placemark></kml>`),
    });
    await confirmImportedDraft(page);
    await calculateForNotam(page, 1, !candidates.length);
    await expect(page.getByText("保存データ・運航使用不可", { exact: true })).toBeVisible();
    await expect(page.getByText("鮮度未確認", { exact: true })).toBeVisible();
    if (fixture.status === "partial") await expect(page.getByText("部分取得", { exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "経路沿いのNOTAM", exact: true })).toHaveCount(0);
    const region = page.getByRole("region", { name: "経路沿い", exact: true });
    for (const group of await region.locator("details > summary").all()) await group.click();
    const visibleEntries = region.locator("li");
    const selected = candidates[0]?.notice ?? fixture.notices[0]!;
    if (!candidates.length) expect(await visibleEntries.count()).toBe(fixture.notices.length);
    // Keep private IDs and original text out of locator and assertion diagnostics.
    expect(await visibleEntries.evaluateAll((rows, notice) => rows.some(row => {
      const original = row.querySelector("pre");
      return row.querySelector("strong")?.textContent === notice.id
        && !!original?.getClientRects().length && original.textContent === notice.text;
    }), { id: selected.id, text: selected.text })).toBe(true);
    expect(requestCount).toBe(1);
  } catch {
    // JSON parsing and locator diagnostics may contain private notice text.
    throw new Error("Private NOTAM review failed; source details suppressed");
  } finally {
    // Close before Playwright's failure artifact hooks can inspect this page.
    await page.close().catch(() => {});
  }
});
