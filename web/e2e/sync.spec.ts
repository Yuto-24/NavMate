import { calculatedRecord } from "./helpers/calculatedProject";
import { openProjectMenu } from "./helpers/header";
import { enterImportWorkflow } from "./helpers/importWorkflow";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { openAccountCalculation } from "./helpers/accountCalculation";
import { backend, signInSyncAccount, waitForSyncAccount } from "./helpers/sync-auth";
async function start(page: Page, subject: string) {
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await page.goto("/e2e/auth-harness/index.html?sync");
  await signInSyncAccount(page, subject);
  // Preserve the exact-account check across a reload after successful sign-in.
  await waitForSyncAccount(page, subject);
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();

}

async function state(page: Page) { return page.evaluate(() => (window as any).authTest.contexts.at(-1).sync.getState()); }
async function create(page: Page, name: string) {
  await openAccountCalculation(page, calculatedRecord("ftd-with-terrain"));
  const projectName = page.getByLabel("プロジェクト", { exact: true });
  await openProjectMenu(page);
  await projectName.click();
  await projectName.fill(name);
  await expect(projectName).toHaveValue(name);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator("#saved-project option").filter({ hasText: name })).toHaveCount(1);
}
async function open(page: Page, name: string) {
  await expect(page.locator("#saved-project option").filter({ hasText: name })).toHaveCount(1);
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption({ label: name });
  await page.getByRole("button", { name: "保存済みプロジェクトを開く" }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
}
async function isolateConflictEditsFromSea(page: Page) {
  // A FUEL edit can invalidate the NAV LOG and switch SEA back to the
  // pre-calculation geometry. Do not create extra writes in tests that arrange
  // exactly one conflicting edit per device.
  await page.evaluate(() => {
    const app = (window as any).authTest.contexts.at(-1);
    const seaPlan = app.seaPlan.bind(app);
    app.seaPlan = async () => ({ ...(await seaPlan()), intervals: [] });
  });
}

async function blockLocalDeletion(page: Page, accountId: string) {
  await page.evaluate(oldId => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(`autonavlog.projects.${oldId}`);
    request.onsuccess = () => {
      (window as any).blockedAccountDb = request.result;
      request.result.onversionchange = () => {};
      resolve();
    };
    request.onerror = () => reject(request.error);
  }), accountId);
}
test("real SDK: fresh device Last Calculation, offline edit, blocking conflict both, delete Undo and account separation", { tag: "@webkit-sync" }, async ({ browser, page, context }) => {
  await backend(context);
  const subject = `sync-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Sync route");
  const cutValues = await page.locator(".nav-leg-heading-row .nav-log-cut-cell").allTextContents();
  expect(cutValues.some(value => /^\d+$/.test(value))).toBe(true);
  const other = await browser.newContext({ viewport: page.viewportSize()! }); await backend(other); const ipad = await other.newPage();
  try {
    await start(ipad, subject); await open(ipad, "Sync route");
    // #465: another device restores straight-hold seconds through the real SDK.
    await expect(ipad.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(cutValues);
    await expect(ipad.getByLabel("FUEL gal", { exact: true })).toHaveValue("90");
    await isolateConflictEditsFromSea(page);
    await isolateConflictEditsFromSea(ipad);
    await other.setOffline(true);
    await ipad.getByLabel("FUEL gal", { exact: true }).fill("78");
    await expect.poll(async () => ipad.evaluate(async () => {
      const app = (window as any).authTest.contexts.at(-1); return (await app.refreshProjects()).project?.total_usable_fuel_gal;
    })).toBe(78);
    await page.getByLabel("FUEL gal", { exact: true }).fill("76");
    await expect.poll(async () => page.evaluate(async () => {
      const app = (window as any).authTest.contexts.at(-1);
      const rows = await app.repository.rows();
      const row = rows.find((row: any) => row.draft.name === "Sync route");
      return row?.draft.total_usable_fuel_gal === 76 && !row.sync.dirty;
    })).toBe(true);
    await other.setOffline(false);
    await expect(ipad.getByRole("dialog", { name: "他の端末の変更と競合しています" })).toBeVisible({ timeout: 90000 });
    await ipad.keyboard.press("Escape");
    await expect(ipad.getByRole("dialog")).toBeVisible();
    await ipad.getByRole("button", { name: "両方残す", exact: true }).click();
    await expect(ipad.getByRole("dialog")).not.toBeVisible();
    await expect.poll(async () => (await state(ipad)).conflicts.length).toBe(0);
    await expect.poll(() => ipad.locator("#saved-project option").count()).toBe(3);
    await expect(ipad.getByLabel("FUEL gal", { exact: true })).toHaveValue("78");
    await expect(ipad.locator(".nav-log-table")).not.toBeVisible(); // edited fingerprint is stale
    ipad.once("dialog", dialog => dialog.accept());
    await openProjectMenu(ipad);
    await ipad.getByRole("button", { name: "保存済みプロジェクトを削除" }).click();
    await expect(ipad.getByRole("button", { name: "元に戻す", exact: true })).toBeVisible();
    await ipad.getByRole("button", { name: "元に戻す", exact: true }).click();
    await expect.poll(() => ipad.locator("#saved-project option").count()).toBe(3);
    await ipad.evaluate(() => (window as any).authTest.signOut());
    await expect.poll(() => ipad.locator("#saved-project option").count()).toBe(1);
    await start(ipad, `other-${subject}`);
    await expect.poll(() => ipad.locator("#saved-project option").count()).toBe(1);
  } finally { await other.close(); }
});

if (process.env.VITE_PROJECT_SHARE_EMULATOR === "1") {
  test("#320 account deletion attempts share purge after DELETING confirmation and completes despite HTTP 503", async ({ page, context, request }) => {
    await backend(context);
    const subject = `purge-${crypto.randomUUID()}`;
    await start(page, subject);
    const account = await page.evaluate(() => (window as any).authTest.state().account.account_id);
    const lifecycle = async () => {
      const response = await request.get(
        `http://127.0.0.1:8088/v1/projects/demo-autonavlog-sync/databases/(default)/documents/googleAccounts/${subject}`,
        { headers: { Authorization: "Bearer owner" } },
      );
      const { fields } = await response.json();
      return { account: fields.accountId.stringValue, state: fields.state.stringValue };
    };
    const attempts: unknown[] = [];
    await page.route("**/project-share", async route => {
      attempts.push({ body: route.request().postDataJSON(), lifecycle: await lifecycle() });
      await route.fulfill({ status: 503, json: {} });
    });
    const commit = /documents:commit\?/;
    await page.route(commit, route => route.fulfill({
      status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "DELETING" } },
    }));
    const remove = () => page.evaluate(() => (window as any).authTest.deleteAccount());
    await expect(remove()).rejects.toThrow();
    expect(await lifecycle()).toEqual({ account, state: "ACTIVE" });
    expect(attempts).toEqual([]);
    await page.unroute(commit);

    await remove();
    expect(attempts).toEqual([{ body: { action: "purge", account }, lifecycle: { account, state: "DELETING" } }]);
    expect(await lifecycle()).toEqual({ account, state: "DELETED" });
    expect(await page.evaluate(() => (window as any).authTest.currentUser())).toBeNull();
  });
}

test("account deletion drains Remote and Local, closes an offline device, and re-registers with a new owner", async ({ browser, page, context }) => {
  // CI trace reaches the last re-registration reload at the old 180 s limit.
  test.setTimeout(240_000);
  await backend(context);
  const subject = `delete-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Old route");
  const oldId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
  await expect.poll(async () => page.evaluate(async () => {
    const rows = await (window as any).authTest.contexts.at(-1).repository.rows();
    return rows.some((row: any) => row.draft.name === "Old route" && !row.sync.dirty);
  })).toBe(true);
  const staleContext = await browser.newContext(); await backend(staleContext);
  const stalePage = await staleContext.newPage();
  const otherContext = await browser.newContext(); await backend(otherContext);
  const otherPage = await otherContext.newPage();
  try {
    await start(stalePage, subject); await open(stalePage, "Old route");
    await staleContext.setOffline(true);
    await start(otherPage, `other-${subject}`); await create(otherPage, "Other route");
    await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
    await page.getByRole("button", { name: "アカウントを削除", exact: true }).click();
    await blockLocalDeletion(page, oldId);
    await blockLocalDeletion(stalePage, oldId);
    await page.getByRole("button", { name: "NavMateアカウントを削除する", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).authTest.state().deletionPending)).toBe(true);
    await expect(page.getByRole("alert").filter({ hasText: "削除が途中" })).toBeVisible();
    expect(await page.evaluate(subject => localStorage.getItem(`autonavlog.account.current.${subject}`), subject)).toBe(`retired:${oldId}`);
    await expect(stalePage.locator("#saved-project option").filter({ hasText: "Old route" })).toHaveCount(1);
    await staleContext.setOffline(false);
    await expect(stalePage.getByRole("alert").filter({ hasText: "削除が途中" })).toBeVisible();
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.state().account)).toBeNull();
    await expect(stalePage.locator("#saved-project option").filter({ hasText: "Old route" })).toHaveCount(0);
    expect(await stalePage.evaluate(subject => localStorage.getItem(`autonavlog.account.current.${subject}`)?.startsWith("retired:"), subject)).toBe(true);
    await stalePage.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
    await expect(stalePage.getByRole("button", { name: "削除を再試行", exact: true })).toBeVisible();
    await stalePage.getByRole("button", { name: "削除を再試行", exact: true }).click();
    await expect(stalePage.getByRole("alert").filter({ hasText: "端末内のデータを削除できませんでした" })).toBeVisible();
    await stalePage.getByRole("button", { name: "アカウントを閉じる" }).click();
    await stalePage.evaluate(() => { (window as any).blockedAccountDb.close(); });
    await page.evaluate(() => { (window as any).blockedAccountDb.close(); });
    await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
    await page.getByRole("button", { name: "削除を再試行", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "NavMateアカウントを削除しました" }).first()).toBeVisible();
    expect(await page.evaluate(() => (window as any).authTest.state().notice)).toBe("NavMateアカウントを削除しました。");
    await stalePage.evaluate(() => (window as any).authTest.refresh());
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.currentUser())).toBeNull();
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.state().notice)).toBe("このNavMateアカウントは削除されました。");
    await expect.poll(async () => stalePage.evaluate(oldId => indexedDB.databases().then(rows => rows.some(row => row.name === `autonavlog.projects.${oldId}`)), oldId)).toBe(false);
    expect(await page.evaluate(oldId => indexedDB.databases().then(rows => rows.some(row => row.name === `autonavlog.projects.${oldId}`)), oldId)).toBe(false);
    await expect(otherPage.locator("#saved-project option").filter({ hasText: "Other route" })).toHaveCount(1);
    const rejectRegistration = /documents:commit\?/;
    await context.route(rejectRegistration, async route => {
      const writes = route.request().postDataJSON()?.writes ?? [];
      if (writes.some((write: { update?: { fields?: { state?: { stringValue?: string } } } }) =>
        write.update?.fields?.state?.stringValue === "ACTIVE")) {
        await route.fulfill({ status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "injected registration failure" } } });
      } else await route.continue();
    });
    await page.evaluate(([subject, oldId]) => (window as any).authTest.register(subject, oldId), [subject, oldId]);
    expect(await page.evaluate(() => (window as any).authTest.state().account)).toBeNull();
    await context.unroute(rejectRegistration);
    await page.evaluate(subject => (window as any).authTest.register(subject), subject);
    await expect.poll(() => page.evaluate(() => (window as any).authTest.state().account?.account_id)).not.toBeNull();
    const newId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
    expect(newId).not.toBe(oldId);
    await expect(page.locator("#saved-project option").filter({ hasText: "Old route" })).toHaveCount(0);
    await create(page, "New route");
    await expect.poll(async () => page.evaluate(async () => {
      const rows = await (window as any).authTest.contexts.at(-1).repository.rows();
      return rows.some((row: any) => row.draft.name === "New route" && !row.sync.dirty);
    })).toBe(true);
    await stalePage.evaluate(() => (window as any).authTest.refresh());
    expect(await stalePage.evaluate(() => (window as any).authTest.state().account)).toBeNull();
    await stalePage.reload();
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest?.currentUser())).toBeNull();
    await stalePage.evaluate(subject => (window as any).authTest.register(subject), subject);
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.state().account?.account_id)).toBe(newId);
    await expect(stalePage.locator("#saved-project option").filter({ hasText: "New route" })).toHaveCount(1);
    await stalePage.reload();
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest?.state().account?.account_id)).toBe(newId);
  } finally { await staleContext.close(); await otherContext.close(); }
});

test("offline account deletion is rejected without a Local-only deletion queue", async ({ page, context }) => {
  await backend(context);
  const subject = `offline-delete-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Keep route");
  const oldId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
  await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
  await context.setOffline(true);
  await expect(page.getByRole("button", { name: "アカウントを削除", exact: true })).toBeDisabled();
  await expect(page.getByText("オフラインのためアカウントを削除できません。", { exact: true })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "アカウントを削除", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "アカウントを削除", exact: true }).click();
  await context.setOffline(true);
  await expect(page.getByRole("button", { name: "NavMateアカウントを削除する", exact: true })).toBeDisabled();
  await expect(page.getByText("オフラインのためアカウントを削除できません。", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).authTest.deleteAccount().catch((error: Error) => error.message)))
    .toContain("オンライン接続と再認証");
  expect(await page.evaluate(() => (window as any).authTest.state().account?.account_id)).toBe(oldId);
  await expect(page.locator("#saved-project option").filter({ hasText: "Keep route" })).toHaveCount(1);
  expect(await page.evaluate(oldId => indexedDB.databases().then(rows => rows.some(row => row.name === `autonavlog.projects.${oldId}`)), oldId)).toBe(true);
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "NavMateアカウントを削除する", exact: true })).toBeEnabled();
  await expect(page.getByText("オフラインのためアカウントを削除できません。", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await page.getByRole("button", { name: "アカウントを閉じる" }).click();
  await page.evaluate(() => (window as any).authTest.refresh());
  expect(await page.evaluate(() => (window as any).authTest.state().account?.account_id)).toBe(oldId);
});

test("anonymous Latest collision is durable and blocks editing until named save", async ({ page, context }) => {
  await backend(context);
  const subject = `import-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Account saved");
  // Start an autosave-only Account Latest from the same known valid Project.
  await page.evaluate(async () => {
    const app = (window as any).authTest.contexts.at(-1);
    const listing = await app.repository.list();
    const existing = await app.repository.read(listing.projects.find((r: any) => r.kind === "SAVED").id);
    const id = crypto.randomUUID();
    const copy = await app.repository.cleanCalculation(existing, id);
    copy.checkpoint = null; copy.token = crypto.randomUUID();
    await app.repository.write(copy, null, true);
  });
  await page.evaluate(() => (window as any).authTest.signOut());
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await create(page, "Anonymous saved");
  await page.evaluate(async () => {
    const app = (window as any).authTest.contexts.at(-1);
    const listing = await app.repository.list(), value = await app.repository.read(listing.projects[0].id);
    value.checkpoint = null;
    await app.repository.write(value, value.token, true);
  });
  await page.evaluate(subject => (window as any).authTest.signIn(subject), subject);
  const modal = page.getByRole("dialog", { name: "端末内の作業に名前を付けて保存しますか？" });
  await expect(modal).toBeVisible();
  await page.reload(); await expect(modal).toBeVisible();
  await page.keyboard.press("Escape"); await expect(modal).toBeVisible();
  await modal.getByLabel("プロジェクト名", { exact: true }).fill("Imported work");
  await modal.getByRole("button", { name: "名前を付けて保存", exact: true }).click();
  await expect(modal).not.toBeVisible();
  await expect(page.locator("#saved-project option").filter({ hasText: "Imported work" })).toHaveCount(1);
  await expect(page.locator("#saved-project option").filter({ hasText: "自動保存" })).toHaveCount(1);
});

test("New rejects a delayed sync-resolution continuation in the retained runtime", async ({ browser, page, context }) => {
  await backend(context);
  const subject = `new-work-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Reset race");
  const other = await browser.newContext(); await backend(other);
  const second = await other.newPage();
  try {
    await start(second, subject); await open(second, "Reset race");
    await isolateConflictEditsFromSea(page);
    await isolateConflictEditsFromSea(second);
    await other.setOffline(true);
    await second.getByLabel("FUEL gal", { exact: true }).fill("78");
    await expect.poll(() => second.evaluate(async () =>
      (await (window as any).authTest.contexts.at(-1).refreshProjects()).project?.total_usable_fuel_gal)).toBe(78);
    await page.getByLabel("FUEL gal", { exact: true }).fill("76");
    await expect.poll(() => page.evaluate(async () => {
      const rows = await (window as any).authTest.contexts.at(-1).repository.rows();
      return rows.some((row: any) => row.draft.total_usable_fuel_gal === 76 && !row.sync.dirty);
    })).toBe(true);
    await other.setOffline(false);
    await expect(second.getByRole("dialog", { name: "他の端末の変更と競合しています" })).toBeVisible();
    await second.evaluate(() => {
      const app = (window as any).authTest.contexts.at(-1);
      const resolve = app.sync.resolve.bind(app.sync);
      const refresh = app.refreshProjects.bind(app);
      let hold = false;
      const releases: (() => void)[] = [];
      app.sync.resolve = async (...args: any[]) => { const id = await resolve(...args); hold = true; return id; };
      app.refreshProjects = async () => {
        const result = await refresh();
        if (hold) {
          await new Promise<void>(release => {
            releases.push(release);
            (window as any).releaseResolvedRefresh = () => {
              hold = false;
              for (const pending of releases) pending();
            };
          });
        }
        return result;
      };
    });
    await second.getByRole("button", { name: "両方残す", exact: true }).click();
    await expect.poll(() => second.evaluate(() => typeof (window as any).releaseResolvedRefresh)).toBe("function");
    second.once("dialog", dialog => dialog.accept());
    await second.getByRole("button", { name: "新規", exact: true }).click();
    await expect(second.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await second.evaluate(() => (window as any).releaseResolvedRefresh());
    const blank = await second.evaluate(async () => (window as any).authTest.contexts.at(-1).refreshProjects());
    expect(blank.project).toBeNull();
    expect(blank.outcome).toBeNull();
    await expect(second.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await expect(second.locator("#saved-project option")).toHaveCount(3);
  } finally { await other.close(); }
});

for (const failure of ["none", "logout", "purge", "successor-deleting"] as const) test(`#181 successor before stale-device reconnect requires explicit login: ${failure}`, async ({ browser, page, context }) => {
  await backend(context);
  const subject = `successor-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Retired route");
  const oldId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
  const staleContext = await browser.newContext(); await backend(staleContext);
  const stalePage = await staleContext.newPage();
  try {
    await start(stalePage, subject); await open(stalePage, "Retired route");
    await staleContext.setOffline(true);
    await page.evaluate(() => (window as any).authTest.deleteAccount());
    await page.evaluate(subject => (window as any).authTest.register(subject), subject);
    await expect.poll(() => page.evaluate(() => (window as any).authTest.state().account?.account_id)).toMatch(/^account_v2_/);
    const newId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
    if (failure === "successor-deleting") {
      await blockLocalDeletion(page, newId);
      await page.evaluate(() => (window as any).authTest.deleteAccount().catch(() => undefined));
      expect(await page.evaluate(() => (window as any).authTest.state().deletionPending)).toBe(true);
    }
    // Persist the injected SDK storage failure across navigation, exercising the
    // retired-generation marker independently of the provider's in-memory guard.
    if (failure === "logout") await staleContext.addInitScript(() => {
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (key) {
        if (key.startsWith("firebase:authUser:")) throw new DOMException("denied", "SecurityError");
        remove.call(this, key);
      };
      (window as any).restoreStorage = () => { Storage.prototype.removeItem = remove; };
    });
    if (failure === "purge") await staleContext.addInitScript(oldId => {
      const request = indexedDB.open(`autonavlog.projects.${oldId}`);
      request.onsuccess = () => { (window as any).blockedAccountDb = request.result; };
    }, oldId);
    // Reload while the transport is online; startup sees the successor directly.
    // Prevent the online event from doing the check before the injected failure.
    await stalePage.goto("about:blank");
    await staleContext.setOffline(false);
    await stalePage.goto("/e2e/auth-harness/index.html?sync");
    if (failure === "logout") {
      await expect.poll(() => stalePage.evaluate(() => (window as any).authTest?.state().signOutPending)).toBe(true);
      await expect(stalePage.getByRole("alert").filter({ hasText: "ログアウト状態を保存できませんでした" })).toBeVisible();
      await stalePage.evaluate(() => (window as any).authTest.refresh());
      expect(await stalePage.evaluate(() => (window as any).authTest.state().account)).toBeNull();
      await stalePage.reload();
      await expect.poll(() => stalePage.evaluate(() => (window as any).authTest?.state().signOutPending)).toBe(true);
      await stalePage.evaluate(() => (window as any).restoreStorage());
      await stalePage.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
      await stalePage.getByRole("button", { name: "ログアウトを再試行", exact: true }).click();
    } else {
      const notice = failure === "purge" ? "端末内のデータを削除できませんでした。別のタブを閉じてからGoogleでログインし、旧アカウントのデータ削除を再試行してください。" : "このNavMateアカウントは削除されました。";
      await expect(stalePage.getByRole("alert").filter({ hasText: notice })).toBeVisible();
      if (failure === "purge") await stalePage.evaluate(() => { (window as any).blockedAccountDb.close(); });
    }
    await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.currentUser())).toBeNull();
    expect(await stalePage.evaluate(() => (window as any).authTest.state().account)).toBeNull();
    expect(await stalePage.evaluate(subject => localStorage.getItem(`autonavlog.account.current.${subject}`), subject)).toBe(`retired:${oldId}`);
    await expect.poll(() => stalePage.evaluate(oldId => indexedDB.databases().then(rows => rows.some(row => row.name === `autonavlog.projects.${oldId}`)), oldId)).toBe(false);
    await stalePage.evaluate(subject => (window as any).authTest.register(subject), subject);
    if (failure === "successor-deleting") {
      await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.state().deletionPending)).toBe(true);
      expect(await stalePage.evaluate(subject => localStorage.getItem(`autonavlog.account.current.${subject}`), subject)).toBe(`retired:${newId}`);
      await page.evaluate(() => { (window as any).blockedAccountDb.close(); });
      await stalePage.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
      await stalePage.getByRole("button", { name: "削除を再試行", exact: true }).click();
      await expect(stalePage.getByRole("dialog", { name: "アカウント", exact: true }).getByText("NavMateアカウントを削除しました。", { exact: true }))
        .toHaveText("NavMateアカウントを削除しました。");
      expect(await stalePage.evaluate(() => (window as any).authTest.currentUser())).toBeNull();
    } else {
      await expect.poll(() => stalePage.evaluate(() => (window as any).authTest.state().account?.account_id)).toBe(newId);
    }
    await expect(stalePage.locator("#saved-project option").filter({ hasText: "Retired route" })).toHaveCount(0);
  } finally { await staleContext.close(); }
});

test("#181 expired deletion preflight retains Remote and Local data without scheduling deletion", async ({ page, context }) => {
  const service = await backend(context);
  const subject = `expired-delete-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Keep expired route");
  const oldId = await page.evaluate(() => (window as any).authTest.state().account.account_id);
  service.failure = "TOKEN_EXPIRED";
  expect(await page.evaluate(() => (window as any).authTest.deleteAccount().catch((error: Error) => error.message)))
    .toContain("オンライン接続と再認証");
  expect(await page.evaluate(() => (window as any).authTest.state().deletionPending)).not.toBe(true);
  expect(await page.evaluate(oldId => indexedDB.databases().then(rows => rows.some(row => row.name === `autonavlog.projects.${oldId}`)), oldId)).toBe(true);
  service.failure = "";
  await page.evaluate(subject => (window as any).authTest.register(subject), subject);
  await expect.poll(() => page.evaluate(() => (window as any).authTest.state().account?.account_id)).toBe(oldId);
  await expect(page.locator("#saved-project option").filter({ hasText: "Keep expired route" })).toHaveCount(1);
});


test("#465 legacy CUT payload is rederived after real SDK sync", async ({ browser, page, context }) => {
  await backend(context);
  const subject = `cut-legacy-${crypto.randomUUID()}`;
  await start(page, subject); await create(page, "Legacy CUT route");
  const expected = await page.locator(".nav-leg-heading-row .nav-log-cut-cell").allTextContents();
  expect(expected.some(value => /^\d+$/.test(value))).toBe(true);
  await expect.poll(() => page.evaluate(async () => {
    const remote = (window as any).authTest.contexts.at(-1).sync.remote;
    return remote ? (await remote.list()).some((value: any) => value.record.draft.name === "Legacy CUT route") : false;
  })).toBe(true);
  // Emulate a pre-fix writer at the transport boundary, using the real SDK and Rules.
  await page.evaluate(async () => {
    const remote = (window as any).authTest.contexts.at(-1).sync.remote;
    const old = (await remote.list()).find((value: any) => value.record.draft.name === "Legacy CUT route");
    const next = structuredClone(old);
    next.version = crypto.randomUUID(); next.revision++;
    for (const row of next.record.lastCalculation.outcome.display_rows) row.thirty_degree_cut_seconds = 999;
    const result = await remote.commit([{ expectedVersion: old.version, value: next }]);
    if (!result.committed) throw Error("Legacy fixture commit failed");
  });
  const other = await browser.newContext();
  try {
    await backend(other);
    const second = await other.newPage();
    await start(second, subject); await open(second, "Legacy CUT route");
    await expect(second.locator(".nav-leg-heading-row .nav-log-cut-cell")).toHaveText(expected);
    expect(await second.locator(".nav-log-cut-cell").allTextContents()).not.toContain("999");
  } finally { await other.close(); }
});

test("#379 W&B settings: shared aircraft, instructor and baggage, private students and update conflict", async ({ page, context, browser }) => {
  await backend(context);
  const other = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const second = await other.newPage();
  const wb = (target: Page) => target.getByRole("dialog", { name: "W&B設定" });
  async function openSettings(target: Page) {
    await target.getByRole("button", { name: /^その他/ }).click();
    await target.getByRole("button", { name: "W&B設定", exact: true }).click();
    await expect(wb(target)).toBeVisible();
  }
  const tab = (target: Page, name: string) => wb(target).getByRole("radio", { name, exact: true }).check();
  const field = (target: Page, name: string) => wb(target).getByLabel(name, { exact: true });
  const click = (target: Page, name: string) => wb(target).getByRole("button", { name, exact: true }).click();
  const review = (target: Page, name = "変更内容の確認") => wb(target).getByRole("group", { name });
  const record = (target: Page, name: string) => wb(target).getByRole("listitem")
    .filter({ has: target.getByText(name, { exact: true }) }).getByRole("button");
  async function expectList(target: Page) {
    await expect(wb(target).getByRole("button", { name: "追加", exact: true })).toBeVisible();
    await expect(wb(target).locator("form, input:not([type=radio]), select")).toHaveCount(0);
    await expect(wb(target).getByRole("button", { name: /^(変更|この.+を削除)$/ })).toHaveCount(0);
  }
  async function edit(target: Page, label: string) {
    const remove = wb(target).getByRole("button", { name: "この" + label + "を削除" });
    await expect(remove).toHaveCount(0);
    await click(target, "変更");
    await expect(remove).toBeVisible();
  }
  const deleted = (target: Page) => wb(target).getByRole("button", { name: /^削除済み（/ });
  async function expectRestored(target: Page, row: Locator) {
    await expect(wb(target).getByRole("status")).toContainText("復元しました");
    await expectList(target);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport({ ratio: 1 });
  }
  async function expectTabWrap(first: Locator, last: Locator) {
    await last.press("Tab");
    await expect.soft(first).toBeFocused({ timeout: 1000 });
    await first.press("Shift+Tab");
    await expect.soft(last).toBeFocused({ timeout: 1000 });
  }
  async function submit(target: Page, name = "保存") {
    await click(target, name + "内容を確認");
    await expect(review(target)).toBeVisible();
    await click(target, "この内容で" + name);
    await expect(wb(target).getByRole("status")).toContainText("しました");
  }
  const registration = "TEST-" + crypto.randomUUID().toUpperCase();
  const instructor = "教官-" + crypto.randomUUID();
  try {
    await backend(other);
    await page.goto("/e2e/auth-harness/index.html?sync");
    await expect(page.getByRole("button", { name: /^アカウント（未ログイン/ })).toBeVisible();
    await expect(page.locator("#header-more-panel")).not.toContainText("W&B設定");
    const subject = crypto.randomUUID();
    await signInSyncAccount(page, subject);
    await waitForSyncAccount(page, subject);
    await expect(page.getByRole("button", { name: /^アカウント（.*でログイン中/ })).toBeVisible();
    const listen = "**/google.firestore.v1.Firestore/Listen/**";
    let resume!: () => void;
    const loading = new Promise<void>(resolve => { resume = resolve; });
    await page.route(listen, async route => { await loading; await route.continue(); });
    const reload = wb(page).getByRole("button", { name: "W&B設定を再読込" });
    const studentTab = wb(page).getByRole("radio", { name: "学生" });
    const aircraftTab = wb(page).getByRole("radio", { name: "機体" });
    try {
      await openSettings(page);
      await expect(reload).toBeDisabled();
      await expect(wb(page).locator('[role="radiogroup"] label')).toHaveText(["学生", "教官", "機体", "手荷物"]);
      await expect(studentTab).toBeChecked();
      await expectTabWrap(wb(page).getByRole("button", { name: "W&B設定を閉じる" }), studentTab);
    } finally {
      resume();
    }
    await expect(reload).toBeEnabled();
    await page.unroute(listen);
    await tab(page, "機体");
    await expect(reload).toBeEnabled();
    await expectList(page);
    await click(page, "追加");
    await field(page, "機体登録記号").fill(registration);
    await field(page, "自重 (lb)").fill("2000");
    await field(page, "Moment ÷ 1000").fill("280");
    await expect(wb(page)).not.toContainText("算出 Arm (in)");
    await expect(wb(page).locator("form input")).toHaveCount(3);
    page.once("dialog", dialog => dialog.dismiss());
    await wb(page).getByRole("radio", { name: "教官" }).click();
    await expect(aircraftTab).toBeChecked();
    await expect(aircraftTab).toBeFocused();
    await expect(field(page, "機体登録記号")).toHaveValue(registration);
    await click(page, "追加内容を確認");
    await expect(review(page)).toContainText(registration);
    await expect(review(page).locator("dt")).toHaveText(["自重", "Moment ÷ 1000"]);
    await click(page, "入力に戻る");
    await expect(field(page, "機体登録記号")).toHaveValue(registration);
    await submit(page, "追加");
    await expectList(page);
    await expect(record(page, registration)).toBeFocused();
    const frame = await wb(page).evaluateHandle(dialog => {
      const tabs = dialog.querySelector('[role="radiogroup"]')!;
      const bounds = () => [dialog.offsetHeight, tabs.getBoundingClientRect().top].join(",");
      const positions = new Set([bounds()]);
      const observer = new MutationObserver(() => positions.add(bounds()));
      observer.observe(dialog, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        return dialog.isConnected && tabs.isConnected && positions.size === 1;
      };
    });
    await tab(page, "教官");
    await expectList(page);
    expect(await frame.evaluate(stable => stable())).toBe(true);
    await frame.dispose();
    await click(page, "追加");
    await field(page, "氏名").fill(instructor);
    await field(page, "体重 (lb)").fill("150");
    await submit(page, "追加");
    await expectList(page);
    await expect(record(page, instructor)).toBeFocused();
    await tab(page, "手荷物");
    const fixed = field(page, "全機共通の固定分 (lb)");
    await fixed.fill(await fixed.inputValue() === "18" ? "19" : "18");
    await field(page, "搭乗者1人あたり (lb)").fill("3.25");
    await submit(page);
    await tab(page, "学生");
    await expectList(page);
    await click(page, "追加");
    await field(page, "氏名").fill("TEST-PRIVATE");
    await field(page, "体重 (lb)").fill("135");
    await submit(page, "追加");
    await expect(record(page, "TEST-PRIVATE")).toBeFocused();
    await click(page, "追加");
    await field(page, "氏名").fill("TEST-PEER");
    await field(page, "体重 (lb)").fill("145");
    await submit(page, "追加");
    await expectList(page);
    await record(page, "TEST-PEER").click();
    await click(page, "変更");
    await field(page, "体重 (lb)").fill("146");
    await submit(page);
    await tab(page, "機体");
    await record(page, registration).click();
    await edit(page, "機体");

    await second.goto("/e2e/auth-harness/index.html?sync");
    const otherSubject = crypto.randomUUID();
    await signInSyncAccount(second, otherSubject);
    await waitForSyncAccount(second, otherSubject);
    await expect(second.getByRole("button", { name: /^アカウント（.*でログイン中/ })).toBeVisible();
    await openSettings(second);
    await tab(second, "機体");
    await record(second, registration).click();
    await edit(second, "機体");
    await expect(field(second, "自重 (lb)")).toHaveValue("2000");
    await expect(field(second, "Moment ÷ 1000")).toHaveValue("280");
    await expect(wb(second).locator("form input")).toHaveCount(2);
    await field(second, "自重 (lb)").fill("2000.0");
    await click(second, "保存内容を確認");
    await expect(review(second)).toContainText("変更なし");
    await expect(review(second).getByRole("button", { name: "この内容で保存" })).toBeDisabled();
    await click(second, "入力に戻る");
    await field(second, "自重 (lb)").fill("2050");
    await expect(wb(second).getByRole("button", { name: "この機体を削除" })).toBeDisabled();
    await submit(second);
    await field(page, "自重 (lb)").fill("2025");
    await click(page, "保存内容を確認");
    await expect(review(page)).toContainText("2000 lb → 2025 lb");
    await expect(review(page)).not.toContainText("Moment");
    await click(page, "この内容で保存");
    await expect(wb(page).getByRole("alert")).toContainText("更新または削除されました");
    await expect(field(page, "自重 (lb)")).toBeDisabled();
    await expectTabWrap(reload, wb(page).getByRole("button", { name: "最新を再読込" }));
    await expect(field(page, "自重 (lb)")).toHaveValue("2025");
    page.once("dialog", dialog => dialog.accept());
    await wb(page).getByText("最新を再読込").click();
    await expect(wb(page).getByText("2050 lb", { exact: true })).toBeVisible();
    await edit(second, "機体");
    await expect(wb(second).locator("form input")).toHaveCount(2);
    await field(second, "自重 (lb)").focus();
    await wb(second).getByRole("button", { name: "この機体を削除" }).evaluate(button => (button as HTMLButtonElement).click());
    await expect(review(second, "削除の確認")).toContainText(registration);
    await expect(review(second, "削除の確認")).toContainText("復元できます");
    await click(second, "キャンセル");
    await expect(wb(second).getByRole("button", { name: "この機体を削除" })).toBeFocused();
    await click(second, "この機体を削除");
    await click(second, "削除する");
    await expect(wb(second).getByRole("status")).toContainText("削除しました");
    await click(page, "W&B設定を再読込");
    await expect(reload).toBeEnabled();
    await expect(record(page, registration)).toHaveCount(0);
    await expect(wb(page).getByRole("button", { name: "全履歴" })).toHaveCount(0);
    const aircraftSummary = wb(page).getByText("変更履歴（新しい順）", { exact: true });
    await aircraftSummary.click();
    const aircraftLog = wb(page).locator(".wb-history").filter({ hasText: registration });
    await expect(aircraftLog.locator(".wb-history-heading strong")).toHaveText(["削除", "更新", "追加"]);
    await expect(wb(page)).not.toContainText(instructor);
    await expect(wb(page)).not.toContainText("TEST-PRIVATE");
    await aircraftSummary.click();
    await expect(aircraftSummary).toBeFocused();
    await deleted(page).click();
    await record(page, registration).click();
    await click(page, "復元");
    await expect(review(page, "復元の確認")).toContainText("2050 lb");
    await click(page, "キャンセル");
    await expect(wb(page).getByRole("button", { name: "復元", exact: true })).toBeFocused();
    await deleted(second).click();
    await record(second, registration).click();
    await click(second, "復元");
    await click(page, "復元");
    await click(page, "復元する");
    await expectRestored(page, record(page, registration));
    await record(page, registration).click();
    await expect(wb(page).getByText("2050 lb", { exact: true })).toBeVisible();
    await wb(page).getByText("変更履歴（新しい順）", { exact: true }).click();
    const changes = wb(page).locator(".wb-history");
    await expect(changes.locator("time")).toHaveCount(4);
    await expect(changes.locator(".wb-history-heading strong")).toHaveText(["復元", "削除", "更新", "追加"]);
    await expect(changes.nth(2)).toContainText("2000 lb → 2050 lb");
    await expect(changes.filter({ hasText: "Moment" })).toHaveCount(0);
    await click(second, "復元する");
    await expect(wb(second).getByRole("alert")).toContainText("更新または削除されました");
    await expect(wb(second).locator(".wb-detail")).toContainText(registration);
    await click(second, "最新を再読込");
    await click(second, "登録済みに戻る");
    await expect(record(second, registration)).toContainText("2050 lb");
    await tab(second, "教官");
    await expectList(second);
    const teacher = record(second, instructor);
    await expect(teacher).toContainText("150 lb");
    await teacher.click();
    await edit(second, "教官");
    await field(second, "体重 (lb)").fill("151");
    await submit(second);
    await edit(second, "教官");
    await click(second, "この教官を削除");
    await expect(review(second, "削除の確認")).toContainText(instructor);
    await click(second, "キャンセル");
    await click(second, "この教官を削除");
    await click(second, "削除する");
    await expect(wb(second).getByRole("status")).toContainText("削除しました");
    await expect(teacher).toHaveCount(0);
    await deleted(second).click();
    await teacher.click();
    await click(second, "復元");
    await click(second, "復元する");
    await expectRestored(second, teacher);
    await teacher.click();
    await wb(second).getByText("変更履歴（新しい順）", { exact: true }).click();
    await expect(wb(second).locator(".wb-history-heading strong")).toHaveText(["復元", "削除", "更新", "追加"]);
    await click(second, "一覧へ戻る");
    await expect(teacher).toContainText("151 lb");
    await expect(wb(second).getByRole("button", { name: "全履歴" })).toHaveCount(0);
    const instructorSummary = wb(second).locator(".wb-records + details summary");
    await expect(instructorSummary).toHaveText("変更履歴（新しい順）");
    await instructorSummary.click();
    const instructorLog = wb(second).locator(".wb-history").filter({ hasText: instructor });
    await expect(instructorLog.locator(".wb-history-heading strong")).toHaveText(["復元", "削除", "更新", "追加"]);
    await expect(wb(second)).not.toContainText(registration);
    await expect(wb(second)).not.toContainText("TEST-PEER");
    await tab(second, "手荷物");
    await expect(field(second, "搭乗者1人あたり (lb)")).toHaveValue("3.25");
    await wb(second).getByText("変更履歴（新しい順）", { exact: true }).click();
    await expect(wb(second).locator(".wb-history").first()).toBeVisible();
    await tab(second, "学生");
    await expectList(second);
    await expect(wb(second).getByRole("listitem")).toHaveCount(0);
    await tab(page, "学生");
    await expectList(page);
    const students = wb(page).getByRole("listitem");
    await expect(students).toHaveCount(2);
    await expect(record(page, "TEST-PEER")).toContainText("146 lb");
    await expect(deleted(page)).toHaveText("削除済み（0）");
    await expect(wb(page).getByRole("heading", { name: "学生", exact: true })).toBeVisible();
    await expect(wb(page).getByRole("button", { name: "全履歴" })).toHaveCount(0);
    await record(page, "TEST-PEER").click();
    await expect(wb(page).getByText("変更履歴（新しい順）")).toHaveCount(0);
    await edit(page, "学生");
    await click(page, "この学生を削除");
    await expect(review(page, "削除の確認")).toContainText("復元できます");
    await expect(review(page, "削除の確認")).not.toContainText("全員");
    await click(page, "キャンセル");
    await expect(field(page, "氏名")).toHaveValue("TEST-PEER");
    await click(page, "この学生を削除");
    await click(page, "削除する");
    await expect(students).toHaveCount(1);
    await expect(wb(page).getByRole("button", { name: "追加", exact: true })).toBeFocused();
    await click(page, "W&B設定を再読込");
    await expect(reload).toBeEnabled();
    await expect(students).toHaveCount(1);
    await expect(record(page, "TEST-PRIVATE")).toContainText("135 lb");
    await expectList(page);
    await record(page, "TEST-PRIVATE").click();
    await edit(page, "学生");
    await click(page, "この学生を削除");
    await click(page, "削除する");
    await expect(students).toHaveCount(0);
    const addStudent = wb(page).getByRole("button", { name: "追加", exact: true });
    await expect(addStudent).toBeFocused();
    await addStudent.click();
    await click(page, "キャンセル");
    await expect(addStudent).toBeFocused();
    await click(second, "W&B設定を再読込");
    await expect(deleted(second)).toHaveText("削除済み（0）");
    await deleted(second).click();
    await expect(wb(second)).not.toContainText("TEST-PEER");
    await expect(wb(second).getByRole("listitem")).toHaveCount(0);
    await expect(deleted(page)).toHaveText("削除済み（2）");
    await deleted(page).click();
    await record(page, "TEST-PEER").click();
    await expect(wb(page).getByText("変更履歴（新しい順）")).toHaveCount(0);
    await click(page, "復元");
    await expect(review(page, "復元の確認")).not.toContainText("全員");
    await expect(review(page, "復元の確認")).toContainText("146 lb");
    await click(page, "キャンセル");
    await expect(wb(page).getByRole("button", { name: "復元", exact: true })).toBeFocused();
    await click(page, "復元");
    await click(page, "復元する");
    await expectRestored(page, record(page, "TEST-PEER"));
    await click(page, "W&B設定を再読込");
    await expect(record(page, "TEST-PEER")).toContainText("146 lb");
    await expect(deleted(page)).toHaveText("削除済み（1）");
    await page.evaluate(() => (window as any).authTest.signOut());
    await expect(wb(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^アカウント（未ログイン/ })).toBeVisible();
    await expect(page.locator("#header-more-panel")).not.toContainText("W&B設定");
  } finally { await other.close(); }
});

test("#381 reloads occupant master data on demand without overwriting existing manual inputs", async ({ page, context }) => {
  await backend(context);
  await start(page, crypto.randomUUID());
  await openAccountCalculation(page, calculatedRecord("ftd-with-terrain"));
  const id = crypto.randomUUID();
  await page.evaluate(async id => {
    const repo = (window as any).authTest.contexts.at(-1).weightBalance();
    await repo.save("student", { id, revision: 0, value: { name: "Student A", weightLb: 150 } });
    await repo.save("student", { id: id + "-2", revision: 0, value: { name: "Student B", weightLb: 125 } });
    await repo.save("instructor", { id, revision: 0, value: { name: "Instructor", weightLb: 170 } });
  }, id);
  await page.locator(".navlog-export-actions").getByRole("button", { name: "W&B出力" }).click();
  const dialog = page.getByRole("dialog", { name: "W&B出力" });
  const seat = dialog.getByLabel("前左席 搭乗者区分");
  const weight = dialog.getByLabel("前左席 体重 (lb)", { exact: true });
  const reload = dialog.getByRole("button", { name: "マスター再取得" });
  await expect(reload).toBeEnabled();
  await seat.selectOption("student:" + id);
  await expect(weight).toHaveValue("150");
  await weight.fill("140");
  await page.evaluate(async id => {
    const repo = (window as any).authTest.contexts.at(-1).weightBalance();
    await repo.save("student", { id, revision: 1, value: { name: "Student A2", weightLb: 155 } });
  }, id);
  await reload.click();
  await expect(dialog.getByLabel("前左席 氏名", { exact: true })).toHaveValue("Student A2");
  await expect(weight).toHaveValue("140");
  await dialog.getByRole("button", { name: "前左席 体重 (lb)を自動値に戻す" }).click();
  await expect(weight).toHaveValue("155");
  await seat.selectOption("student:" + id + "-2");
  await expect(weight).toHaveValue("125");
  await seat.selectOption("instructor:" + id);
  await expect(weight).toHaveValue("170");
  await seat.selectOption("");
  await expect(weight).toBeHidden();
  await dialog.getByRole("button", { name: "W&B出力を閉じる" }).click();
  await page.locator(".navlog-export-actions").getByRole("button", { name: "W&B出力" }).click();
  await expect(seat).toHaveValue("");
});
