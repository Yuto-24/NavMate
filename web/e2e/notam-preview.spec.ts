import { expect, test } from "@playwright/test";
import { confirmImportedDraft, enterImportWorkflow } from "./helpers/importWorkflow";
import { calculateForNotam } from "./helpers/notamCalculate";

const feed = () => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const validity = { startUtc: iso(-86_400_000), end: { kind: "estimated", utc: iso(30 * 86_400_000) } };
  return {
    version: 1, status: "complete",
    retrievedAtUtc: iso(-60_000),
    expiresAtUtc: iso(1_800_000),
    coverage: { fromUtc: iso(-2 * 86_400_000), toUtc: iso(30 * 86_400_000) },
    notices: [
      { id: "TEST-A", text: "TEST NOTAM ORIGINAL\nUNTRUSTED TEXT <strong>AS TEXT</strong>", validity,
        areaText: "DEMO AREA", altitudeText: "SFC–1000 FT", source: { header: "TEST-A NOTAMN", f: "SFC", g: "1000 FT" },
        location: { kind: "geographic", geometries: [{ kind: "point", at: [31.87722, 131.44861], radiusM: 0 }] } },
      { id: "TEST-B", text: "MANUAL CHECK", validity, location: { kind: "unresolved", reason: "wide-area" } },
      { id: "TEST-DISTANT", text: "AREA: SEE SUP\n3800N14000E", validity,
        source: { header: "TEST-DISTANT NOTAMN", a: "RJJJ", q: "RJJJ/QWLLW/IV/M/W/000/045/3800N14000E005" },
        location: { kind: "unresolved", reason: "unsupported" } },
      ...["TEST-CDR", "TEST-PACOTS", "TEST-TRAINING"].map((id, i) => ({
        id, validity, text: ["CDR ARE ESTABLISHED AS FLW,", "EASTBOUND PACOTS TRACKS BETWEEN A AND B", "TEMPO TRAINING AREA ACT AS FLW,"][i],
        location: { kind: "unresolved", reason: "wide-area" },
      })),
      { id: "TEST-HIGH", text: "HIGH ALT", validity, source: { header: "TEST-HIGH NOTAMN", f: "FL130", g: "FL300" },
        location: { kind: "unresolved", reason: "wide-area" } },
      { id: "TEST-TIME", text: "CHECK VALIDITY", validity: { startUtc: null, end: { kind: "unknown" } },
        location: { kind: "geographic", geometries: [{ kind: "point", at: [31.87722, 131.44861], radiusM: 0 }] } },
      { id: "TEST-C", text: "FAR AWAY", validity,
        location: { kind: "geographic", geometries: [{ kind: "point", at: [32.83733, 130.855], radiusM: 0 }] } },
    ],
  };
};

test("the calculated corridor lists confirmed matches and groups uncertainty separately", async ({ page }) => {
  let requests = 0;
  let respond!: () => void;
  const hold = new Promise<void>(resolve => { respond = resolve; });
  await page.route("**/demo/notam.json", async route => {
    requests++;
    expect(new URL(route.request().url()).search).toBe("");
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()).not.toHaveProperty("authorization");
    expect(route.request().headers()).not.toHaveProperty("cookie");
    if (requests === 1) return route.fulfill({ status: 503 });
    await hold;
    return route.fulfill({ json: feed() });
  });
  await page.goto("/");
  await enterImportWorkflow(page);
  const input = page.locator('input[type=file][accept*=".kml"]').first();
  await input.setInputFiles("../tests/fixtures/issue_43_golden.kml");
  await confirmImportedDraft(page);
  const panel = page.getByRole("region", { name: "NOTAM", exact: true });
  await expect(panel.getByText("取得できません")).toBeVisible();
  await expect(panel.locator(".notam-spinner")).toHaveCount(0);
  await expect(panel.locator(".notam-completion")).toBeEmpty();
  await panel.getByRole("button", { name: "再取得" }).click();
  await expect(panel.locator(".notam-spinner")).toBeVisible();
  await expect(panel.locator(".notam-completion")).toBeEmpty();
  respond();
  await expect(panel.locator(".notam-completion")).toHaveText("NOTAMを取得しました");
  await expect(panel.locator(".notam-spinner")).toHaveCount(0);
  await expect(panel.getByRole("heading", { name: "広域等（1件）" })).toBeVisible();
  await expect(panel.locator(".notam-broad")).toHaveJSProperty("open", false);
  await panel.locator(".notam-broad > summary").click();
  await expect(panel.getByText("TEST-B", { exact: true })).toBeVisible();
  await expect(panel.getByText("TEST-HIGH", { exact: true })).toHaveCount(0);
  for (const [key, count] of [["routes", 2], ["training", 1]] as const) {
    const section = panel.locator("details.notam-" + key);
    await expect(section).toHaveJSProperty("open", false);
    if (key === "routes") await expect(section.locator(":scope > summary")).toHaveText("経路・交通流制御（2件）");
    await expect(section.locator("li")).toHaveCount(count);
    await section.locator(":scope > summary").click();
    await expect(section.locator("li").first()).toBeVisible();
  }
  const distant = panel.locator("details.notam-distant");
  await expect(distant).toHaveJSProperty("open", false);
  await expect(distant.locator(":scope > summary")).toHaveText("Q項円の外縁または全放球区域が経路から50 NM超（1件）");
  await expect(distant.locator(":scope > p")).toHaveCount(0);
  const reference = page.locator(".notam-map-reference-point");
  await expect(reference).toHaveAttribute("stroke", "#64748b");
  await expect(reference).toHaveCount(1);
  await expect(reference).not.toHaveClass(/is-selected/);
  await expect(panel.getByText("TEST-DISTANT", { exact: true })).toBeHidden();
  await distant.locator(":scope > summary").click();
  await expect(panel.getByText("TEST-DISTANT", { exact: true })).toBeVisible();
  await expect(panel.getByText("TEST-B", { exact: true })).toBeVisible();
  await expect(panel.locator(".notam-broad summary").getByText("E) MANUAL CHECK", { exact: true })).toBeVisible();
  const row = distant.locator(".notam-notice summary");
  await row.click();
  await expect(reference).toHaveClass(/is-selected/);
  await expect(reference).toHaveAttribute("stroke", "#334155");
  await row.click();
  await expect(reference).not.toHaveClass(/is-selected/);
  await distant.locator(":scope > summary").click();
  await expect(reference).toHaveCount(1);
  await expect(page.locator(".notam-map-point")).toHaveCount(3);
  expect(requests).toBe(2);
  await calculateForNotam(page, 1, true);
  const confirmed = panel.getByRole("list", { name: "NOTAM", exact: true }).locator(".notam-row").filter({ hasText: "TEST-A" });
  await confirmed.locator("summary").click();
  const source = confirmed.getByRole("group", { name: "原文" });
  await expect(source.getByText("UNTRUSTED TEXT", { exact: false })).toContainText("<strong>AS TEXT</strong>");
  await expect(source.getByText("F) SFC", { exact: true })).toBeVisible();
  await expect(source.getByText("G) 1000 FT", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "飛行時間との重なり未確認（1件）" })).toBeVisible();
  await expect(panel.getByText("TEST-B", { exact: true })).toBeVisible();
  await expect(panel.getByText("TEST-TIME", { exact: true })).toBeVisible();
  await expect(page.getByText("TEST-C", { exact: true })).toHaveCount(0);
  expect(requests).toBe(2);
});
