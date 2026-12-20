import { openProjectMenu } from "./helpers/header";
import { expect, test, type Page } from "@playwright/test";
import legacyHitotsuba from "../../tests/fixtures/vrep_legacy_hitotsuba.json" with { type: "json" };

test.use({ actionTimeout: 15_000 });

const strip = (page: Page) => page.getByRole("list", { name: "経路リスト" });
const airport = (page: Page) => page.locator('.airport-draft-marker[title^="空港 RJFM "]');
const vrep = (page: Page) => page.locator('.vrep-draft-marker[title^="VREP Hitotsuba "]');
const snapshot = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("autonavlog.working-session.v1")!));

async function expectConcentricVrep(page: Page) {
  const outer = (await vrep(page).locator(".map-candidate-symbol").boundingBox())!;
  const inner = (await vrep(page).locator(".vrep-inner-ring").boundingBox())!;
  expect(inner.x + inner.width / 2).toBeCloseTo(outer.x + outer.width / 2, 5);
  expect(inner.y + inner.height / 2).toBeCloseTo(outer.y + outer.height / 2, 5);
  // Match pixel alignment so odd/even diameter rounding does not skew the rings.
  expect(inner.x - outer.x).toBe(Math.round(inner.x - outer.x));
  expect(inner.y - outer.y).toBe(Math.round(inner.y - outer.y));
}

for (const width of [1100, 1440]) {
  test(`VREP mixed clusters, repeated selections, arbitrary point and saved snapshots at ${width}px`, { tag: "@local-main" }, async ({ page }, info) => {
    test.setTimeout(180_000);
    // Keep background SEA saves independent of external terrain response timing.
    await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
    await page.setViewportSize({ width, height: 1100 });
    await page.addInitScript(() => {
      if (!localStorage.getItem("autonavlog.map-viewport.v1.anonymous.last")) {
        localStorage.setItem("autonavlog.map-viewport.v1.anonymous.last", JSON.stringify({ latitude: 31.9, longitude: 131.44, zoom: 9 }));
      }
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible({ timeout: 90_000 });
    // A shared cluster contains an airport AND VREP. Its click is only navigation.
    const mixed = page.locator('.candidate-cluster').filter({ has: page.locator('[data-candidates~="airport:RJFM"][data-candidates~="RJFM-VREP-HITOTSUBA"]') });
    await expect(mixed).toHaveCount(1);
    await expect(mixed.locator(".airport-ring")).toHaveCount(1);
    await mixed.click();
    await expect(strip(page)).toHaveCount(0);
    await expect(vrep(page)).toBeVisible();
    const ring = vrep(page).locator(".airport-ring");
    await expect(ring).toHaveCSS("border-top-width", "2px");
    await expect(ring).toHaveCSS("opacity", "0.7");
    await expect(ring).toHaveCSS("pointer-events", "none");
    const color = await airport(page).locator(".airport-ring").evaluate(node => getComputedStyle(node).borderTopColor);
    await expect(ring).toHaveCSS("border-top-color", color);
    const vrepSymbol = () => vrep(page).locator(".map-candidate-symbol");
    const airportSymbol = () => airport(page).locator(".map-candidate-symbol");
    await expect(vrepSymbol()).toHaveCSS("width", "20px");
    await expect(vrepSymbol()).toHaveCSS("height", "20px");
    await expectConcentricVrep(page);
    await expect(airportSymbol()).toHaveCSS("width", "28px");
    await expect(airportSymbol()).toHaveCSS("height", "28px");
    await expect(airportSymbol()).toHaveCSS("border-top-width", "2px");
    await expect(vrepSymbol()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(airportSymbol()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await vrep(page).click();
    await expect(strip(page)).toHaveCount(0); // VREP cannot be FROM.
    await airport(page).click();
    await expect(airportSymbol()).toHaveCSS("background-color", "rgb(23, 59, 94)");
    await vrep(page).click();
    await expect(ring).toHaveCSS("border-top-color", color);
    // The transparent target outside the visible 20 px symbol still selects it.
    const hitArea = (await vrep(page).boundingBox())!;
    expect(hitArea.width).toBe(28);
    await page.mouse.click(hitArea.x + 2, hitArea.y + hitArea.height / 2);
    await expect(strip(page).locator("li")).toHaveCount(3);
    await expect(strip(page).locator("li").nth(1)).toContainText("一ツ葉");
    await expect(vrepSymbol()).toHaveCSS("background-color", "rgb(12, 124, 120)");
    await expect(vrep(page).locator(".vrep-inner-ring")).toHaveCSS("border-top-color", "rgb(255, 255, 255)");
    await expectConcentricVrep(page);
    // Removing one occurrence keeps the symbol filled; removing the last resets it.
    await strip(page).locator("li").last().getByRole("button").click();
    await expect(vrepSymbol()).toHaveCSS("background-color", "rgb(12, 124, 120)");
    await strip(page).locator("li").last().getByRole("button").click();
    await expect(vrepSymbol()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await vrep(page).click();
    await vrep(page).click();
    await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeDisabled();
    const marker = (await vrep(page).boundingBox())!;
    await page.mouse.click(marker.x + marker.width / 2 + 22, marker.y + marker.height / 2 + 22);
    await expect(strip(page).locator("li")).toHaveCount(4);
    await expect(strip(page)).toContainText("WP1");
    // Background clicks near a registered point remain exact arbitrary coordinates.
    await expect.poll(async () => (await snapshot(page)).mapRouteDraft.length).toBe(4);
    const draft = (await snapshot(page)).mapRouteDraft;
    expect(draft[3].reference_snapshot).toBeUndefined();
    expect(draft[3].latitude_deg).not.toBe(draft[1].latitude_deg);
    expect(draft[1].reference_snapshot).toEqual(draft[2].reference_snapshot);
    expect(draft[1].id).not.toBe(draft[2].id);
    // Selected airport and VREP stay individual even when unselected points cluster.
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom out", exact: true }).click();
    await expect(vrep(page)).toHaveCount(1);
    await expect(airport(page)).toHaveCount(1);
    await expect(page.locator('[data-candidates~="RJFM-VREP-HITOTSUBA"]')).toHaveCount(0);
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await vrep(page).click();
    await expect(strip(page).locator("li")).toHaveCount(5);
    await page.reload();
    await expect(strip(page).locator("li")).toHaveCount(5, { timeout: 90_000 });
    await expect(vrepSymbol()).toHaveCSS("background-color", "rgb(12, 124, 120)");
    await expect(airportSymbol()).toHaveCSS("background-color", "rgb(23, 59, 94)");
    await airport(page).click();
    await expect(strip(page).locator("li")).toHaveCount(6);
    await page.locator(".route-workspace").screenshot({ path: info.outputPath(`vrep-draft-${width}.png`) });
    await page.getByRole("button", { name: "経路を確定", exact: true }).click();
    await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
    await expect(page.locator(".candidate-cluster, .vrep-draft-marker, .airport-draft-marker")).toHaveCount(0);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
    await expect.poll(async () => (await snapshot(page)).working.project.route_nodes.length).toBe(6);
    const project = (await snapshot(page)).working.project;
    const selected = project.route_nodes.filter((node: any) => node.reference_snapshot);
    expect(selected).toHaveLength(3);
    expect(selected[0].name).toBe("Hitotsuba");
    expect(new Set(selected.map((node: any) => node.id)).size).toBe(3);
    expect(selected.every((node: any) => JSON.stringify(node.reference_snapshot) === JSON.stringify(selected[0].reference_snapshot))).toBe(true);
    expect(selected[0].reference_snapshot.source.format).toBe("AIP_SHAPEFILE");
    expect(selected[0].reference_snapshot.source.url).toBe("https://top.swim.mlit.go.jp/swim/");
    expect(selected[0].reference_snapshot.derivation).toContain("WGS84");
    const savedId = project.id;
    await page.reload();
    await expect(page.getByLabel("DATE", { exact: true })).toBeVisible({ timeout: 90_000 });
    expect((await snapshot(page)).working.project.route_nodes).toEqual(project.route_nodes);
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await expect(page.locator(".airport-draft-marker.is-selected, .vrep-draft-marker.is-selected")).toHaveCount(0);
    // An old saved Project keeps its original occurrence IDs and user names during upgrade.
    await page.evaluate(async ({ savedId, legacy }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("autonavlog.projects");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("projects", "readwrite");
          const store = tx.objectStore("projects"), read = store.get(savedId);
          read.onsuccess = () => {
            const record = read.result;
            for (const project of [record.draft, record.checkpoint]) {
              for (const node of project.route_nodes) if (node.reference_snapshot?.reference_id === legacy.reference_id) {
                node.latitude_deg = legacy.latitude_deg; node.longitude_deg = legacy.longitude_deg;
                node.reference_snapshot = legacy;
              }
            }
            record.token = crypto.randomUUID(); store.put(record);
          };
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      });
    }, { savedId, legacy: legacyHitotsuba });
    await openProjectMenu(page);
    await page.getByLabel("保存済み", { exact: true }).selectOption(savedId);
    // A background SEA update can make the current Draft require explicit discard.
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
    await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
    await expect(page.locator(".candidate-cluster, .vrep-draft-marker")).toHaveCount(0);
    expect((await snapshot(page)).working.project.route_nodes).toEqual(project.route_nodes);
    const durable: any = await page.evaluate(savedId => new Promise((resolve, reject) => {
      const request = indexedDB.open("autonavlog.projects");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("projects", "readonly");
        const read = tx.objectStore("projects").get(savedId);
        tx.oncomplete = () => { db.close(); resolve(read.result); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }), savedId);
    await expect(page.locator(".route-name-display strong", { hasText: /^一ツ葉$/ })).toHaveCount(3);
    expect(durable.draft.route_nodes).toEqual(project.route_nodes);
    expect(durable.checkpoint.route_nodes).toEqual(project.route_nodes);
    await page.screenshot({ path: info.outputPath(`vrep-${width}.png`), fullPage: true });
  });
}
