import { expect, test } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";

const kml = (points: string) => ({
  name: "example.kml",
  mimeType: "application/vnd.google-earth.kml+xml",
  buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Test</name><LineString><coordinates>${points}</coordinates></LineString></Placemark></kml>`),
});
const miyazakiKagoshima = kml("131.44861,31.87722,0 130.71917,31.80333,0");
const kagoshimaKumamoto = kml("130.71917,31.80333,0 130.855,32.83733,0");
const feed = () => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const validity = { startUtc: iso(-86_400_000), end: { kind: "estimated", utc: iso(30 * 86_400_000) } };  return {
    version: 1, status: "complete",
    retrievedAtUtc: iso(-60_000),
    expiresAtUtc: iso(1_800_000),
    coverage: { fromUtc: iso(-2 * 86_400_000), toUtc: iso(30 * 86_400_000) },
    notices: [
      { id: "TEST-A", text: "TEST NOTAM ORIGINAL\nUNTRUSTED TEXT <strong>AS TEXT</strong>", validity,
        areaText: "DEMO AREA", altitudeText: "SFC–1000 FT",
        location: { kind: "geographic", geometries: [{ kind: "point", at: [31.87722, 131.44861], radiusM: 0 }] } },
      { id: "TEST-B", text: "MANUAL CHECK", validity, location: { kind: "unresolved", reason: "wide-area" } },
      { id: "TEST-C", text: "FAR AWAY", validity,
        location: { kind: "geographic", geometries: [{ kind: "point", at: [32.83733, 130.855], radiusM: 0 }] } },
    ],
  };
};

test("confirmed route NOTAM acquisition separates matches, uncertain locations, errors and zero", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1100, height: 960 });
  let mode: "success" | "partial" | "stale" | "auth" | "limit" | "failed" | "empty" = "success";
  let requests = 0;
  await page.route("**/demo/notam.json", async route => {
    requests++;
    expect(new URL(route.request().url()).search).toBe("");
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()).not.toHaveProperty("authorization");
    expect(route.request().headers()).not.toHaveProperty("cookie");
    if (mode === "auth") return route.fulfill({ status: 401 });
    if (mode === "limit") return route.fulfill({ status: 429 });
    if (mode === "failed") return route.fulfill({ status: 503 });
    const snapshot = feed();
    if (mode === "partial") snapshot.status = "partial";
    if (mode === "stale") snapshot.expiresAtUtc = new Date(Date.now() - 1_000).toISOString();
    if (mode === "empty" || mode === "partial" || mode === "stale") snapshot.notices = [];
    return route.fulfill({ json: snapshot });
  });

  await page.goto("/");
  await enterImportWorkflow(page);
  const heading = page.getByText("NOTAM（経路の左右各5 NM）", { exact: true });
  await expect(heading).toHaveCount(0);
  const importInput = page.locator('input[type=file][accept*=".kml"]').first();
  await importInput.setInputFiles(miyazakiKagoshima);
  await confirmImportedDraft(page);
  await expect(heading).toBeVisible();
  expect(requests).toBe(0);

  await heading.click();
  await expect(page.getByText("NOTAM未取得", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "取得", exact: true }).click();
  await expect(page.getByText("関連 1件・要確認 1件", { exact: true })).toBeVisible();
  expect(requests).toBe(1);
  await expect(page.getByText("TEST-C", { exact: true })).toHaveCount(0);
  await page.getByText("TEST-A", { exact: true }).click();
  await expect(page.getByText("UNTRUSTED TEXT", { exact: false })).toContainText("<strong>AS TEXT</strong>");
  await expect(page.getByText("SFC–1000 FT", { exact: true })).toBeVisible();
  await page.getByText("位置などを要確認（1件）", { exact: true }).click();
  await expect(page.getByText("TEST-B · 広域", { exact: true })).toBeVisible();
  await page.getByText("TEST-A", { exact: true }).click();
  const closeMessage = page.getByRole("button", { name: "メッセージを閉じる" });
  if (await closeMessage.count() > 0) await closeMessage.first().click();
  const panel = page.locator(".notam-panel");
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    const positions = await panel.evaluate(el => {
      const map = document.querySelector("#route-map-frame")!.getBoundingClientRect();
      const pane = document.querySelector(".planning-pane")!.getBoundingClientRect();
      const footer = document.querySelector(".planning-pane-footer")!;
      const navLog = document.querySelector(".nav-log-section");
      return {
        mapRight: map.right, paneLeft: pane.left, mapTop: map.top, paneTop: pane.top,
        panelBeforeReadiness: Boolean(el.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING),
        readinessBeforeNavLog: !navLog || Boolean(footer.compareDocumentPosition(navLog) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    expect(positions.mapRight).toBeLessThanOrEqual(positions.paneLeft + 1);
    expect(Math.abs(positions.mapTop - positions.paneTop)).toBeLessThanOrEqual(2);
    expect(positions.panelBeforeReadiness).toBe(true);
    expect(positions.readinessBeforeNavLog).toBe(true);
  }
  await page.setViewportSize({ width: 1100, height: 960 });
  await panel.evaluate(el => {
    window.scrollTo(0, 0);
    const scrollable = el.closest(".planning-pane-scroll");
    if (scrollable) scrollable.scrollTop += el.getBoundingClientRect().top - 106;
  });
  await page.screenshot({ path: info.outputPath("notam-planning-preview.png"), animations: "disabled" });


  for (const [next, label] of [
    ["partial", "すべてのNOTAMを取得できていない可能性があります。"],
    ["stale", "取得データが最新か確認できません。"],
    ["auth", "NOTAMの取得に認証が必要です"],
    ["limit", "取得上限に達しました"],
    ["failed", "NOTAMを取得できませんでした"],
    ["empty", "取得した範囲に経路関連のNOTAMは見つかりませんでした。"],
  ] as const) {
    mode = next;
    await page.getByRole("button", { name: "再取得", exact: true }).click();
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    if (next === "partial" || next === "stale") await expect(page.getByText("取得できた範囲：関連 0件・要確認 0件", { exact: true })).toBeVisible();
  }

  await page.reload();
  await expect(heading).toBeVisible();
  await heading.click();
  await expect(page.getByText("NOTAM未取得", { exact: true })).toBeVisible();
  await expect(page.getByText("TEST-A", { exact: true })).toHaveCount(0);

  page.on("dialog", dialog => void dialog.accept());
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(heading).toHaveCount(0);
  await importInput.setInputFiles(kagoshimaKumamoto);
  await confirmImportedDraft(page);
  await heading.click();
  mode = "success";
  await page.getByRole("button", { name: "取得", exact: true }).click();
  await expect(page.getByText("TEST-C", { exact: true })).toBeVisible();
  await expect(page.getByText("TEST-A", { exact: true })).toHaveCount(0);
});
