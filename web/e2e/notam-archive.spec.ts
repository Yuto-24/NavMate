import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { calculateForNotam } from "./helpers/notamCalculate";
import { notamDisplayValidity, notamTextGeometries } from "../src/notamPresentation";
import { decodeNotamSnapshot, notamDepartureUtc } from "../src/notamFeed";
import { outsideTime, type NotamCandidate } from "../src/notamRoute";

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
    const decoded = decodeNotamSnapshot(fixture);
    if (!("snapshot" in decoded)) throw new Error("Invalid archive");
    const notices = [...new Map(decoded.snapshot.notices.map(notice => [JSON.stringify(notice), notice])).values()];
    expect(notices.length).toBeGreaterThan(0);
    const expiration = Date.parse(fixture.expiresAtUtc);
    expect(Number.isFinite(expiration)).toBe(true);
    // Place departure after all known starts. Overlap can then be decided at
    // departure without reproducing the calculated route duration in the test.
    const lastStart = notices.reduce((last, n) => Math.max(last, Date.parse(n.validity.startUtc ?? "") || 0), 0);
    await page.clock.setFixedTime(new Date(Math.max(Date.now(), expiration + 1_000, lastStart)));
    const candidates = notices.flatMap(n =>
      n.location.kind === "geographic" ? n.location.geometries.flatMap(geometry =>
        geometry.kind === "point" && geometry.radiusM > 0 ? [{ geometry, notice: n }] : []) : []);
    const [lat, lon] = candidates[0]?.geometry.at ?? [31.88, 131.05];
    let requestCount = 0;
    await page.route(url => url.origin === origin.origin && url.pathname === "/review/notam.json", async route => {
      requestCount += 1;
      if (new URL(route.request().url()).search) return route.abort();
      return route.fulfill({ json: fixture });
    });
    // Keep the source input entirely in this private run: no screenshots, trace,
    // checks that print dispatch data, or archived notice text in source control.
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles(!candidates.length
      ? "../tests/fixtures/issue_43_golden.kml" : {
      name: "private-review-route.kml", mimeType: "application/vnd.google-earth.kml+xml",
      buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>
        <coordinates>131.44861,31.87722,0 ${lon},${lat},0 130.71917,31.80333,0</coordinates>
        </LineString></Placemark></kml>`),
    });
    await confirmImportedDraft(page);
    const departure = notamDepartureUtc(await calculateForNotam(page, 1, !candidates.length))!;
    const expired = (notice: NotamCandidate) => outsideTime(notice.validity, { fromUtc: departure, toUtc: departure });
    const expected = notices.filter(n => !expired(n) && n.location.kind === "unresolved" && ![...notamTextGeometries(n.text)].length);
    const picked = candidates[0]?.notice;
    if (picked && !expired(picked)) expected.push(picked);
    const geographyMayAddRows = notices.some(n => !expired(n) && (n.location.kind === "geographic" || [...notamTextGeometries(n.text)].length > 0) && n !== picked);
    await expect(page.getByRole("note", { name: "試用情報" })).toHaveText("保存データ・運航使用不可");
    await expect(page.locator(".notam-panel .ui-section-heading").getByText("保存データ・運航使用不可")).toHaveCount(0);
    const region = page.getByRole("region", { name: "経路沿い", exact: true });
    await expect(region.getByRole("list", { name: "NOTAM", exact: true })).toHaveCount(0);
    const summary = region.locator(".notam-reference > h5, :is(.notam-broad, .notam-training, .notam-routes, .notam-distant) > summary > h4").first();
    if (expected.length || geographyMayAddRows) {
      await expect(summary.or(region.getByText("確認不可", { exact: true }))).toBeVisible();
      if (expected.length) await expect(summary).toBeVisible();
    } else {
      await expect(region.getByText("確認不可", { exact: true })).toBeVisible();
      await expect(summary).toHaveCount(0);
    }
    const visibleEntries = region.locator("li");
    const occurrence = (notice: NotamCandidate) => ({
      id: notice.id, text: notice.source ? `E) ${notice.text}` : notice.text,
      bounds: [notice.source?.b && `B) ${notice.source.b}`, notice.source?.c && `C) ${notice.source.c}`].filter(Boolean).join("\n"),
      period: notamDisplayValidity(notice) ?? "",
      metadata: [!notice.source?.d && notice.validity.schedule,
        !notice.source?.f && !notice.source?.g && notice.altitudeText].filter(Boolean).join(" · "),
    });
    const required = expected.map(occurrence);
    const allowed = notices.filter(notice => !expired(notice)).map(occurrence);
    // Keep private IDs and original text out of locator and assertion diagnostics.
    expect(await visibleEntries.evaluateAll((rows, { required, allowed, geographyMayAddRows }) => {
      const rendered = rows.map(row => ({
        id: row.querySelector("strong")?.textContent ?? "",
        text: row.querySelector(".notam-original pre")?.textContent ?? "",
        bounds: Array.from(row.querySelectorAll(".notam-item-line > span"), span => span.textContent ?? "")
          .filter(text => /^(B|C)\)/.test(text)).join("\n"),
        period: row.querySelector(".notam-validity")?.textContent ?? "",
        metadata: row.querySelector(".notam-notice > p.notam-meta")?.textContent ?? "",
      }));
      const take = (items: typeof rendered, item: typeof rendered[number]) => {
        const at = items.findIndex(row => row.id === item.id && row.text === item.text
          && row.bounds === item.bounds && row.period === item.period && row.metadata === item.metadata);
        if (at < 0) return false;
        items.splice(at, 1);
        return true;
      };
      const matched = rendered.slice();
      return (geographyMayAddRows || rendered.length === required.length)
        && required.every(item => take(matched, item))
        && rendered.every(item => take(allowed, item));
    }, { required, allowed, geographyMayAddRows })).toBe(true);
    expect(requestCount).toBe(1);
  } catch {
    // JSON parsing and locator diagnostics may contain private notice text.
    throw new Error("Private NOTAM review failed; source details suppressed");
  } finally {
    // Close before Playwright's failure artifact hooks can inspect this page.
    await page.close().catch(() => {});
  }
});

for (const withOverlappingDuplicate of [false, true]) {
  test(withOverlappingDuplicate
    ? "an expired duplicate does not substitute for the overlapping archive occurrence"
    : "a synthetic archive with no notices overlapping the flight does not show an all-clear", async ({ page }) => {
    const now = Date.now();
    const iso = (hours: number) => new Date(now + hours * 3600_000).toISOString();
    const notice = {
      id: "DEMO-PAST", text: "FICTIONAL NOTICE",
      location: { kind: "unresolved", reason: "wide-area" },
    };
    const until = (hours: number) => ({
      ...notice, validity: { startUtc: iso(-4), end: { kind: "fixed", utc: iso(hours) } },
      source: { header: "DEMO-PAST NOTAMN", b: iso(-4), c: iso(hours) },
    });
    await page.route("**/review/notam.json", route => route.fulfill({ json: {
      version: 1, status: "complete", retrievedAtUtc: iso(-5), expiresAtUtc: iso(-4),
      coverage: { fromUtc: iso(-5), toUtc: iso(24) },
      notices: withOverlappingDuplicate ? [until(-1), until(8)] : [until(-1)],
    } }));
    await page.goto("/");
    await enterImportWorkflow(page);
    await page.locator('input[type=file][accept*=".kml"]').first().setInputFiles("../tests/fixtures/issue_43_golden.kml");
    await confirmImportedDraft(page);
    await calculateForNotam(page, 1, true);
    const region = page.getByRole("region", { name: "経路沿い", exact: true });
    if (withOverlappingDuplicate) {
      await expect(region.getByRole("heading", { name: "広域等（1件）" })).toBeVisible();
      await region.locator(".notam-broad > summary").click();
      const row = region.locator(".notam-row").filter({ hasText: "DEMO-PAST" });
      await row.locator("summary").click();
      await expect(row.getByText(`C) ${iso(8)}`, { exact: true })).toBeVisible();
      await expect(region.getByText(`C) ${iso(-1)}`, { exact: true })).toHaveCount(0);
    } else {
      await expect(region.getByText("確認不可", { exact: true })).toBeVisible();
      await expect(region.locator(".notam-reference, li")).toHaveCount(0);
    }
  });
}
