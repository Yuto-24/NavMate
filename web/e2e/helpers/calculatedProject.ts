import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { artifactDatabase } from "./localArtifact";
import { openProjectMenu } from "./header";
import { enterImportWorkflow } from "./importWorkflow";

type Sample = "ftd-with-terrain" | "ftd" | "msm" | "msm-latest" | "visual-cp" | "inbound";

function runCalculation(...args: string[]) {
  const script = fileURLToPath(new URL("../../../tests/integration/recorded_calculation.py", import.meta.url));
  const venv = fileURLToPath(new URL("../../../.venv/bin/python", import.meta.url));
  const python = process.env.AUTONAVLOG_REFERENCE_PYTHON ?? (existsSync(venv) ? venv : "python3");
  return execFileSync(python, [script, ...args], { encoding: "utf8" });
}

export function calculatedRecord(mode: Sample = "ftd", format: "record" | "share" = "record") {
  return JSON.parse(runCalculation(mode, ...(format === "share" ? ["--share"] : [])));
}

const storageRecords: ReturnType<typeof calculatedRecord>[] = [];

export function storageFtdRecord() {
  if (!storageRecords.length) {
    const modes = ["ftd", "ftd", "ftd", "ftd"];
    const lines = runCalculation("--batch", ...modes).trimEnd().split("\n");
    expect(lines).toHaveLength(modes.length);
    storageRecords.push(...lines.map(line => JSON.parse(line)));
  }
  return storageRecords.pop();
}

export async function openCalculatedProject(page: Page, record = calculatedRecord(), path = "/", database = artifactDatabase) {
  await page.goto(path);
  await enterImportWorkflow(page);
  await openProjectMenu(page);
  await expect(page.getByLabel("保存済み", { exact: true })).toBeVisible();
  await page.evaluate(({ name, record }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("projects", "readwrite");
      tx.objectStore("projects").add(record);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  }), { name: database, record });
  await page.goto(path);
  await enterImportWorkflow(page);
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption(record.id);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const menu = page.getByRole("button", { name: "プロジェクトメニュー", exact: true });
  if (await menu.getAttribute("aria-expanded") === "true") await menu.click();
}
