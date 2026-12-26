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
  for (const width of [390, 1100, 1440, 1600]) {
    await page.setViewportSize({ width, height: 1000 });
    const regions = await page.evaluate(() => [".input-rail", ".route-workspace", ".status-rail", ".nav-log-scroll", ".fuel-plan-section"].map(selector => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { x: rect.x, y: rect.y, bottom: rect.bottom };
    }));
    await expectPlanningLayout(page, width);
    expect(regions[3].y).toBeGreaterThanOrEqual(Math.max(...regions.slice(0, 3).map(region => region.bottom)));
    expect(regions[4].y).toBeGreaterThanOrEqual(regions[3].bottom);
    const content = page.locator(".nav-log-focus-target");
    // Read one layout snapshot so smooth scrolling cannot mix viewport coordinates.
    const { boxes, footer, sea, buttons } = await content.evaluate(element => {
      const rect = (selector: string) => {
        const box = element.querySelector(selector)!.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      return {
        boxes: [".nav-log-summary", ".nav-log-scroll", ".fuel-plan-section", ".navlog-export-actions"].map(rect),
        footer: rect(".nav-log-footer"),
        sea: rect(".sea-panel"),
        buttons: [1, 2].map(index => rect(`.navlog-export-actions button:nth-child(${index})`)),
      };
    });
    for (let i = 1; i < 3; i++) {
      expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height);
    }
    expect(boxes[3]!.y).toBeGreaterThanOrEqual(sea.y + sea.height + 16);
    expect(boxes[3]!.y + boxes[3]!.height).toBeCloseTo(footer.y + footer.height, 0);
    const actions = content.locator(".navlog-export-actions");
    await expect(actions.locator("button")).toHaveCount(2);
    await expect(actions.locator("button").nth(0)).toHaveAccessibleName("PNG");
    await expect(actions.locator("button").nth(1)).toHaveAccessibleName("Google Earth");
    expect(await actions.evaluate(element => getComputedStyle(element).columnGap)).toBe("12px");
    expect(await actions.evaluate(element => element.closest(".nav-log-scroll"))).toBeNull();
    if (width === 390) {
      expect(sea.y).toBeGreaterThanOrEqual(boxes[2]!.y + boxes[2]!.height + 16);
    } else {
      expect(sea.x).toBeGreaterThanOrEqual(boxes[2]!.x + boxes[2]!.width + 32);
      expect(sea.y).toBeCloseTo(boxes[2]!.y, 0);
      expect(boxes[2]!.width).toBe(420);
      expect(boxes[3]!.y + boxes[3]!.height).toBeGreaterThanOrEqual(boxes[2]!.y + boxes[2]!.height);
    }
    expect(buttons[1]!.x).toBeGreaterThan(buttons[0]!.x + buttons[0]!.width);
    expect(buttons[1]!.y).toBe(buttons[0]!.y);
    expect(buttons[1]!.x + buttons[1]!.width).toBeCloseTo(boxes[0]!.x + boxes[0]!.width, 0);
    expect(buttons[1]!.x + buttons[1]!.width).toBeLessThanOrEqual(width);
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
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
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
  await page.reload();
  await expect(page.getByRole("button", { name: "Google Earth", exact: true })).toBeEnabled();
  expect(await inspect(await download("reloaded.kml"))).toEqual(before);
});

test("#55 renders time-altitude profile SVG with CP abeam line, shared header and footer, stale notice, and A5 landscape print layout", { tag: "@local-main" }, async ({ page }) => {
  const saved = calculatedRecord("visual-cp");
  await openCalculatedProject(page, saved);
  const chart = page.locator(".time-altitude");
  const svg = chart.getByRole("img");
  await expect(svg).toHaveAccessibleName("時間–高度断面図（RJFM → RJFM）");
  await expect(svg.locator(".time-altitude-marker text")).toHaveText(
    ["RJFM", "WP1", "WP2", "WP3", "VISUAL CP 1", "VISUAL CP 2", "RJFM"]);
  const abeam = await svg.locator(".time-altitude-marker rect").evaluateAll(nodes =>
    nodes.map(node => [Number(node.getAttribute("x")) + 4, Number(node.getAttribute("y")) + 4]));
  const ends = await svg.locator("polyline").evaluateAll(nodes => nodes.slice(-3, -1).map(node => {
    const end = (node as SVGPolylineElement).points.getItem((node as SVGPolylineElement).points.length - 1);
    return [end.x, end.y];
  }));
  expect(abeam).toHaveLength(2);
  for (const [i, point] of abeam.entries()) {
    expect(point[0]).toBeCloseTo(ends[i]![0]!);
    expect(point[1]).toBeCloseTo(ends[i]![1]!);
  }
  await expect(chart.getByRole("status")).toHaveCount(0);
  const original = await svg.innerHTML();
  await page.getByLabel("ETD JST", { exact: true }).fill("10:30");
  await expect(chart.getByRole("status")).toHaveText("再計算前の結果を表示しています。");
  expect(await svg.innerHTML()).toBe(original);
  await page.evaluate(() => { window.print = () => { document.body.dataset.printed = "true"; }; });
  await chart.getByRole("button", { name: "A5横で印刷" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed", "true");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".nav-log-table")).toBeHidden();
  await expect(chart.locator("button")).toBeHidden();
  await expect(chart.getByRole("status")).toBeVisible();
  await expect(chart).toContainText(saved.lastCalculation.project.name);
  await expect(chart).toContainText("ETD 2026-12-01 09:00 JST");
  await expect(chart.locator("footer")).toContainText("非公式・地上準備用");
  await expect(svg).toBeVisible();
  const print = await page.pdf({ preferCSSPageSize: true });
  const boxes = [...print.toString("latin1").matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
  expect(boxes).toHaveLength(1);
  expect(Math.round(Number(boxes[0]![1]) * 25.4 / 72)).toBe(210);
  expect(Math.round(Number(boxes[0]![2]) * 25.4 / 72)).toBe(148);
  await page.emulateMedia({ media: "screen" });
  await page.getByRole("button", { name: /NAV LOGを再計算$/ }).click();
  await expect(chart.getByRole("status")).toHaveCount(0);
  await expect(chart).toContainText("ETD 2026-12-01 10:30 JST");
});

test("#55 plots cumulative elapsed minutes accurately on the time-altitude profile with 0s and 60s deceleration", { tag: "@local-main" }, async ({ page }) => {
  const saved = calculatedRecord("inbound");
  await openCalculatedProject(page, saved);
  const lines = await page.locator(".time-altitude polyline").evaluateAll(elements =>
    elements.map(line => Array.from((line as SVGPolylineElement).points, p => ({ x: p.x, y: p.y }))));
  const sections = saved.lastCalculation.outcome.sections;
  expect(lines).toHaveLength(sections.length);
  const total = sections.at(-1).cumulative_ete_seconds.automatic_value;
  const scale = (lines.at(-1)!.at(-1)!.x - lines[0]![0]!.x) / total;
  const durations = lines.flatMap((line, i) => {
    if (sections[i].phase !== "DESCENT") return [];
    const end = line.at(-1)!;
    const level = line.find(p => p.y === end.y)!;
    return [Math.round((end.x - level.x) / scale)];
  });
  expect(durations).toEqual([0, 60]);
});
