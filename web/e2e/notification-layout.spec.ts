import { resolve } from "node:path";
import { artifactSessionKey } from "./helpers/localArtifact";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { openProjectMenu } from "./helpers/header";
import { test, expect, type Page } from '@playwright/test';
for (const width of [390, 1100, 1440]) {
  test(`ordinary App error does not move viewport or workflow at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 600});
    await page.goto('/e2e/notification-harness/index.html');
    const trigger = page.getByRole('button', {name:'Test: invalid route'});
    await expect(trigger).toBeEnabled({timeout:120000});
    // Establish focus before measuring: native focus navigation is not a Toast effect.
    await trigger.evaluate(element => element.focus({preventScroll:true}));
    await page.evaluate(() => scrollTo({top:150, behavior:'instant'}));
    const geometry = () => page.evaluate(() => ({y:scrollY, height:document.documentElement.scrollHeight,
      workspace:document.querySelector('.app-workspace')!.getBoundingClientRect().toJSON()}));
    const before = await geometry();
    for (let i=0;i<2;i++) {
      await trigger.click();
      const notification = page.locator('.app-notification');
      await expect(notification).toBeVisible();
      await expect(notification).toHaveAttribute('role','alert');
      expect(await geometry()).toEqual(before);
      const r=await notification.boundingBox();
      expect(r!.x).toBeGreaterThanOrEqual(0);
      expect(r!.x+r!.width).toBeLessThanOrEqual(width);
      expect(r!.y).toBeGreaterThanOrEqual(56);
      expect(r!.y).toBeLessThanOrEqual(80);
      await notification.getByRole('button',{name:'メッセージを閉じる'}).click();
      await expect(notification).toHaveCount(0);
      expect(await geometry()).toEqual(before);
    }
    await trigger.click();
    const notification = page.locator('.app-notification');
    await expect(notification).toBeVisible();
      await page.getByRole('button', {name:'アカウント（未ログイン）'}).click();
      await expect(page.getByRole('dialog', {name:'アカウント', exact:true})).toBeVisible();
      expect(await notification.evaluate(el => { const r=el.getBoundingClientRect(); return !!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.modal-backdrop'); })).toBe(true);
      await page.getByRole('button', {name:'アカウントを閉じる'}).click();
  });
}

test('auth toast expires at five seconds, keeps retry in account dialog, and restarts for a new notice', async ({page}) => {
 await page.clock.install();
 await page.goto('/e2e/notification-harness/account.html');
 await page.getByRole('button',{name:'Test: notify',exact:true}).click();
 const toast=page.locator('.account-notification');
 await expect(toast).toBeVisible();
 await page.clock.fastForward(4000);
 await expect(toast).toBeVisible();
 await page.getByRole('button',{name:'Test: newer notice'}).click();
 await page.clock.fastForward(4000);
 await expect(toast).toContainText('Test: newer failure');
 await page.clock.fastForward(1100);
 await expect(toast).toHaveCount(0);
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 const dialog=page.getByRole('dialog',{name:'アカウント',exact:true});
 await expect(dialog).toContainText('Test: newer failure');
 await expect(dialog.getByRole('button',{name:'ログアウトを再試行'})).toBeEnabled();
 await dialog.getByRole('button',{name:'ログアウトを再試行'}).click();
 await expect(page.locator('#retries')).toHaveText('1');
 await expect(dialog.getByRole('button',{name:'Googleでログイン'})).toBeVisible();
 await page.getByRole('button',{name:'アカウントを閉じる'}).click();
 await page.getByRole('button',{name:'Test: notify',exact:true}).click();
 await expect(toast).toBeVisible();
 await toast.getByRole('button',{name:'メッセージを閉じる'}).click();
 await expect(toast).toHaveCount(0);
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 await expect(dialog).toContainText('Test: sign-out failed');
 await expect(dialog.getByRole('button',{name:'ログアウトを再試行'})).toBeEnabled();
});

test('App toast expires without losing failure details and repeated failures restart it', async ({page}) => {
 await page.clock.install();
 await page.goto('/e2e/notification-harness/index.html');
 const trigger=page.getByRole('button',{name:'Test: invalid route'});
 await expect(trigger).toBeEnabled({timeout:120000});
 await trigger.click();
 const toast=page.locator('.app-notification');
 await expect(toast).toBeVisible();
 const message=await toast.locator('span').innerText();
 await page.clock.fastForward(4000);
 await expect(toast).toBeVisible();
 await page.clock.fastForward(1100);
 await expect(toast).toHaveCount(0);
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).toContainText(message);
 await page.getByRole('button',{name:/^その他/}).click();
 await trigger.click();
 await expect(toast).toContainText(message);
 await page.clock.fastForward(5100);
 await expect(toast).toHaveCount(0);
});

test('unrelated operation failures survive, successful import clears only import failure', async ({page}) => {
 await page.clock.install();
 await page.goto('/e2e/notification-harness/index.html?fail-new=1');
 const invalid=page.getByRole('button',{name:'Test: invalid route'});
 await expect(invalid).toBeEnabled({timeout:120000});
 await invalid.click();
 const importError=await page.locator('.app-notification span').innerText();
 await page.getByRole('button',{name:'新規',exact:true}).click();
 await expect(page.locator('.app-notification')).toContainText('Test: new work failed');
 await page.clock.fastForward(5100);
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).toContainText(importError);
 await expect(page.locator('#operation-messages')).toContainText('Test: new work failed');
 await page.getByRole('button',{name:/^その他/}).click();
 await page.getByRole('button',{name:'Test: valid route'}).click();
 await expect(page.locator('.app-notification')).toContainText('経路候補を読み込みました');
 await page.clock.fastForward(5100);
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).not.toContainText(importError);
 await expect(page.locator('#operation-messages')).toContainText('Test: new work failed');
});

test('sync notices and independent undo failures remain inspectable after five seconds; Undo lasts ten', async ({page}) => {
 await page.clock.install();
 await page.goto('/e2e/notification-harness/sync.html');
 await page.getByRole('button',{name:'Test: notify',exact:true}).click();
 const undo=page.locator('.sync-undo');
 await undo.getByRole('button',{name:'元に戻す'}).nth(0).click();
 await undo.getByRole('button',{name:'元に戻す'}).nth(1).click();
 await expect(page.locator('.app-notification').last()).toContainText('Test: undo B failed');
 await page.clock.fastForward(5100);
 await expect(page.locator('.app-notification')).toHaveCount(0);
 await expect(undo.getByRole('button',{name:'元に戻す'})).toHaveCount(2);
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 const dialog=page.getByRole('dialog',{name:'アカウント',exact:true});
 for(const text of ['Test: sync offline','Test: undo A failed','Test: undo B failed']) await expect(dialog).toContainText(text);
 await page.getByRole('button',{name:'アカウントを閉じる'}).click();
 await page.getByRole('button',{name:'Test: allow retry'}).click();
 await undo.getByRole('button',{name:'元に戻す'}).nth(0).click();
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 await expect(dialog).not.toContainText('Test: undo A failed');
 await expect(dialog).toContainText('Test: undo B failed');
 await expect(dialog).toContainText('Test: sync offline');
 await page.getByRole('button',{name:'アカウントを閉じる'}).click();
 await page.getByRole('button',{name:'Test: sync recovered'}).click();
 await page.clock.fastForward(5000);
 await expect(undo).toHaveCount(0);
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 await expect(dialog).not.toContainText('Test: sync offline');
 await expect(dialog).toContainText('Test: undo B failed');
});

test('cancelled load retains its earlier failure until a successful load', async ({page}) => {
 await page.goto('/e2e/notification-harness/index.html?fail-load=1');
 await page.getByRole('button',{name:'Test: valid route'}).click();
 await page.getByRole('button',{name:'経路を確定',exact:true}).click();
 await page.getByRole('button',{name:'保存',exact:true}).click();
 await openProjectMenu(page);
 const saved=page.getByLabel('保存済み',{exact:true});
 await expect(saved.locator('option')).not.toHaveCount(1);
 const id=await saved.locator('option').last().getAttribute('value');
 await saved.selectOption(id!);
 await openProjectMenu(page);
 await page.getByRole('button',{name:'保存済みプロジェクトを開く',exact:true}).click();
 await expect(page.locator('.app-notification')).toContainText('Test: load failed');
 await openProjectMenu(page);
 await page.getByRole('button',{name:'保存済みプロジェクトを開く',exact:true}).click();
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).toContainText('Test: load failed');
 await page.getByRole('button',{name:/^その他/}).click();
 await openProjectMenu(page);
 page.once('dialog',dialog=>dialog.accept());
 await openProjectMenu(page);
 await page.getByRole('button',{name:'保存済みプロジェクトを開く',exact:true}).click();
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).not.toContainText('Test: load failed');
});


test('successful Header source-link retry clears only the resolved failure', async ({page}) => {
 await page.goto('/e2e/notification-harness/index.html?fail-link=1&fail-new=1');
 await page.getByRole('button',{name:'Test: invalid route'}).waitFor();
 await page.getByRole('button',{name:'新規',exact:true}).click();
 await expect(page.locator('.app-notification')).toContainText('Test: new work failed');
 await page.getByRole('button',{name:/^その他/}).click();
 await page.locator('.map-source-details summary').click();
 const link=page.locator('.map-source-details').getByRole('link',{name:'OpenStreetMap contributors',exact:true});
 await link.click();
 await expect(page.locator('#operation-messages')).toContainText('Test: source link failed');
 await link.click();
 await expect(page.locator('#operation-messages')).not.toContainText('Test: source link failed');
 await expect(page.locator('#operation-messages')).toContainText('Test: new work failed');
});


for(const mode of ['denied','empty','kmz']) test(`unfinished ${mode} import preserves the previous failure`, async ({page}) => {
 await page.goto('/e2e/notification-harness/index.html?pending-import='+mode);
 await page.getByRole('button',{name:'Test: invalid route'}).click();
 await expect(page.locator('.app-notification')).toBeVisible();
 const error=await page.locator('.app-notification span').first().innerText();
 if(mode==='kmz') await page.locator('#route-file').setInputFiles({name:'pending.kmz',mimeType:'application/vnd.google-earth.kmz',buffer:Buffer.from('synthetic')});
 else await page.getByRole('button',{name:'Google Earth からペースト',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:mode==='kmz'?'KMZ内のKMLを選択':'KML/XMLを貼り付け',exact:true});
 await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'キャンセル',exact:true}).click();
 await page.getByRole('button',{name:/^その他/}).click();
 await expect(page.locator('#operation-messages')).toContainText(error);
});

test('opening account history does not duplicate live provider announcements', async ({page}) => {
 await page.clock.install();
 await page.goto('/e2e/notification-harness/account.html');
 await page.getByRole('button',{name:'Test: notify',exact:true}).click();
 await page.getByRole('button',{name:'アカウント（未ログイン）'}).click();
 await expect(page.getByRole('alert')).toHaveCount(1);
 await expect(page.getByRole('dialog',{name:'アカウント',exact:true}).getByText('Test: sign-out failed',{exact:true})).toBeVisible();
 await page.clock.fastForward(5100);
 await expect(page.getByRole('alert')).toHaveCount(0);
 await expect(page.getByRole('dialog',{name:'アカウント',exact:true})).toContainText('Test: sign-out failed');
});

test('committed route failure focuses planning once; unrelated failure does not steal focus or scroll', async ({page}) => {
 await page.goto('/e2e/notification-harness/index.html?committed-focus');
 await page.getByRole('button',{name:'Test: valid route',exact:true}).click();
 await page.getByRole('button',{name:'経路を確定',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Test: committed route failure');
 await expect(page.getByLabel('DATE',{exact:true})).toBeFocused();
 const save=page.getByRole('button',{name:'保存',exact:true});
 await page.locator('.route-map').focus();
 const before=await page.evaluate(()=>scrollY);
 await save.evaluate((button:HTMLButtonElement)=>button.click());
 await expect(page.getByRole('alert')).toContainText('Test: unrelated save failure');
 await expect(page.locator('.route-map')).toBeFocused();
 expect(await page.evaluate(()=>scrollY)).toBe(before);
});

// Only stacked errors exercise responsive layout. A cancelled login has no toast.
for (const { width, fail } of [{ width: 390, fail: true }, { width: 1440, fail: true }, { width: 390, fail: false }]) test(`closed pending login keeps failure toast, retry and cancellation semantics: ${fail} at ${width}px`, async ({page}) => {
 await page.clock.install();
 await page.setViewportSize({width,height:950});
 await page.goto('/e2e/notification-harness/account.html?pending-login');
 await page.getByRole('button',{name:'アカウント（未ログイン）',exact:true}).click();
 await page.getByRole('button',{name:'Googleでログイン',exact:true}).click();
 await page.getByRole('button',{name:'アカウントを閉じる',exact:true}).click();
 await page.evaluate(fail=>(window as any).completeLogin(fail),fail);
 const toast=page.getByRole('alert').filter({hasText:'Test: login failed'});
 if (fail) {
  await expect(toast).toHaveCount(1);
  await page.getByRole('button',{name:'アカウント（未ログイン）',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('Test: login failed',{exact:true})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(1);
  await page.getByRole('button',{name:'アカウントを閉じる',exact:true}).click();
  await page.getByRole('button',{name:'Test: newer notice',exact:true}).click();
  const alerts=page.getByRole('alert');
  await expect(alerts).toHaveCount(2);
  const boxes=await alerts.evaluateAll(nodes=>nodes.map(n=>({y:n.getBoundingClientRect().y,bottom:n.getBoundingClientRect().bottom})));
  expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.bottom);
  await page.getByRole('button',{name:'アカウント（未ログイン）',exact:true}).click();
  await page.clock.fastForward(5100);
  await expect(toast).toHaveCount(0);
  await page.getByRole('button',{name:'Googleでログイン',exact:true}).click();
  await page.evaluate(()=>(window as any).completeLogin(false));
  await expect(page.getByRole('dialog').getByText('Test: login failed',{exact:true})).toHaveCount(0);
 } else await expect(page.getByRole('alert')).toHaveCount(0);
});

test("#314 project switch clears cancelled SEA progress and an old request cannot clear a newer request", async ({ page }) => {
  test.setTimeout(180_000);
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/e2e/notification-harness/index.html?pending-sea=1");
  const calculate = async () => {
    await enterImportWorkflow(page);
    await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
    await confirmImportedDraft(page);
    await page.getByLabel("気象モード").selectOption("FTD");
    await page.getByLabel("地上風向 ° FROM").fill("360");
    await page.getByLabel("地上風速 kt").fill("15");
    await page.getByLabel("5,000 ft風向 ° FROM").fill("270");
    await page.getByLabel("5,000 ft風速 kt").fill("30");
    for (const [name, altitude] of [["RJFM", "6500"], ["米ノ津", "7500"], ["玉名", "6500"]]) {
      const input = page.getByLabel(`${name}出発Legの計画高度`, { exact: true });
      await input.fill(altitude!); await input.blur();
    }
    await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
    await expect(page.locator('.nav-log-table .nav-log-sea-cell[data-display-text="未確定"]').first()).toBeVisible();
  };
  const acquire = page.getByRole("button", { name: "地形を再取得", exact: true });
  const waitForTerrain = async () => {
    await expect.poll(() => page.evaluate(() => (window as any).seaTest.settled()), { timeout: 90_000 }).toBe(true);
    await expect(acquire).toBeEnabled();
    await expect(page.locator(".nav-log-table .sea-loading-icon")).toHaveCount(0);
  };
  await calculate();
  await waitForTerrain();
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill("Evaluated SEA");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
  const savedId = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working.project.id, artifactSessionKey);
  await page.getByRole("button", { name: "新規", exact: true }).click();
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  await calculate();
  await waitForTerrain();
  await page.evaluate(() => { (window as any).seaTest.active = "previous"; });
  await acquire.click();
  await expect.poll(() => page.evaluate(() => (window as any).seaTest.previous.pending)).toBe(1);
  await expect(acquire).toBeDisabled();
  await page.evaluate(() => { (window as any).seaTest.active = null; });
  await openProjectMenu(page);
  await page.getByLabel("保存済み", { exact: true }).selectOption(savedId);
  await page.getByRole("button", { name: "保存済みプロジェクトを開く", exact: true }).click();
  await waitForTerrain();
  await page.evaluate(() => { (window as any).seaTest.active = "retry"; });
  await acquire.click();
  await expect.poll(() => page.evaluate(() => (window as any).seaTest.retry.pending)).toBe(1);
  await page.evaluate(() => (window as any).seaTest.previous.release());
  await expect.poll(() => page.evaluate(() => (window as any).seaTest.previous.completed)).toBe(1);
  await expect(acquire).toBeDisabled();
  await expect(page.locator(".nav-log-table .sea-loading-icon").first()).toBeVisible();
  await page.evaluate(() => { (window as any).seaTest.active = null; (window as any).seaTest.retry.release(); });
  await expect(acquire).toBeEnabled({ timeout: 90_000 });
  await expect(page.locator(".nav-log-table .sea-loading-icon")).toHaveCount(0);
});

async function prepareSeaReview(page: Page, mode: "delay" | "failure") {
  await page.route("**/xyz/dem_png/**", route => route.fulfill({ status: 404, body: "fixture missing" }));
  await page.goto(`/e2e/notification-harness/index.html?review-sea=${mode}&fail-link=1`);
  await enterImportWorkflow(page);
  await page.locator("#route-file").setInputFiles(resolve("e2e/fixtures/terrain/sea-route.kml"));
  await confirmImportedDraft(page);
  if (mode === "delay") {
    await expect.poll(() => page.evaluate(() => (window as any).seaReview.releases.length)).toBe(1);
  } else {
    await expect.poll(() => page.evaluate(() => (window as any).seaReview.failNext)).toBe(false);
  }
  await page.getByLabel("気象モード").selectOption("FTD");
  for (const [label, value] of [["地上風向 ° FROM", "360"], ["地上風速 kt", "15"],
    ["5,000 ft風向 ° FROM", "270"], ["5,000 ft風速 kt", "30"]]) {
    await page.getByLabel(label!).fill(value!);
  }
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect(page.locator(".nav-log-table")).toBeVisible();
}

test("#526 delayed SEA response preserves calculation recovery and current planning", async ({ page }) => {
  await prepareSeaReview(page, "delay");
  await expect.poll(() => page.evaluate(() => (window as any).seaReview.releases.length)).toBe(1);
  const before = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  expect(before.outcome).not.toBeNull();
  expect(before.last_calculation).not.toBeNull();
  await page.evaluate(() => (window as any).seaReview.releases[0]());
  // Hold the next response so a fresh snapshot cannot hide adoption of the stale one.
  await expect.poll(() => page.evaluate(() => (window as any).seaReview.releases.length)).toBe(2);
  const after = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  expect(after.outcome).toEqual(before.outcome);
  expect(after.last_calculation).toEqual(before.last_calculation);
  expect(after.destination_wind).toEqual(before.destination_wind);
  const { sea: _beforeSea, ...beforeMetadata } = before.project.metadata;
  const { sea: _afterSea, ...afterMetadata } = after.project.metadata;
  expect({ ...after.project, metadata: afterMetadata }).toEqual({ ...before.project, metadata: beforeMetadata });
  // Resume ordinary Local ordering before checking its persistence tokens.
  // The synthetic Legacy delivery order above does not model Local token ordering.
  await page.evaluate(() => { (window as any).seaReview.hold = false; (window as any).seaReview.releases[1](); });
  await expect(page.getByRole("button", { name: "地形を再取得", exact: true })).toBeEnabled({ timeout: 90_000 });
  const settled = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  await page.reload();
  await expect(page.locator(".nav-log-table")).toBeVisible({ timeout: 90_000 });
  const restored = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).working, artifactSessionKey);
  expect(restored.outcome).toEqual(settled.outcome);
  expect(restored.project.metadata.sea).toEqual(settled.project.metadata.sea);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
});

test("#526 reacquiring terrain and saving clear only the SEA save failure", async ({ page }) => {
  await prepareSeaReview(page, "failure");
  const acquire = page.getByRole("button", { name: "地形を再取得", exact: true });
  const errorToast = page.locator('.app-notification[role="alert"]');
  for (const recovery of ["reacquire", "save", "unrelated-error"] as const) {
    await test.step(recovery, async () => {
      await expect(acquire).toBeEnabled({ timeout: 90_000 });
      await page.evaluate(() => { (window as any).seaReview.failNext = true; });
      await acquire.click();
      await expect(errorToast).toContainText("Test: SEA save failed");
      await expect(acquire).toBeEnabled();
      await page.getByRole("button", { name: /^その他/ }).click();
      await expect(page.locator("#operation-messages")).toContainText("Test: SEA save failed");
      await page.getByRole("button", { name: /^その他/ }).click();
      if (recovery === "save") {
        await page.getByRole("button", { name: "保存", exact: true }).click();
        await expect(page.getByRole("status").filter({ hasText: "プロジェクトを保存しました" })).toBeVisible();
      } else {
        await page.evaluate(() => { (window as any).seaReview.hold = true; });
        await acquire.click();
        await expect.poll(() => page.evaluate(() => (window as any).seaReview.releases.length)).toBe(1);
        if (recovery === "unrelated-error") {
          await page.getByRole("button", { name: /^その他/ }).click();
          await page.locator(".map-source-details summary").click();
          await page.locator(".map-source-details").getByRole("link", { name: "OpenStreetMap contributors", exact: true }).click();
          await expect(errorToast).toContainText("Test: source link failed");
          await page.getByRole("button", { name: /^その他/ }).click();
        }
        const unrelated = recovery === "unrelated-error"
          ? await errorToast.innerText() : null;
        await page.evaluate(() => { (window as any).seaReview.hold = false; (window as any).seaReview.releases.shift()(); });
        await expect(acquire).toBeEnabled({ timeout: 90_000 });
        if (unrelated) await expect(errorToast).toHaveText(unrelated);
        else await expect(errorToast.filter({ hasText: "Test: SEA save failed" })).toHaveCount(0);
      }
      await page.getByRole("button", { name: /^その他/ }).click();
      await expect(page.locator("#operation-messages")).not.toContainText("Test: SEA save failed");
      if (recovery === "unrelated-error") await expect(page.locator("#operation-messages")).toContainText("Test: source link failed");
      await page.getByRole("button", { name: /^その他/ }).click();
    });
  }
});
