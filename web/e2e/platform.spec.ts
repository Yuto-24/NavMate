import { exportSaved } from "./helpers/header";
import { calculatedRecord, openCalculatedProject } from "./helpers/calculatedProject";
import { expectPlanningLayout } from "./helpers/planningLayout";
import { openProjectMenu } from "./helpers/header";
import { test, artifactSessionKey } from "./helpers/localArtifact";
import { selectAirport } from "./helpers/mapCandidates";
import { enterImportWorkflow, expectImportedDraft, confirmImportedDraft } from "./helpers/importWorkflow";
import { guardStaticApi } from "./helpers/staticApi";
import { expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const isLocal = () => test.info().config.metadata.applicationMode === "local";
const kml = readFileSync(fileURLToPath(new URL("../../tests/fixtures/issue_43_golden.kml", import.meta.url)), "utf8");
const key = artifactSessionKey;
const snapshot = (page: Page) => page.evaluate(k => JSON.parse(sessionStorage.getItem(k)!), key);
const paste = (page: Page) => page.getByRole("button", { name: "Google Earth からペースト", exact: true });

test.beforeEach(async ({ context }) => {
  if (isLocal()) await guardStaticApi(context);
});
async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "KML/KMZから開始", exact: true })).toHaveCount(0);
  await expect(paste(page)).toBeEnabled();
}
async function drop(page: Page, name: string, content: string) {
  const transfer = await page.evaluateHandle(({ name, content }) => {
    const data = new DataTransfer();
    data.items.add(new File([content], name, { type: "application/vnd.google-earth.kml+xml" }));
    return data;
  }, { name, content });
  if ((await snapshot(page)).mapRouteDraft?.length) page.once("dialog", dialog => dialog.accept());
  await page.locator(".drop-zone").dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
}

test("picker opens compressed KMZ; drop replaces content; cancelled picker keeps the import", { tag: ["@local-main", "@static-artifact"] }, async ({ page }) => {
  const bytes = execFileSync("python3", ["-c", "import io,zipfile,sys; b=io.BytesIO(); z=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED); z.writestr('doc.kml',sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())"], { input: kml });
  await open(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByText("ファイルを選択", { exact: true }).click();
  await (await chooser).setFiles({ name: "圧縮経路.kmz", mimeType: "application/vnd.google-earth.kmz", buffer: bytes });
  await expectImportedDraft(page);
  await expect.poll(async () => (await snapshot(page)).working.import_filename).toBe("圧縮経路.kmz");
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeEnabled();
  await drop(page, "ドロップ.kml", kml);
  await expect.poll(async () => (await snapshot(page)).working.import_filename).toBe("ドロップ.kml");
  const previous = (await snapshot(page)).working.import_result;
  await page.locator('#route-file').setInputFiles([]);
  expect((await snapshot(page)).working.import_result).toEqual(previous);
  await drop(page, "broken.kml", "<broken");
  // role=alert already supplies assertive live semantics; verify the emitted
  // parser error, then its retained history after the five-second Toast expires.
  const warning = page.getByRole("alert").filter({ hasText: /KML|XML/ });
  await expect(warning).toBeVisible();
  const warningText = await warning.locator("span").innerText();
  expect(warningText.length).toBeGreaterThan(0);
  await expect(warning).toHaveCount(0, { timeout: 7000 });
  await page.getByRole("button", { name: /^その他/ }).click();
  await expect(page.locator("#operation-messages")).toContainText(warningText);
  await expect.poll(async () => (await snapshot(page)).working.import_filename).toBe("ドロップ.kml");
  expect((await snapshot(page)).working.import_result).toEqual(previous);
});

for (const mode of ["supported", "denied", "unsupported"] as const) {
  test(`${mode} Clipboard preserves click activation and manual paste recovery`, { tag: "@local-clipboard" }, async ({ page }) => {
    await page.addInitScript(({ mode, kml }) => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: mode === "unsupported" ? undefined : {
        readText: async () => {
          if (mode === "denied" || !navigator.userActivation.isActive) throw new DOMException("Denied", "NotAllowedError");
          return kml;
        },
      } });
    }, { mode, kml });
    await open(page);
    await paste(page).click();
    const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
    if (mode !== "supported") {
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("alert")).toContainText(mode === "unsupported" ? "この環境では" : "読み取れませんでした");
      await page.getByLabel("KML/XML", { exact: true }).fill(kml);
      await page.getByRole("button", { name: "貼付KMLを読み込む" }).click();
    }
    await expectImportedDraft(page);
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeEnabled();
  });
}

for (const failure of ["denied", "cancelled", "failed", "unsupported"] as const) {
  test(`Clipboard read failure clears previous paste (${failure})`, { tag: "@local-clipboard" }, async ({ page }) => {
    await page.addInitScript((text) => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => text } });
    }, kml);
    await open(page);
    await paste(page).click();
    await expectImportedDraft(page);
    const previous = (await snapshot(page)).working.import_result;
    page.on("dialog", dialog => dialog.accept());
    const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
    // Explicit editing preserves the prior text without attempting a new read.
    await page.getByRole("button", { name: "貼り付けたKMLの編集を続ける" }).click();
    await expect(dialog.getByRole("textbox")).toHaveValue(kml);
    await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    await page.evaluate((failure) => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: failure === "unsupported" ? undefined : {
        readText: () => {
          if (failure === "cancelled") {
            return new Promise<string>((_resolve, reject) => {
              Object.assign(window, { cancelPlatformPaste: () => reject(new DOMException("Cancelled", "AbortError")) });
            });
          }
          return Promise.reject(failure === "denied" ? new DOMException("Denied", "NotAllowedError") : new Error("Read failed"));
        },
      } });
    }, failure);
    await paste(page).click();
    if (failure === "cancelled") {
      await expect(dialog).toBeHidden();
      await expect(paste(page)).toBeDisabled();
      await page.evaluate(() => (window as unknown as { cancelPlatformPaste: () => void }).cancelPlatformPaste());
    }
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText(failure === "unsupported" ? "この環境では" : "読み取れませんでした");
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await expect(dialog.getByRole("textbox")).not.toHaveAttribute("placeholder", /\S/);
    await expect(dialog.getByRole("button", { name: "貼付KMLを読み込む" })).toBeDisabled();
    expect((await snapshot(page)).working.import_result).toEqual(previous);
    if (failure === "cancelled") {
      const chooser = page.waitForEvent("filechooser");
      await dialog.getByRole("button", { name: "ファイルから取り込む" }).click();
      await (await chooser).setFiles({ name: "recovery.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml) });
      await expect.poll(async () => (await snapshot(page)).working.import_filename).toBe("recovery.kml");
    } else {
      const replacement = kml.replace("</Document>", "<!-- manually supplied replacement --></Document>");
      await dialog.getByRole("textbox").fill(replacement);
      await dialog.getByRole("button", { name: "貼付KMLを読み込む" }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: "貼り付けたKMLの編集を続ける" }).click();
      await expect(dialog.getByRole("textbox")).toHaveValue(replacement);
      await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    }
    await expect(dialog).toBeHidden();
    await expectImportedDraft(page);
  });
}

for (const entry of ["map", "import"] as const) {
test(`pending platform Paste confirmation can be cancelled and recovered with file import (${entry})`, { tag: "@local-clipboard" }, async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      readText: () => new Promise<string>((_resolve, reject) => {
        if (!navigator.userActivation.isActive) throw new DOMException("Activation required", "NotAllowedError");
        Object.assign(window, { cancelPlatformPaste: () => reject(new DOMException("Cancelled", "NotAllowedError")) });
      }),
    } });
  });
  if (entry === "map") {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  } else { await open(page); await enterImportWorkflow(page); }
  await expect(page.getByText("ブラウザに貼り付けの確認が表示されたら、ペーストを選択してください。")).toHaveCount(0);
  await expect(paste(page)).toBeEnabled();
  await paste(page).click();
  const dialog = page.getByRole("dialog", { name: "KML/XMLを貼り付け" });
  await expect(dialog).toBeHidden();
  await expect(paste(page)).toBeDisabled();
  await page.evaluate(() => (window as unknown as { cancelPlatformPaste: () => void }).cancelPlatformPaste());
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("読み取れませんでした");
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "ファイルから取り込む" }).click();
  await (await chooser).setFiles({ name: "recovery.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml) });
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).working.import_filename).toBe("recovery.kml");
  await expectImportedDraft(page);
});
}

test("confirmed route does not expose pasted KML replacement or a file picker", { tag: "@local-clipboard" }, async ({ page }) => {
  await page.addInitScript((text) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => text } });
  }, kml);
  await open(page);
  await paste(page).click();
  await confirmImportedDraft(page);
  await expect(page.getByRole("button", { name: "貼り付けたKMLの編集を続ける" })).toHaveCount(0);
  await expect(paste(page)).toHaveCount(0);
  await expect(page.locator('#route-file')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "経路を編集", exact: true })).toBeEnabled();
});

test("download Project inputs and retain workflow order", { tag: "@local-main" }, async ({ page, context }) => {
  await open(page);
  // Loaded Local assets can calculate/import/export without a connectivity gate.
  if (isLocal()) await context.setOffline(true);
  await drop(page, "route.kml", kml);
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("地上風向 ° FROM").fill("360");
  await page.getByLabel("地上風速 kt").fill("15");
  await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
  await page.getByLabel("5,000 ft風速 kt").fill("30");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(name + "出発Legの計画高度", { exact: true }).fill(altitude);
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  await expect(page.getByLabel("計算済みNAV LOG")).toBeFocused();
  const content = page.locator(".nav-log-focus-target");
  const actions = content.locator(".navlog-export-actions");
  const actionButtons = actions.locator("button");
  const createReturn = actions.getByRole("button", { name: "復路を作成", exact: true });
  const withWb = isLocal() && process.env.VITE_DEV_SHARED_PROJECTS !== "1";
  for (const width of [390, 820, 1100, 1440, 1600]) {
    await page.setViewportSize({ width, height: 1000 });
    const regions = await page.evaluate(() => [".input-rail", ".route-workspace", ".status-rail", ".nav-log-scroll", ".fuel-plan-section"].map(selector => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { x: rect.x, y: rect.y, bottom: rect.bottom };
    }));
    await expectPlanningLayout(page, width);
    expect(regions[3].y).toBeGreaterThanOrEqual(Math.max(...regions.slice(0, 3).map(region => region.bottom)));
    expect(regions[4].y).toBeGreaterThanOrEqual(regions[3].bottom);
    // Read one layout snapshot so smooth scrolling cannot mix viewport coordinates.
    const { boxes, details, profile, sea, buttons } = await content.evaluate(element => {
      const rect = (selector: string) => {
        const box = element.querySelector(selector)!.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      return {
        boxes: [".nav-log-summary", ".nav-log-scroll", ".fuel-plan-section", ".navlog-export-actions"].map(rect),
        details: rect(".nav-log-footer-details"),
        profile: rect(".fuel-plan-section + .wx-result"),
        sea: rect(".sea-panel"),
        buttons: Array.from(element.querySelectorAll(".navlog-export-actions button"), button => {
          const { x, y, right } = button.getBoundingClientRect();
          return { x, y, right };
        }),
      };
    });
    for (let i = 1; i < 3; i++) {
      expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height);
    }
    expect(boxes[3]!.y).toBeGreaterThanOrEqual(sea.y + sea.height + 16);
    const fuelBottom = boxes[2]!.y + boxes[2]!.height;
    expect(boxes[3]!.y + boxes[3]!.height).toBeCloseTo(details.y + details.height, 0);
    expect(profile.y).toBeCloseTo(fuelBottom + 16, 0);
    await expect(content.locator(".nav-log-footer-details > .navlog-export-actions")).toHaveCount(1);
    const labels = withWb ? ["W&B出力", "復路を作成", "PNG", "Google Earth"] : ["復路を作成", "PNG", "Google Earth"];
    await expect(actionButtons).toHaveCount(labels.length);
    for (const [index, label] of labels.entries()) await expect(actionButtons.nth(index)).toHaveAccessibleName(label);
    if (withWb) {
      await expect(actionButtons.first()).toHaveClass((await actionButtons.nth(2).getAttribute("class"))!);
    }
    expect(await actions.evaluate(element => getComputedStyle(element).columnGap)).toBe("12px");
    expect(await actions.evaluate(element => element.closest(".nav-log-scroll"))).toBeNull();
    if (width <= 820) {
      expect(sea.y).toBeGreaterThanOrEqual(profile.y + profile.height + 16);
    } else {
      expect(sea.x).toBeGreaterThanOrEqual(boxes[2]!.x + boxes[2]!.width + 32);
      expect(sea.y).toBeCloseTo(boxes[2]!.y, 0);
      expect(boxes[2]!.width).toBe(420);
      expect(boxes[3]!.y + boxes[3]!.height).toBeGreaterThanOrEqual(boxes[2]!.y + boxes[2]!.height);
    }
    for (let i = 1; i < buttons.length; i++) {
      if (withWb && width === 390 && i === 2) {
        expect(buttons[i]!.y).toBeGreaterThan(buttons[i - 1]!.y);
        expect(buttons[i - 1]!.right).toBeCloseTo(details.x + details.width, 0);
        continue;
      }
      expect(buttons[i]!.y).toBe(buttons[i - 1]!.y);
      expect(buttons[i]!.x - buttons[i - 1]!.right).toBeCloseTo(12, 0);
    }
    const last = buttons.at(-1)!;
    expect(last.right).toBeCloseTo(details.x + details.width, 0);
    expect(last.right).toBeCloseTo(boxes[0]!.x + boxes[0]!.width, 0);
    for (const button of buttons) expect(button.right).toBeLessThanOrEqual(width);
    const scroll = content.locator(".nav-log-scroll");
    const { maxScroll, scrollLeft } = await scroll.evaluate(element => {
      const maxScroll = element.scrollWidth - element.clientWidth;
      element.scrollLeft = element.scrollWidth;
      return { maxScroll, scrollLeft: element.scrollLeft };
    });
    // Compact columns may fit on desktop; mobile must still exercise scrolling.
    if (width === 390) expect(maxScroll).toBeGreaterThan(0);
    expect(scrollLeft).toBeCloseTo(maxScroll, 0);
    expect((await actions.boundingBox())!.x).toBe(boxes[3]!.x);
    expect((await actions.boundingBox())!.width).toBe(boxes[3]!.width);
    const overflow = await page.evaluate(() => ({ width: document.documentElement.scrollWidth,
      elements: Array.from(document.querySelectorAll("body *")).filter(element => {
        const r = element.getBoundingClientRect();
        return r.right > innerWidth && r.width && getComputedStyle(element).position !== "fixed";
      }).slice(0, 12).map(element => ({ tag: element.tagName, className: element.className,
        right: element.getBoundingClientRect().right })) }));
    expect(overflow.width, JSON.stringify(overflow.elements)).toBeLessThanOrEqual(width);
    await actions.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`navlog-export-${width}.png`) });
  }
  // SEA can show "取得中" while the stored/exportable value remains unchanged.
  const seaCells = page.locator('.nav-log-table .nav-log-sea-cell[data-display-text]:not([data-display-text=""])');
  await expect(seaCells.first()).toBeVisible();
  await expect(seaCells.locator("input")).toHaveCount(0);
  await expect(createReturn).toBeDisabled();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  await expect(createReturn).toBeEnabled();
  const original = (await snapshot(page)).working;
  const downloadKml = async () => {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Google Earth", exact: true }).click();
    const downloaded = await pending;
    expect(downloaded.suggestedFilename()).toBe(`${original.last_calculation.project.name}.kml`);
    return readFileSync((await downloaded.path())!, "utf8");
  };
  await expect(page.locator(".kml-export-notice")).toHaveCount(0);
  const initialKml = await downloadKml();
  const inspectKml = (text: string) => page.evaluate(text => {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    return { errors: doc.querySelectorAll("parsererror").length,
      paths: Array.from(doc.querySelectorAll("LineString")).map(line => ({
        mode: line.querySelector("altitudeMode")!.textContent,
        extrude: line.querySelector("extrude")!.textContent,
        coordinates: line.querySelector("coordinates")!.textContent,
      })),
      names: Array.from(doc.querySelectorAll("Placemark > name")).map(name => name.textContent),
    };
  }, text);
  const originalKml = await inspectKml(initialKml);
  expect(originalKml.errors).toBe(0);
  expect(originalKml.paths.length).toBe(original.outcome.sections.length);
  expect(originalKml.paths.every(path => path.mode === "absolute" && path.extrude === "1")).toBe(true);
  expect(originalKml.names).toEqual(expect.arrayContaining(["CLIMB", "CRUISE", "DESCENT", "RCA", "EOC"]));
  expect(initialKml).not.toContain("再計算前の結果を出力します。");
  if (isLocal()) await page.evaluate(() => {
    const original = Worker.prototype.postMessage;
    Object.assign(window, { exportDraftWrites: 0 });
    Worker.prototype.postMessage = function(message, ...rest: any[]) {
      if (message?.argumentList?.[0]?.value === "updateProject") (window as any).exportDraftWrites++;
      return (original as any).call(this, message, ...rest);
    };
  });
  const download = page.waitForEvent("download");
  await exportSaved(page);
  const file = await download;
  if (isLocal()) expect(await page.evaluate(() => (window as any).exportDraftWrites)).toBe(0);
  expect(file.suggestedFilename().startsWith(`${original.project.name}_`)).toBe(true);
  expect(file.suggestedFilename()).toMatch(/_\d{8}-\d{4}\.json$/);
  const text = readFileSync((await file.path())!, "utf8");
  const result = JSON.parse(text);
  expect(result.format).toBe("navmate.project");
  expect(result.version).toBe(1);
  expect(result.inputs.name).toBe(original.project.name);
  expect(result).not.toHaveProperty("outcome");
  expect(result).not.toHaveProperty("sea");
  await expect(page.getByRole("button", { name: "プロジェクトJSONをコピー" })).toHaveCount(0);
  // Export saved Project inputs while preserving the displayed calculation.
  await page.getByLabel("TGL", { exact: true }).fill("2");
  await expect(createReturn).toBeDisabled();
  await expect(page.locator(".kml-export-notice")).toHaveText("再計算前のため、変更内容とNOTAMは含まれません。");
  await expect(page.locator("#kml-export-notice")).toHaveCSS("position", "static");
  await expect(page.locator("#kml-export-notice")).toHaveCSS("background-color", "rgb(254, 242, 214)");
  const noticeContrast = await page.locator("#kml-export-notice").evaluate(element => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3)
      .map(value => Number(value) / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0);
    const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return (values[0]! + .05) / (values[1]! + .05);
  });
  expect(noticeContrast).toBeGreaterThanOrEqual(4.5);
  const staleKml = await downloadKml();
  expect(staleKml).toContain("再計算前の結果を出力します。");
  expect(await inspectKml(staleKml)).toEqual(originalKml);
  await expect.poll(async () => (await snapshot(page)).working.project.tgl_count).toBe(2);
  await expect(seaCells).toHaveCount(0);
  const staleDownload = page.waitForEvent("download");
  await exportSaved(page);
  const staleExport = JSON.parse(readFileSync((await (await staleDownload).path())!, "utf8"));
  expect(staleExport).not.toHaveProperty("outcome");
  expect(staleExport).not.toHaveProperty("sea");
  expect(staleExport.inputs.tgl_count).toBe(original.project.tgl_count);
  await page.evaluate(() => { URL.createObjectURL = undefined as any; });
  await exportSaved(page);
  await expect(page.getByRole("alert").filter({ hasText: "この環境ではファイルを保存できません" })).toBeVisible();
  // A pending autosave may update readiness status after the TGL edit; export must retain the calculation content.
  const currentOutcome = (await snapshot(page)).working.outcome;
  expect({ ...currentOutcome, status: null }).toEqual({ ...original.outcome, status: null });
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByRole("button", { name: "Google Earth", exact: true })).toBeEnabled();
  await expect(page.locator(".kml-export-notice")).toHaveText("再計算前のため、変更内容とNOTAMは含まれません。");
  expect(await inspectKml(await downloadKml())).toEqual(originalKml);
});

test("source links open without an opener and cannot unlock a pending save", { tag: "@local-main" }, async ({ page, context }) => {
  await open(page);
  await drop(page, "route.kml", kml);
  await confirmImportedDraft(page);
  await page.getByLabel("気象モード").selectOption("FTD");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  const link = page.getByRole("link", { name: "航空情報センター AIP", exact: true, includeHidden: true });
  const href = "https://top.swim.mlit.go.jp/swim/";
  await context.route(href, route => route.fulfill({ contentType: "text/html", body: "<title>Reference</title>" }));
  for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
    await page.getByLabel(name + "出発Legの計画高度", { exact: true }).fill(altitude);
  }
  const save = page.getByRole("button", { name: "保存", exact: true });
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("External reference during save");
  await expect(save).toBeEnabled();
  let held = false;
  let release = () => {};
  if (isLocal()) {
    await page.evaluate(() => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(message: any, ...rest: any[]) {
        if (message.type === "APPLY" && message.argumentList?.[0]?.value === "state") {
          (window as any).resumePlatformSave = () => {
            Worker.prototype.postMessage = original;
            (original as any).call(this, message, ...rest);
          };
          return;
        }
        return (original as any).call(this, message, ...rest);
      };
    });
  } else {
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/projects/save", async route => {
      held = true;
      await pending;
      await route.continue();
    });
  }
  await save.click();
  if (isLocal()) await page.waitForFunction(() => (window as any).resumePlatformSave);
  else await expect.poll(() => held).toBe(true);
  try {
    await page.getByRole("button", { name: /^その他/ }).click();
    await page.getByRole("button", { name: /^お知らせ/ }).click();
    await page.getByText("地図の出典", { exact: true }).click();
    await page.getByText("TCA（一部収録・図上近似）の収録範囲", { exact: true }).click();
    const sources = page.locator(".map-source-details");
    await expect(sources).toContainText("NOTAM・実際の運用状況は未反映");
    await expect(sources).toContainText("鹿児島 RJFM CTR上空　3,001–10,000 ft");
    await expect(sources).toContainText("公示値そのものではありません");
    await expect(sources).toContainText("鹿児島 宮崎PCA直上　2,701–10,000 ft");
    await expect(sources).toContainText("中部 PCA南P3上下　1,500–1,799 ft・7,001–10,000 ft");
    await expect(sources).toContainText("中部 PCA最北東P8上下　2,500–2,999 ft・7,001–10,000 ft");
    await expect(sources).toContainText("千歳 PCA南端直上　8,001–20,000 ft");
    await expect(sources).toContainText("13区域81区画");
    await expect(sources).toContainText("仙台は図上近似のみで収録しています");
    await expect(sources).toContainText("東京 羽田CTR・第一PCA中央　4,001–10,000 ft");
    await expect(sources).toContainText("東京 成田PCA南・外側　6,001–10,000 ft");
    await expect(sources.locator("p").filter({ hasText: "東京 羽田CTR" })).toContainText("RJTT AD2-26｜発効 2026-04-16");
    const naritaOuter = sources.locator("p").filter({ hasText: "東京 成田PCA南・外側" });
    await expect(naritaOuter).toContainText("RJTT AD2-28｜発効 2025-10-02");
    await expect(naritaOuter).toContainText("RJAA AD2-31｜発効 2026-11-26");
    await expect(sources).toContainText("那覇 嘉手納内側　2,000–3,999 ft");
    await expect(sources).toContainText("ROAH AD2-24｜発効 2026-02-19");
    await expect(sources).toContainText("関西 PCA7・8直上　7,001–10,000 ft");
    await expect(sources).toContainText("中部 PCA北P7上下　1,800–2,499 ft・7,001–10,000 ft");
    await expect(sources).toContainText("千歳 PCA北西①上下　2,001–2,999 ft・6,001–20,000 ft");
    await expect(sources).toContainText("百里 17　1,300–7,000 ft");
    await expect(sources).toContainText("RJFK AD2-11｜発効 2021-09-09");
    const popup = page.waitForEvent("popup");
    await link.click();
    const reference = await popup;
    await expect(reference).toHaveURL(href);
    await page.keyboard.press("Escape");
    expect(await reference.evaluate(() => window.opener)).toBeNull();
    await expect(save).toBeDisabled({ timeout: 1000 });
    await expect(page.getByRole("button", { name: "新規", exact: true })).toBeDisabled();
  } finally {
    if (isLocal()) await page.evaluate(() => (window as any).resumePlatformSave());
    else release();
  }
  await expect(save).toBeEnabled();
});

for (const width of [1100, 1440]) {
  test(`direct import controls retain workflow region order at ${width}px`, { tag: "@local-manual" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await open(page);
    await expect(page.getByText("ファイルを選択", { exact: true })).toBeVisible();
    await expectPlanningLayout(page, width);
    await drop(page, "route.kml", kml);
    await expectImportedDraft(page);
    await expect(paste(page)).toBeVisible();
    await confirmImportedDraft(page);
    await expect(page.locator(".status-rail")).toBeVisible();
    await expectPlanningLayout(page, width);
  });
}

test("previous empty compatibility session restores the renamed paste and file controls", { tag: "@local-manual" }, async ({ page }) => {
  await open(page);
  await expect.poll(() => snapshot(page)).not.toBeNull();
  await page.evaluate(key => {
    const session = JSON.parse(sessionStorage.getItem(key)!);
    session.legacyRouteInput = true;
    sessionStorage.setItem(key, JSON.stringify(session));
  }, key);
  await page.reload();
  await expect(page.getByRole("heading", { name: "経路を取り込む", exact: true })).toBeVisible();
  await expect(paste(page)).toBeEnabled();
  await expect(page.getByText("ファイルを選択", { exact: true })).toBeVisible();
  await drop(page, "restored.kml", kml);
  await expect(page.locator(".imported-file")).toContainText("restored.kml");
});

for (const method of ["file", "paste"] as const) {
  test(`direct ${method} import preserves MAP draft when replacement is cancelled`, { tag: "@local-manual" }, async ({ page }) => {
    await page.addInitScript(text => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => text } });
    }, kml);
    await open(page);
    await selectAirport(page, "RJFM");
    const strip = page.getByRole("list", { name: "経路リスト" });
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    const importRoute = async () => {
      if (method === "file") await page.locator('#route-file').setInputFiles({ name: "replacement.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml) });
      else await paste(page).click();
    };
    page.once("dialog", dialog => dialog.dismiss());
    await importRoute();
    await expect(strip.getByRole("listitem")).toHaveCount(1);
    await expect(page.locator(".imported-file")).toHaveCount(0);
    page.once("dialog", dialog => dialog.accept());
    await importRoute();
    await expect(page.getByLabel("飛行経路候補")).toHaveValue("line:0");
    await expect(strip).toHaveCount(0);
  });
}

test("delayed replacement import retains planning edits before route confirmation", { tag: "@local-manual" }, async ({ page }) => {
  await open(page);
  await enterImportWorkflow(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-16");
  await page.getByLabel("ETD JST", { exact: true }).fill("12:00");
  await page.getByLabel("気象モード").selectOption("FORECAST");
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await new Promise<void>(resolve => Object.assign(window, { releaseImportRead: resolve }));
      return original.call(this);
    };
  });
  const file = page.locator('#route-file');
  await file.setInputFiles({ name: "delayed.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kml) });
  await expect(file).toBeDisabled();
  // The prior candidate remains rendered while the replacement is pending.
  await expect(page.getByLabel("飛行経路候補")).toHaveValue("line:0");
  await page.evaluate(() => (window as unknown as { releaseImportRead: () => void }).releaseImportRead());
  await expect(file).toBeEnabled();
  await expect(page.locator(".imported-file")).toContainText("delayed.kml");
  await expect(page.getByLabel("DATE", { exact: true })).toHaveValue("2026-09-16");
  await expect(page.getByLabel("ETD JST", { exact: true })).toHaveValue("12:00");
  await expect(page.getByLabel("気象モード")).toHaveValue("FORECAST");
  await page.getByLabel("地図とKML記載順を確認しました").check();
  await expect(page.getByRole("button", { name: "経路を確定", exact: true })).toBeEnabled();
});

test("#312 #502 layer preferences preserve Project and Last Calculation", { tag: "@local-main" }, async ({ page }) => {
  await openCalculatedProject(page);
  const before = (await snapshot(page)).working;
  await page.getByText("空域表示", { exact: true }).click();
  await page.getByLabel("民間訓練・試験空域", { exact: true }).uncheck();
  await expect(page.locator(".aip-Civil_training_and_testing_areas")).toHaveCount(0);
  await page.getByLabel("特別管制区（PCA）", { exact: true }).uncheck();
  await expect(page.locator(".rjfm-pca-boundary, .rjfm-pca-exclusion")).toHaveCount(0);
  await page.getByLabel("TCA（一部収録・図上近似）", { exact: true }).uncheck();
  await expect(page.locator(".tca-airspace")).toHaveCount(0);
  expect((await snapshot(page)).working).toEqual(before);
  expect(await page.evaluate(() => localStorage.getItem("autonavlog.pca-visible.v1"))).toBe("false");
  expect(await page.evaluate(() => localStorage.getItem("autonavlog.aip-layers.v1")))
    .toContain("Civil_training_and_testing_areas");
  await page.reload();
  await expect(page.getByRole("button", { name: /^NAV LOGを再計算$/ })).toBeVisible();
  expect((await snapshot(page)).working.project).toEqual(before.project);
  expect((await snapshot(page)).working.outcome).toEqual(before.outcome);
});

test("#520 Google Earth download keeps saved CP rulers after editing and reload", { tag: "@local-manual" }, async ({ page }) => {
  await openCalculatedProject(page, calculatedRecord("visual-cp"));
  const saved = (await snapshot(page)).working.last_calculation;
  const cpCount = saved.outcome.check_point_projections.length;
  expect(cpCount).toBeGreaterThan(0);
  const download = async (name: string) => {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Google Earth", exact: true }).click();
    const file = await pending;
    await file.saveAs(test.info().outputPath(name));
    return readFileSync((await file.path())!, "utf8");
  };
  const inspect = (text: string) => page.evaluate(text => {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const folders = Array.from(doc.querySelectorAll("Document > Folder"));
    return {
      errors: doc.querySelectorAll("parsererror").length,
      folders: folders.map(f => new XMLSerializer().serializeToString(f)),
      rulerCount: folders[3]?.querySelectorAll(":scope > Folder").length ?? 0,
      groundLines: folders[3]?.querySelectorAll("LineString").length ?? 0,
      rulerPoints: folders[3]?.querySelectorAll("Point").length ?? 0,
      groundModes: Array.from(folders[3]?.querySelectorAll("altitudeMode") ?? []).map(m => m.textContent),
    };
  }, text);
  const before = await inspect(await download("calculated.kml"));
  expect(before.errors).toBe(0);
  expect(before.rulerCount).toBe(cpCount);
  expect(before.groundLines).toBe(cpCount * 7);
  expect(before.rulerPoints).toBe(0);
  expect(before.groundModes.every(mode => mode === "clampToGround")).toBe(true);
  await page.getByLabel("TGL", { exact: true }).fill("2");
  await page.getByLabel("TGL", { exact: true }).blur();
  await expect(page.locator(".kml-export-notice")).toHaveText("再計算前のため、変更内容とNOTAMは含まれません。");
  const stale = await download("stale.kml");
  expect(stale).toContain("再計算前の結果を出力します。");
  expect(await inspect(stale)).toEqual(before);
  await expect.poll(async () => (await snapshot(page)).working.project.tgl_count).toBe(2);
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    (window as any).wxTiles = [];
    window.fetch = (url, init) => {
      if (String(url).includes("/xyz/dem_png/")) {
        if (init?.priority === "low") (window as any).wxTiles.push(String(url));
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return fetch(url, init);
    };
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Google Earth", exact: true })).toBeEnabled();
  expect(await inspect(await download("reloaded.kml"))).toEqual(before);
  await expect(page.locator(".wx-result .wx-stale")).toBeVisible();
  await expect(page.locator(".wx-profile .wx-profile-terrain-key")).toHaveCount(1);
  const tiles = await page.evaluate(() => (window as any).wxTiles as string[]);
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.length).toBe(new Set(tiles).size);
});

test("#381 opens W&B output from the NAV LOG export row without duplicate entries",
  { tag: "@local-main" }, async ({ page }) => {
    test.skip(!isLocal() || process.env.VITE_DEV_SHARED_PROJECTS === "1");
    await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
    await openCalculatedProject(page);
    const action = { name: "W&B出力", exact: true };
    const dialog = page.getByRole("dialog", action);
    const close = dialog.getByRole("button", { name: "W&B出力を閉じる" });
    await expect(page.locator(".flight-plan-section")).toBeVisible();
    await expect(page.locator(".flight-plan-section").getByRole("button", action)).toHaveCount(0);
    await expect(page.locator(".fuel-plan-section").getByRole("button", action)).toHaveCount(0);
    const fromExports = page.locator(".navlog-export-actions").getByRole("button", action);
    const qnh = dialog.getByLabel("出発 QNH (inHg)", { exact: true });
    const runway = dialog.getByLabel("出発 RWY", { exact: true });
    const before = await snapshot(page);
    await fromExports.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Excel出力" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "W&B", exact: true })).toBeDisabled();
    await expect(dialog).not.toContainText(/機体|手荷物|登録記号|マスター再取得|再計算/);
    await expect(dialog.locator(".wb-summary")).toContainText("90 gal");
    await expect(dialog.locator(".wb-summary")).not.toContainText("—");
    await expect(dialog.getByLabel("出発 風速 (kt)", { exact: true })).toHaveValue("15");
    const windDirection = dialog.getByLabel("出発 風向 (°)", { exact: true });
    const windSource = dialog.locator('[id="wb-departure.windFromDeg-source"]');
    const automaticWind = await windDirection.inputValue();
    await expect(windSource).toHaveText("FTD・真方位");
    await windDirection.fill("270");
    await expect(windSource).toHaveText("手動・磁方位");
    await expect(windDirection).toHaveAttribute("aria-describedby", "wb-departure.windFromDeg-source");
    await windDirection.fill("361");
    await expect(windDirection).toHaveAttribute("aria-invalid", "true");
    await expect(windDirection).toHaveAttribute("aria-describedby", "wb-departure.windFromDeg-source wb-departure.windFromDeg-error");
    await dialog.getByRole("button", { name: "出発 風向 (°)を自動値に戻す" }).click();
    await expect(windDirection).toHaveValue(automaticWind);
    await expect(windSource).toHaveText("FTD・真方位");
    const oat = dialog.getByLabel("出発 OAT (℃)", { exact: true });
    await oat.fill("-2.5");
    await oat.blur();
    await expect(oat).toHaveValue("-2");
    await oat.fill("-0.5");
    await oat.blur();
    await expect(oat).toHaveValue("0");
    await oat.fill("2.5");
    await oat.blur();
    await expect(oat).toHaveValue("3");
    await expect(runway).toHaveAttribute("list", "wb-departure-runways");
    await expect(dialog.locator("#wb-departure-runways option")).toHaveCount(2);
    expect(await dialog.locator("#wb-departure-runways option").evaluateAll(options => options.map(o => (o as HTMLOptionElement).value))).toEqual(["09", "27"]);
    const arrivalRunway = dialog.getByLabel("到着 RWY", { exact: true });
    await expect(arrivalRunway).toHaveAttribute("list", "wb-arrival-runways");
    expect(await dialog.locator("#wb-arrival-runways option").evaluateAll(options => options.map(o => (o as HTMLOptionElement).value))).toEqual(["11", "29"]);
    await arrivalRunway.fill("29");
    await expect(arrivalRunway).toHaveValue("29");
    await dialog.getByRole("button", { name: "到着 RWYをクリア" }).click();
    await expect(arrivalRunway).toHaveValue("");
    await runway.fill("27");
    await qnh.fill("29.85");
    await dialog.getByLabel("前左席 搭乗者区分").selectOption("manual");
    await dialog.getByLabel("前左席 体重 (lb)", { exact: true }).fill("130");
    await close.click();
    await fromExports.click();
    await expect(qnh).toHaveValue("");
    await expect(runway).toHaveValue("");
    await expect(dialog.getByLabel("前左席 搭乗者区分")).toHaveValue("");
    await close.click();
    const after = await snapshot(page);
    expect(after.working.project.metadata.wb).toBeUndefined();
    expect(after.working.last_calculation).toEqual(before.working.last_calculation);
    expect(after.working.project.revision).toEqual(before.working.project.revision);
    await page.getByLabel("ETD JST", { exact: true }).fill("11:30");
    await fromExports.click();
    await expect(dialog).toContainText("再計算");
    await close.click();
    await page.getByLabel("FUEL gal", { exact: true }).fill("84");
    await fromExports.click();
    await expect(dialog).toContainText("前回計算値");
    await expect(dialog.locator(".wb-summary span").filter({ hasText: "現在FOB" })).toContainText("84 gal");
  });
