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
  await expect(page.locator(".saved-project-control")).toBeVisible();
  await addRecord(page, record, database);
  await page.goto(path);
  await enterImportWorkflow(page);
  await openProjectMenu(page);
  await openRecord(page, record.id);
}

export async function openSeededProject(page: Page, record = calculatedRecord(), path = "/") {
  if (process.env.VITE_DEV_SHARED_PROJECTS === "1") return openCalculatedProject(page, record, path);
  const fresh = page.url() === "about:blank";
  if (fresh) {
    const setup = await page.addInitScript(({ name, record }) => {
      const create = IDBDatabase.prototype.createObjectStore;
      IDBDatabase.prototype.createObjectStore = function (storeName, options) {
        const store = create.call(this, storeName, options);
        if (this.name === name && storeName === "projects") {
          IDBDatabase.prototype.createObjectStore = create;
          (window as any).fixtureProjectKey = store.keyPath;
          store.add(record);
        }
        return store;
      };
    }, { name: artifactDatabase, record });
    try {
      await page.goto(path);
    } finally {
      await setup.dispose();
    }
  } else {
    await addRecord(page, record, artifactDatabase);
    await page.goto(path);
  }
  await enterImportWorkflow(page);
  if (fresh) expect(await page.evaluate(() => (window as any).fixtureProjectKey)).toBe("id");
  await openProjectMenu(page);
  await expect(page.locator(".saved-project-control")).toBeVisible();
  await openRecord(page, record.id);
}

async function addRecord(page: Page, record: ReturnType<typeof calculatedRecord>, database: string) {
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
}

async function openRecord(page: Page, id: string) {
  await page.locator(`[data-project-open="${id}"]`).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  const menu = page.getByRole("button", { name: "プロジェクトメニュー", exact: true });
  if (await menu.getAttribute("aria-expanded") === "true") await menu.click();
}
