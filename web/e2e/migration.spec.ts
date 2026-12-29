import { calculatedRecord } from "./helpers/calculatedProject";
import { openAccountCalculation } from "./helpers/accountCalculation";
import { openProjectMenu } from "./helpers/header";
import { enterImportWorkflow } from "./helpers/importWorkflow";
import { test, expect, type BrowserContext } from "@playwright/test";
import { backend, signInSyncAccount, waitForSyncAccount } from "./helpers/sync-auth";

const path = "/e2e/auth-harness/index.html?sync&migration";

async function openAnonymousDevice(context: BrowserContext) {
  await backend(context);
  await context.route("**/api/navmate-migration/**", route => route.continue());
  const fresh = await context.newPage();
  await fresh.goto(path);
  await enterImportWorkflow(fresh);
  return fresh;
}

test("first login migrates 200 Legacy Projects through Firestore and fresh device restores calculation", async ({ page, context, browser, request }) => {
  const subject = `migration-${crypto.randomUUID()}`;
  await backend(context);
  // Preserve the real migration API; only Google identity exchanges are synthetic.
  await context.route("**/api/navmate-migration/**", route => route.continue());
  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  let steps = 0;
  await context.route("**/api/navmate-migration/step", async route => {
    if (++steps === 1) await wait;
    await route.continue();
  });
  const [seed] = await Promise.all([
    request.post(`http://127.0.0.1:8186/fixture/seed?subject=${subject}&count=200`),
    page.goto(path),
  ]);
  expect(seed.ok()).toBeTruthy();
  const { projectId } = await seed.json();
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await page.evaluate(subject => (window as any).authTest.signIn(subject), subject);
  await expect(page.getByRole("status", { name: "NavMateへ引継ぎ中" })).toBeVisible();
  await expect(page.getByText("プロジェクトを引継ぎ・検証中 0 / 200 件")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "NavMateへ引継ぎ中 0%" })).toBeVisible();
  await expect(page.getByLabel("DATE", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).authTest.contexts.length)).toBe(1);
  release();
  const second = await browser.newContext();
  try {
    const [fresh] = await Promise.all([openAnonymousDevice(second), enterImportWorkflow(page)]);
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await expect(page.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1);
    await expect(page.locator("#saved-project option")).toHaveCount(201);
    expect(steps).toBe(9);
    await expect(fresh.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await fresh.evaluate(subject => (window as any).authTest.signIn(subject), subject);
    await expect(fresh.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1);
    await openProjectMenu(fresh);
    await fresh.locator("#saved-project").selectOption(projectId);
    await fresh.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
    await expect(fresh.locator(".nav-log-table")).toBeVisible();
    const restored = await fresh.evaluate(async projectId => {
      const id = (window as any).authTest.state().account.account_id;
      const records = await new Promise<any[]>((resolve, reject) => {
        const open = indexedDB.open(`autonavlog.projects.${id}`);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction("projects").objectStore("projects").getAll();
          read.onerror = () => { open.result.close(); reject(read.error); };
          read.onsuccess = () => { open.result.close(); resolve(read.result); };
        };
      });
      return {
        hasCalculation: Boolean(records.find(row => row.id === projectId)?.lastCalculation),
        containsOwner: JSON.stringify(records).includes("web_owner_id"),
      };
    }, projectId);
    expect(restored).toEqual({ hasCalculation: true, containsOwner: false });
  } finally { await second.close(); }
});

test("Legacy offline on first login allows account work and recovery preserves saved Projects", async ({ page, context, request }) => {
  const subject = `migration-${crypto.randomUUID()}`;
  const seed = await request.post(`http://127.0.0.1:8186/fixture/seed?subject=${subject}`);
  expect(seed.ok()).toBeTruthy();
  const { projectId } = await seed.json();
  await backend(context);
  let outage = true;
  const operations: string[] = [];
  await context.route("**/api/navmate-migration/**", async route => {
    operations.push(new URL(route.request().url()).pathname.split("/").pop()!);
    if (outage) await route.fulfill({ status: 530, contentType: "text/html", body: "Cloudflare 1033" });
    else await route.continue();
  });
  await page.goto(path);
  await signInSyncAccount(page, subject);
  await waitForSyncAccount(page, subject);
  await expect.poll(() => operations).toEqual(["status"]);
  await enterImportWorkflow(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  const marker = () => page.evaluate(() => localStorage.getItem(
    `autonavlog.migration.active.${(window as any).authTest.state().account.account_id}`));
  expect(await marker()).toBeNull();
  await openAccountCalculation(page, calculatedRecord("ftd-with-terrain"));
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Offline project");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const saved = page.locator("#saved-project option").filter({ hasText: "Offline project" });
  await expect(saved).toHaveCount(1);
  const id = await saved.getAttribute("value");
  const readSaved = () => page.evaluate(async id => {
    const rows = await (window as any).authTest.contexts.at(-1).repository.rows();
    const row = rows.find((r: any) => r.id === id);
    return row && { draft: row.draft, checkpoint: row.checkpoint, calculation: row.lastCalculation };
  }, id);
  await expect.poll(() => page.evaluate(async id => {
    const rows = await (window as any).authTest.contexts.at(-1).repository.rows();
    return rows.find((row: any) => row.id === id)?.sync?.dirty;
  }, id)).toBe(false);
  const original = await readSaved();
  expect(original.calculation).toBeTruthy();
  await page.reload();
  await waitForSyncAccount(page, subject);
  await expect(saved).toHaveCount(1);
  await openProjectMenu(page);
  await page.locator("#saved-project").selectOption(id!);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect(await marker()).toBeNull();
  const other = `migration-${crypto.randomUUID()}`;
  await page.evaluate(s => (window as any).authTest.signIn(s), other);
  await waitForSyncAccount(page, other);
  await enterImportWorkflow(page);
  await expect(saved).toHaveCount(0);
  await expect(page.locator(".nav-log-table")).toHaveCount(0);
  outage = false;
  await page.evaluate(s => (window as any).authTest.signIn(s), subject);
  await waitForSyncAccount(page, subject);
  await expect(page.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1);
  await expect(saved).toHaveCount(1);
  expect(await readSaved()).toEqual(original);
  expect(await marker()).toBe("1");
  expect(operations).toContain("step");
});

test("initial status distinguishes identity errors from timeout and offline transport", { tag: "@migration-errors" }, async ({ page, context }) => {
  await backend(context);
  const subject = `migration-${crypto.randomUUID()}`;
  let mode: "identity" | "timeout" | "offline" = "identity";
  let reads = 0;
  await context.route("**/api/navmate-migration/status", async route => {
    reads++;
    if (mode === "identity") await route.fulfill({ status: 401, json: { error: { message: "Google認証を確認できません。" } } });
    else if (mode === "offline") await route.abort("connectionrefused");
    // A stalled request must release the account context at its short deadline.
  });
  await page.goto("/e2e/auth-harness/index.html?migration");
  await signInSyncAccount(page, subject);
  await expect(page.getByRole("alert")).toHaveText("Google認証を確認できません。");
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toHaveCount(0);
  mode = "timeout";
  await page.getByRole("button", { name: "再試行", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).authTest.contexts.length),
    { timeout: 8000 }).toBe(2);
  await enterImportWorkflow(page);
  mode = "offline";
  await page.reload();
  await waitForSyncAccount(page, subject);
  await enterImportWorkflow(page);
  await expect.poll(() => reads).toBe(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith("autonavlog.migration.")))).toEqual([]);
});

test("activation failure never creates account Application; retry progresses automatically", { tag: "@migration-errors" }, async ({ page, context }) => {
  await backend(context);
  let fail = true, steps = 0;
  await context.route("**/api/navmate-migration/**", async route => {
    const operation = route.request().url().split("/").pop();
    if (operation === "step") {
      steps++;
      if (fail) { await route.fulfill({ status: 503, contentType: "text/html", body: "<h1>Upstream unavailable</h1>" }); return; }
    }
    await route.fulfill({ json: { state: operation === "status" ? "LINKED" : operation === "begin" ? "MIGRATING" : "NAVMATE_ACTIVE", completed: 0, total: 200, navmateUrl: "/" } });
  });
  await page.goto(path);
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).authTest.signIn("migration-retry"));
  await expect(page.getByRole("alert")).toContainText("接続を確認して再試行してください");
  expect(await page.evaluate(() => (window as any).authTest.contexts.length)).toBe(1);
  await expect(page.getByLabel("DATE", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toHaveCount(0);
  await context.route("**/api/navmate-migration/status", route => route.abort("connectionrefused"));
  await page.reload();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toHaveCount(0);
  await context.unroute("**/api/navmate-migration/status");
  fail = false;
  await page.getByRole("button", { name: "再試行", exact: true }).click();
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  expect(steps).toBe(2);
});

test("Legacy account UI locks then redirects during activation", async ({ page, context, request }) => {
  const subject = `migration-${crypto.randomUUID()}`;
  const seed = await request.post(`http://127.0.0.1:8186/fixture/seed?subject=${subject}`);
  expect(seed.ok()).toBeTruthy();
  const { projectId } = await seed.json();
  await context.route("**/api/**", async route => {
    // Vite hosts the actual Legacy entry; forward its relative API to the fixture.
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `http://127.0.0.1:8186${url.pathname}${url.search}`,
      headers: { ...route.request().headers(), "Cf-Access-Jwt-Assertion": subject } });
    await route.fulfill({ response });
  });
  await page.goto("http://127.0.0.1:5180/");
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await expect(page.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1);
  await openProjectMenu(page);
  await page.locator("#saved-project").selectOption(projectId);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
  await expect(page.getByRole("dialog", { name: /^アカウント(?:（|$)/ })).toBeVisible();
  await expect(page.getByText("紐付け済みです。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "アカウントを閉じる", exact: true }).click();
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const token = `${part({ alg: "none" })}.${part({ sub: `firebase-${subject}`, aud: "demo-autonavlog-sync", iss: "https://securetoken.google.com/demo-autonavlog-sync", iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } })}.`;
  const headers = { Authorization: `Bearer ${token}` };
  const begin = await request.post("http://127.0.0.1:8186/api/navmate-migration/begin", { headers });
  expect(begin.ok()).toBeTruthy();
  await expect(page.getByRole("status", { name: "NavMateへ引継ぎ中" })).toBeVisible();
  expect(await page.getByLabel("DATE", { exact: true }).evaluate(element => Boolean(element.closest("[inert]")))).toBe(true);
  for (let index = 0; index < 2; index++) {
    const result = await request.post("http://127.0.0.1:8186/api/navmate-migration/step", { headers });
    expect(result.ok()).toBeTruthy();
  }
  await expect(page).toHaveURL("http://127.0.0.1:5179/");
});


test("large Legacy record reaches a fresh browser with full calculation through compressed REST and SDK", async ({ page, context, browser, request }) => {
  const subject = `migration-${crypto.randomUUID()}`;
  const seed = await request.post(`http://127.0.0.1:8186/fixture/seed?subject=${subject}&large=true`);
  expect(seed.ok()).toBeTruthy();
  const { projectId } = await seed.json();
  await backend(context);
  await context.route("**/api/navmate-migration/**", route => route.continue());
  await page.goto(path);
  await enterImportWorkflow(page);
  await page.evaluate(subject => (window as any).authTest.signIn(subject), subject);
  const read = async (target: import("@playwright/test").Page) => target.evaluate(async projectId => {
    const id = (window as any).authTest.state().account.account_id;
    return new Promise<any>((resolve, reject) => {
      const open = indexedDB.open(`autonavlog.projects.${id}`);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, transaction = db.transaction("projects", "readonly");
        const request = transaction.objectStore("projects").get(projectId);
        request.onsuccess = () => { db.close(); resolve(request.result); };
      };
    });
  }, projectId);
  const second = await browser.newContext();
  try {
    const [fresh] = await Promise.all([
      openAnonymousDevice(second),
      expect(page.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1),
    ]);
    const original = await read(page);
    expect(original.draft.metadata.retained_test_data).toBe("完全な記録 🌤️".repeat(100_000));
    expect(original.lastCalculation).toBeTruthy();
    expect(Buffer.byteLength(JSON.stringify(original))).toBeGreaterThan(1_048_576);
    await fresh.evaluate(subject => (window as any).authTest.signIn(subject), subject);
    await expect(fresh.locator(`#saved-project option[value="${projectId}"]`)).toHaveCount(1);
    const restored = await read(fresh);
    expect(restored.draft).toEqual(original.draft);
    expect(restored.checkpoint).toEqual(original.checkpoint);
    expect(restored.lastCalculation).toEqual(original.lastCalculation);
  } finally { await second.close(); }
});
