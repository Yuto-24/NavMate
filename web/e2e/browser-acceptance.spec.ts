import { readNavLogWithoutSea } from "./helpers/navLogSnapshot";
import { openCalculatedProject } from "./helpers/calculatedProject";
import { openProjectMenu } from "./helpers/header";
import { enterImportWorkflow, expectImportedDraft, confirmImportedDraft } from "./helpers/importWorkflow";
import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const fixture = fileURLToPath(new URL("../../tests/fixtures/issue_43_golden.kml", import.meta.url));
const expectedHtml = readFileSync(new URL("../dist-local/index.html", import.meta.url), "utf8");
const expectedManifest = readFileSync(new URL("../dist-local/local/manifest.json", import.meta.url), "utf8");

test("Static Local workflow saves and restores a calculated Project across lifecycle changes", async ({ page, context, request }) => {
  // Bind this run to the prepared artifact, not a stale Vite server on the default port.
  const html = await request.get("/");
  const manifest = await request.get("/local/manifest.json");
  expect(html.ok()).toBe(true);
  expect(manifest.ok()).toBe(true);
  expect(await html.text()).toBe(expectedHtml);
  expect(await manifest.text()).toBe(expectedManifest);
  expect(expectedHtml).not.toContain("/@vite/client");
  const legacyRequests: string[] = [];
  context.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) legacyRequests.push(request.url());
  });
  await context.route("**/api/**", route => route.abort());
  await context.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404 }));
  await page.goto("/");
  await enterImportWorkflow(page);
  await page.locator('#route-file').setInputFiles(fixture);
  await expectImportedDraft(page);
  await expect(page.locator(".route-workspace .leaflet-container")).toBeVisible();
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
    const readout = input.locator("..").locator(".altitude-readout");
    await input.fill(altitude);
    await expect(input).toHaveValue(altitude);
    await expect(readout).toBeHidden();
    await input.blur();
    await expect(readout).toBeVisible();
    await expect(readout).toHaveText(`${Number(altitude).toLocaleString("ja-JP")} ft`);
    await expect(input).toHaveValue(altitude);
  }
  await expect(page.locator(".status-rail")).toBeVisible();
  await page.getByRole("button", { name: "NAV LOGを作る", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const initialResult = await readNavLogWithoutSea(page);

  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Browser acceptance");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  const savedId = await page.getByLabel("保存済み", { exact: true }).inputValue();
  expect(savedId).not.toBe("");
  await page.reload();
  // Reload initializes Pyodide again; use the initial startup budget before checking recovery.
  await enterImportWorkflow(page);
  await expect.poll(() => readNavLogWithoutSea(page)).toEqual(initialResult);

  // This is a persistence/lifecycle check, not a concurrent-worker stress test.
  // Release the first Pyodide worker before starting one in another tab. iPad
  // WebKit can otherwise remain at runtime initialization with both tabs live.
  // Keep an origin document alive while releasing its Pyodide worker, so the
  // second-tab check does not drop every same-origin document in WebKit.
  // Use an HTML document: navigating WebKit to a JSON document can fail internally.
  await page.route("**/browser-acceptance-idle.html", route => route.fulfill({
    contentType: "text/html", body: "<!doctype html><title>Acceptance idle</title>",
  }));
  await page.goto("/browser-acceptance-idle.html");
  await expect(page).toHaveTitle("Acceptance idle");
  const other = await context.newPage();
  await other.goto("/");
  await enterImportWorkflow(other);
  await openProjectMenu(other);
  await expect(other.getByLabel("保存済み", { exact: true }).locator(`option[value="${savedId}"]`)).toHaveCount(1);
  await other.getByLabel("保存済み", { exact: true }).selectOption(savedId);
  await other.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await expect.poll(() => readNavLogWithoutSea(other)).toEqual(initialResult);
  await other.close();
  await page.bringToFront();
  await page.goto("/");
  await enterImportWorkflow(page);
  // Navigating the original tab away tears down its working session. Restore
  // the durable Project explicitly, rather than asserting auto-recovery.
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption(savedId);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await expect.poll(() => readNavLogWithoutSea(page)).toEqual(initialResult);
  expect(legacyRequests).toEqual([]);
});

test("narrow NAV LOG scrolls to off-screen columns", { tag: "@narrow" }, async ({ page, context }) => {
  await context.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404 }));
  await openCalculatedProject(page);
  const scroll = page.locator(".nav-log-scroll");
  const lastColumn = scroll.getByRole("columnheader", { name: /30° CUT/ });
  await scroll.hover();
  await expect(lastColumn).not.toBeInViewport();
  await page.mouse.wheel(await scroll.evaluate(element => element.scrollWidth), 0);
  await expect(lastColumn).toBeInViewport();
});
