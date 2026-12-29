import { openAccountCalculation } from "./helpers/accountCalculation";
import { openProjectMenu } from "./helpers/header";
import { observeStartupProgress } from "./helpers/startupProgress";
import { enterImportWorkflow, confirmImportedDraft } from "./helpers/importWorkflow";
import { expect, test, chromium, type BrowserContext, type Page } from "@playwright/test";
import { resolve, join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const pageErrors: string[] = [];
test.beforeEach(async ({ page, context }) => {
  pageErrors.length = 0;
  const observe = (page: Page) => page.on("pageerror", error => pageErrors.push(error.message));
  observe(page); context.on("page", observe);
});
test.afterEach(() => { expect(pageErrors).toEqual([]); });

const path = "/e2e/auth-harness/index.html";
const authState = (page: Page) => page.evaluate(() => ((window as any).authTest?.state() ?? {}));
const signIn = async (page: Page, subject: string) => {
  await page.evaluate(subject => (window as any).authTest.signIn(subject), subject);
  await expect.poll(async () => (await authState(page)).account?.displayName).toBe(subject);
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
};
const start = async (page: Page) => {
  await page.goto(path);
  await (await page.waitForFunction(() => Boolean((window as any).authTest))).dispose();
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
};
function jwt(subject: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${part({ alg: "RS256" })}.${part({ sub: `firebase-${subject}`, iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: "google.com" } })}.signature`;
}
async function backend(context: BrowserContext) {
  const state = { failure: "", lookupCount: 0 };
  await context.route("**/api/**", route => route.abort());
  await context.route(/https:\/\/(identitytoolkit|securetoken|www)\.googleapis\.com\//, async route => {
    if (state.failure === "offline") { await route.abort("internetdisconnected"); return; }
    if (state.failure) {
      await route.fulfill({ status: state.failure === "INTERNAL_ERROR" ? 503 : 400, json: { error: { message: state.failure } } });
      return;
    }
    const request = route.request();
    const body = request.postDataJSON();
    if (request.url().includes("accounts:signInWithIdp")) {
      const subject = new URLSearchParams(body.postBody).get("id_token")!;
      await route.fulfill({ json: { localId: `firebase-${subject}`, displayName: subject, email: `${subject}@example.test`,
        providerId: "google.com", federatedId: subject, idToken: jwt(subject), refreshToken: `refresh-${subject}`, expiresIn: "3600", rawUserInfo: JSON.stringify({ sub: subject }) } });
    } else if (request.url().includes("accounts:lookup")) {
      state.lookupCount++;
      const claims = JSON.parse(Buffer.from(body.idToken.split(".")[1], "base64url").toString());
      const subject = claims.sub.replace("firebase-", "");
      await route.fulfill({ json: { users: [{ localId: claims.sub, displayName: subject, email: `${subject}@example.test`, emailVerified: true,
        providerUserInfo: [{ providerId: "google.com", rawId: subject, displayName: subject, email: `${subject}@example.test` }] }] } });
    } else if (request.url().includes("/token")) {
      const subject = new URLSearchParams(request.postData()!).get("refresh_token")!.replace("refresh-", "");
      await route.fulfill({ json: { user_id: `firebase-${subject}`, id_token: jwt(subject), access_token: jwt(subject), refresh_token: `refresh-${subject}`, expires_in: "3600" } });
    } else await route.fulfill({ json: { authorizedDomains: ["127.0.0.1", "localhost"] } });
  });
  return state;
}
async function planRoute(page: Page) {
  await page.locator('#route-file').setInputFiles(resolve("../tests/fixtures/issue_43_golden.kml"));
  await confirmImportedDraft(page);
  await page.getByLabel("DATE", { exact: true }).fill("2026-09-11");
  await page.getByLabel("ETD JST", { exact: true }).fill("09:00");
  await page.getByLabel("気象モード").selectOption("FTD");
  await expect(page.getByLabel("RJFM出発Legの計画高度", { exact: true })).toBeVisible();
}
async function saveRoute(page: Page, name: string) {
  await openAccountCalculation(page);
  await openProjectMenu(page);
  await page.getByLabel("プロジェクト", { exact: true }).fill(name);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".saved-project-name").filter({ hasText: name })).toHaveCount(1);
}
async function accountRecords(page: Page) {
  return page.evaluate(async () => {
    const id = (window as any).authTest.state().account.account_id;
    return new Promise<any[]>((resolve, reject) => {
      const open = indexedDB.open(`autonavlog.projects.${id}`);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("projects"); const read = tx.objectStore("projects").getAll();
        tx.oncomplete = () => { open.result.close(); resolve(read.result); };
        tx.onabort = () => reject(tx.error);
      };
    });
  });
}
const savedNames = (page: Page) => page.locator(".saved-project-name").allTextContents();

for (const [phase, resetFails] of [["resolve", true], ["refresh", true], ["load", true], ["refresh", false], ["unrelated", false]] as const) {
  test(phase === "unrelated" ? "New orders pending sync: keeps current tab when resolving conflict for another route" :
    `New orders pending sync ${phase} before a ${resetFails ? "failed" : "successful"} reset`, async ({ page, context }, info) => {
    await backend(context); await start(page);
    page.on("dialog", dialog => dialog.accept());
    await saveRoute(page, "Original");
    const originalId = await page.locator("[data-project-open][aria-current]").getAttribute("data-project-open");
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    await enterImportWorkflow(page);
    await saveRoute(page, "Resolved");
    const resolvedId = await page.locator("[data-project-open][aria-current]").getAttribute("data-project-open");
    await openProjectMenu(page);
    await page.locator(`[data-project-open="${originalId}"]`).click();
    await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue("Original");

    // Keep the real Local Application, Worker and durable Projects. Pause only the
    // synchronization boundary, without requiring a remote account or emulator.
    await page.evaluate(({ phase, originalId, resolvedId, resetFails }) => {
      const app = (window as any).authTest.contexts.at(-1);
      const refresh = app.refreshProjects.bind(app), load = app.loadProject.bind(app);
      const reset = app.newWork.bind(app);
      const listeners = new Set<() => void>();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let rejectNew!: () => void;
      const newGate = new Promise<void>(resolve => { rejectNew = resolve; });
      let resolving = false;
      let status: any = { conflicts: [], imports: [], undo: [], generation: 0 };
      const race = (window as any).syncNewRace = {
        held: false, newCalls: 0, loadCalls: 0, failNew: resetFails,
        read: refresh,
        publishConflict: () => {
          const conflict = phase === "unrelated" ? { id: resolvedId, name: "Resolved" } : { id: originalId, name: "Original" };
          status = { ...status, conflicts: [conflict], generation: 1 };
          for (const listener of listeners) listener();
        },
        release: () => release(),
        rejectNew: () => rejectNew(),
      };
      const hold = async () => { race.held = true; await gate; };
      app.sync = {
        getState: () => status,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
        resolve: async () => {
          resolving = true;
          status = { ...status, conflicts: [], undo: [{ id: "sync-observer", name: "Synchronization" }], generation: 2 };
          for (const listener of listeners) listener();
          if (phase === "resolve") await hold();
          return resolvedId;
        },
      };
      app.refreshProjects = async () => {
        const state = await refresh();
        if (resolving && phase === "refresh") await hold();
        return state;
      };
      app.loadProject = async (id: string) => {
        race.loadCalls++;
        const state = await load(id);
        if (phase === "load") await hold();
        return state;
      };
      app.newWork = async () => {
        race.newCalls++;
        if (race.failNew) {
          if (phase === "load") await newGate;
          throw new Error("Injected New failure");
        }
        await reset();
      };
    }, { phase, originalId, resolvedId, resetFails });
    await openProjectMenu(page);
    const projectName = page.getByLabel("プロジェクト", { exact: true });
    await projectName.fill("Original draft");
    await expect(projectName).toHaveValue("Original draft");
    await page.evaluate(() => (window as any).syncNewRace.publishConflict());
    await page.getByRole("button", { name: "両方残す", exact: true }).click();
    if (phase === "unrelated") {
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue("Original draft");
      expect(await page.evaluate(async () => {
        const race = (window as any).syncNewRace;
        return [(await race.read()).project.id, race.loadCalls];
      })).toEqual([originalId, 0]);
      return;
    }
    await expect.poll(() => page.evaluate(() => (window as any).syncNewRace.held)).toBe(true);
    await page.getByRole("button", { name: "新規", exact: true }).click();
    if (phase === "load") {
      // A load already changing the Worker must commit its matching UI before New
      // can fail; otherwise the next save/calculation silently targets another ID.
      expect(await page.evaluate(async () => {
        const race = (window as any).syncNewRace;
        await race.read();
        return race.newCalls;
      })).toBe(0);
    } else if (resetFails) {
      // New remains available while the non-mutating resolution/refresh is paused.
      await expect(page.getByRole("alert").filter({ hasText: "Injected New failure" })).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    }
    await page.evaluate(() => (window as any).syncNewRace.release());
    if (phase === "load") {
      await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue("Resolved");
      await expect.poll(() => page.evaluate(() => (window as any).syncNewRace.newCalls)).toBe(1);
      await page.evaluate(() => (window as any).syncNewRace.rejectNew());
    }
    await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeEnabled();
    if (resetFails) await expect(page.getByRole("alert").filter({ hasText: "Injected New failure" })).toBeVisible();
    const expectedId = !resetFails ? null : phase === "load" ? resolvedId : originalId;
    await expect.poll(() => page.evaluate(async () => (await (window as any).syncNewRace.read()).project?.id ?? null)).toBe(expectedId);
    const current = page.locator("[data-project-open][aria-current]");
    if (expectedId) await expect(current).toHaveAttribute("data-project-open", expectedId);
    else await expect(current).toHaveCount(0);
    if (resetFails) await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue(phase === "load" ? "Resolved" : "Original draft");
    expect(await page.evaluate(() => (window as any).syncNewRace.loadCalls)).toBe(phase === "load" ? 1 : 0);
    await expect(page.locator(".saved-project-name")).toHaveCount(2);
    if (phase === "load") {
      await page.screenshot({ path: info.outputPath("sync-load-new-failure.png"), fullPage: false });
      await page.reload();
      await expect(page.getByLabel("プロジェクト", { exact: true })).toHaveValue("Resolved");
      await expect(current).toHaveAttribute("data-project-open", resolvedId);
      await page.getByRole("button", { name: "新規", exact: true }).click();
      await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
      expect((await page.evaluate(() => (window as any).authTest.contexts.at(-1).refreshProjects())).project).toBeNull();
      await expect(page.locator(".saved-project-name")).toHaveCount(2);
    }
  });
}

test("#328 closing a zooming map on New and account changes leaves the next map usable", async ({ page, context }) => {
  await context.route("https://tile.openstreetmap.org/**", route => route.fulfill({ status: 204 }));
  await backend(context);
  await page.clock.install();
  await start(page);
  // Keep the CSS transition from completing independently of the JS clock.
  await page.addStyleTag({ content: ".leaflet-zoom-animated { transition: none !important }" });
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  const ready = page.getByLabel("背景地図");
  const key = "autonavlog.map-viewport.v1.anonymous.last";
  await expect(ready).toBeVisible();
  const initial = await page.evaluate(key => localStorage.getItem(key), key);
  expect(initial).toBeTruthy();
  for (const subject of [null, "A", "B"]) {
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    const old = await page.locator(".route-map").elementHandle();
    await zoomIn.evaluate(button => (button as HTMLElement).click());
    await page.clock.runFor(32);
    await expect(page.locator(".leaflet-map-pane.leaflet-zoom-anim")).toBeAttached();
    if (subject) {
      await page.evaluate(id => (window as any).authTest.signIn(id), subject);
    } else {
      await page.getByRole("button", { name: "新規", exact: true }).evaluate(button => (button as HTMLElement).click());
    }
    await expect.poll(() => old!.evaluate(el => el.isConnected)).toBe(false);
    await page.clock.runFor(300);
    await page.clock.resume();
    await expect(ready).toBeVisible();
    if (subject) expect((await authState(page)).account.displayName).toBe(subject);
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(initial);
  }
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  await zoomIn.evaluate(button => (button as HTMLElement).click());
  await page.clock.runFor(32);
  await expect(page.locator(".leaflet-map-pane")).toHaveClass(/leaflet-zoom-anim/);
  await page.clock.runFor(300);
  await expect(page.locator(".leaflet-map-pane")).not.toHaveClass(/leaflet-zoom-anim/);
});

// Real Firebase SDK REST exchanges are intercepted; no real Google credentials or remote Projects.
test("anonymous workflow, account switch, logout, reauthentication and cross-tab closure", async ({ page, context }) => {
  // Reloads and identity changes each initialize a Local worker, across two tabs.
  test.setTimeout(180_000);
  await backend(context); await start(page);
  await saveRoute(page, "Anonymous route");
  await signIn(page, "A");
  expect(await savedNames(page)).not.toContain("Anonymous route");
  await saveRoute(page, "Account A route");
  const last = (await accountRecords(page))[0].lastCalculation;
  expect(last.outcome).toBeTruthy();
  await page.getByLabel("FUEL gal", { exact: true }).fill("77");
  await expect.poll(async () => (await accountRecords(page))[0].draft.total_usable_fuel_gal).toBe(77);
  await page.reload();
  await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("77");
  const other = await context.newPage(); await start(other);
  await expect(other.getByLabel("プロジェクト", { exact: true })).toBeDisabled();
  expect(await savedNames(other)).toContain("Account A route");
  await page.evaluate(() => (window as any).authTest.signOut());
  await expect.poll(async () => (await authState(other)).account).toBeNull();
  await expect(page.getByRole("button", { name: "アカウント（未ログイン）", exact: true })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByLabel("プロジェクト", { exact: true })).toBeDisabled();
  expect(await savedNames(page)).toContain("Anonymous route");
  expect(await savedNames(page)).not.toContain("Account A route");
  await page.reload(); await expect.poll(async () => (await authState(page)).account).toBeNull();
  await signIn(page, "B");
  expect(await savedNames(page)).not.toContain("Account A route");
  expect(await savedNames(page)).not.toContain("Anonymous route");
  await signIn(page, "A");
  expect(await savedNames(page)).toContain("Account A route");
  await expect(page.getByLabel("プロジェクト", { exact: true })).toBeDisabled();
  page.once("dialog", async dialog => {
    expect(dialog.message()).toBe("作成中の変更を破棄しますか？");
    await dialog.accept();
  });
  await openProjectMenu(page);
  await page.getByText("Account A route", { exact: true }).and(page.locator(".saved-project-name")).click();
  await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("90");
  const loaded = (await accountRecords(page))[0];
  expect(loaded.draft).toEqual(loaded.checkpoint);
  await expect(page.locator(".nav-log-table")).toBeVisible();
  expect((await accountRecords(page))[0].lastCalculation).toEqual(last);
});

test("cached authentication survives offline/provider failure at startup, terminal revocation hides retained copies", async ({ page, context }) => {
  const service = await backend(context); await start(page); await signIn(page, "A"); await saveRoute(page, "Retained A");
  const accountId = (await authState(page)).account.account_id;
  for (const failure of ["offline", "INTERNAL_ERROR", "TOO_MANY_ATTEMPTS_TRY_LATER"]) {
    service.failure = failure;
    await page.reload();
    await expect.poll(async () => (await authState(page)).account?.account_id).toBe(accountId);
    await enterImportWorkflow(page);
    await expect(page.getByLabel("DATE", { exact: true })).toBeVisible();
    expect(await savedNames(page)).toContain("Retained A");
    await page.evaluate(() => (window as any).authTest.refresh());
    expect((await authState(page)).account.account_id).toBe(accountId);
  }
  service.failure = "TOKEN_EXPIRED";
  await page.evaluate(() => (window as any).authTest.refresh());
  await expect.poll(async () => (await authState(page)).account).toBeNull();
  await expect(page.getByLabel("プロジェクト", { exact: true })).toBeDisabled();
  expect(await savedNames(page)).not.toContain("Retained A");
  service.failure = "";
  await signIn(page, "A");
  expect(await savedNames(page)).toContain("Retained A");
});

test("Account dialog and header controls fit the viewport", async ({ page, context }) => {
  await backend(context); await start(page);
  const account = page.getByRole("button", { name: /^アカウント（/ });
  await expect(account).toHaveAccessibleName("アカウント（未ログイン）");
  await expect(account.locator(".lucide-user-round")).toHaveCount(1);
  await signIn(page, "Header account");
  await expect(account).toHaveAccessibleName("アカウント（Header accountでログイン中）");
  await expect(account.locator(".lucide-circle-user-round")).toHaveCount(1);
  await planRoute(page);
  for (const width of [320, 390, 629, 630, 631, 820, 996, 997, 1100, 1242, 1273, 1440, 1600]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
    const dialog = page.getByRole("dialog", { name: "アカウント" });
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape"); await expect(dialog).not.toBeVisible();
    await expect(page.getByRole("button", { name: /^アカウント(?:（|$)/ })).toBeFocused();
    for (const control of await page.locator(".header-actions > *:visible").all()) {
      const controlBox = await control.boundingBox();
      expect(controlBox!.x).toBeGreaterThanOrEqual(0);
      expect(controlBox!.x + controlBox!.width).toBeLessThanOrEqual(width);
    }
    const headerBoxes = await page.locator(".header-actions button:visible, .header-actions select:visible").evaluateAll(nodes =>
      nodes.map(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }));
    expect(headerBoxes.length).toBeGreaterThan(0);
    for (let i = 0; i < headerBoxes.length; i++) for (let j = i + 1; j < headerBoxes.length; j++) {
      const a = headerBoxes[i]!, b = headerBoxes[j]!;
      expect(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1).toBe(true);
    }
    if (width === 390 || width >= 1100) await page.screenshot({ path: `/tmp/issue184-account-${width}.png` });
  }
});


test("browser process restart keeps account ownership offline; startup revocation closes it", async ({ baseURL }) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), "autonavlog-184-"));
  let context = await chromium.launchPersistentContext(profile, { baseURL });
  try {
    await backend(context);
    let page = context.pages()[0]!; await start(page); await signIn(page, "Restart");
    await saveRoute(page, "Restart account route");
    const id = (await authState(page)).account.account_id;
    await context.close();
    context = await chromium.launchPersistentContext(profile, { baseURL });
    const service = await backend(context); service.failure = "offline";
    page = context.pages()[0]!; await start(page);
    expect((await authState(page)).account.account_id).toBe(id);
    expect(await savedNames(page)).toContain("Restart account route");
    await expect(page.getByLabel("プロジェクト", { exact: true })).toBeDisabled();
    service.failure = "USER_DISABLED";
    await page.reload();
    await expect.poll(async () => (await authState(page)).account).toBeNull();
    await enterImportWorkflow(page);
    await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
    expect(await savedNames(page)).not.toContain("Restart account route");
    service.failure = ""; await signIn(page, "Restart");
    expect(await savedNames(page)).toContain("Restart account route");
  } finally { await context.close(); }
});


test("different identity closes the prior Application before async mapping, token refresh preserves it", async ({ page, context }) => {
  await backend(context); await start(page); await signIn(page, "A");
  const generation = await page.evaluate(() => (window as any).authTest.generation());
  await page.evaluate(() => (window as any).authTest.refresh());
  expect(await page.evaluate(() => (window as any).authTest.generation())).toBe(generation);
  await page.evaluate(() => {
    const original = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (algorithm, data) => {
      const text = new TextDecoder().decode(data as ArrayBuffer);
      if (text.includes("autonavlog.account.v1") && text.includes('"B"')) {
        return new Promise(resolve => { (window as any).releaseAccountMapping = () => original(algorithm, data).then(resolve); });
      }
      return original(algorithm, data);
    };
  });
  await page.evaluate(() => (window as any).authTest.signIn("B"));
  expect((await authState(page)).account).toBeNull();
  const code = await page.evaluate(async generation => {
    try { await (window as any).authTest.contexts[generation - 1].saveProject("late A"); return "accepted"; }
    catch (error) { return (error as any).code; }
  }, generation);
  expect(code).toBe("ACCOUNT_CONTEXT_CLOSED");
  await page.evaluate(() => (window as any).releaseAccountMapping());
  await expect.poll(async () => (await authState(page)).account?.displayName).toBe("B");
});

test("failed persistent logout closes access and offers a visible retry in the new context", async ({ page, context }) => {
  await backend(context); await start(page); await signIn(page, "A");
  await page.evaluate(() => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith("firebase:authUser:")) throw new DOMException("denied", "SecurityError");
      original.call(this, key);
    };
    (window as any).restoreStorage = () => { Storage.prototype.removeItem = original; };
  });
  await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("ログアウト状態を保存できませんでした");
  expect((await authState(page)).account).toBeNull();
  expect((await authState(page)).signOutPending).toBe(true);
  await page.evaluate(() => (window as any).restoreStorage());
  // #443 retains recovery in the account dialog after the transient notice.
  await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
  await page.getByRole("dialog", { name: "アカウント", exact: true }).getByRole("button", { name: "ログアウトを再試行", exact: true }).click();
  await expect.poll(async () => (await authState(page)).signOutPending).toBeUndefined();
  await page.reload();
  await expect.poll(async () => (await authState(page)).account).toBeNull();
});


test("calculation overlay omits logout while auth revocation terminates work without modifying the retained snapshot", async ({ page, context }) => {
  const service = await backend(context); await start(page); await signIn(page, "A"); await saveRoute(page, "A calculation");
  const before = (await accountRecords(page))[0];
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (message.type === "APPLY" && message.argumentList?.[0]?.value === "calculate") {
        (window as any).heldCalculation = true; return;
      }
      return (original as any).call(this, message, ...rest);
    };
    (window as any).restoreWorker = () => { Worker.prototype.postMessage = original; };
  });
  await page.getByRole("button", { name: /NAV LOGを(?:作る|再計算)$/ }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).heldCalculation))).toBe(true);
  await expect(page.locator(".calculation-progress-dialog")).toBeVisible();
  await expect(page.locator(".calculation-progress-dialog").getByRole("button", { name: "ログアウト", exact: true })).toHaveCount(0);
  service.failure = "TOKEN_EXPIRED";
  await page.evaluate(() => (window as any).authTest.refresh());
  expect((await authState(page)).account).toBeNull();
  await expect(page.locator(".calculation-progress-backdrop")).not.toBeVisible();
  await enterImportWorkflow(page);
  await expect(page.getByRole("heading", { name: "経路作成", exact: true })).toBeVisible();
  expect(await savedNames(page)).not.toContain("A calculation");
  await page.evaluate(() => (window as any).restoreWorker());
  service.failure = "";
  await signIn(page, "A");
  expect((await accountRecords(page))[0].lastCalculation).toEqual(before.lastCalculation);
});

for (const rejection of ["TOKEN_EXPIRED", "INVALID_ID_TOKEN"]) test(`revocation ${rejection} still closes access when sign-out cannot persist`, async ({ page, context }) => {
  const service = await backend(context); await start(page); await signIn(page, "A");
  await page.evaluate(() => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith("firebase:authUser:")) throw new DOMException("denied", "SecurityError");
      original.call(this, key);
    };
  });
  service.failure = rejection;
  await page.evaluate(() => (window as any).authTest.refresh());
  expect((await authState(page)).account).toBeNull();
  await expect(page.getByRole("alert")).toContainText("ログアウト状態を保存できませんでした");
});


test("blocked Google popup reports an actionable error without resetting anonymous input", async ({ page, context }) => {
  await backend(context); await start(page); await planRoute(page);
  await page.getByLabel("FUEL gal", { exact: true }).fill("81");
  await page.evaluate(() => { window.open = () => null; });
  await page.getByRole("button", { name: /^アカウント(?:（|$)/ }).click();
  await page.getByRole("button", { name: "Googleでログイン", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("ポップアップがブロックされました");
  expect((await authState(page)).account).toBeNull();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("FUEL gal", { exact: true })).toHaveValue("81");
});


// Exercise the real main.tsx/StrictMode handover and App, with only the external
// account preparation replaced. No Firebase account or production data is used.
test("#530 account revocation clears early input while calculation data is pending", async ({ page, context }) => {
  const service = await backend(context);
  await start(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await context.route("**/local/data.zip", async route => { await pending; await route.continue(); });
  try {
    await page.evaluate(() => (window as any).authTest.signIn("A"));
    await expect.poll(async () => (await authState(page)).account?.displayName).toBe("A");
    const airport = page.locator('.airport-draft-marker[title^="空港 RJFM "]');
    const cluster = page.locator('.candidate-cluster:has([data-candidates~="airport:RJFM"])');
    if (!await airport.count()) await cluster.click();
    await airport.click();
    await expect(page.locator(".route-strip li")).toHaveCount(1);
    service.failure = "TOKEN_EXPIRED";
    await page.evaluate(() => (window as any).authTest.refresh());
    await expect.poll(async () => (await authState(page)).account).toBeNull();
    await expect(page.locator(".route-strip li")).toHaveCount(0);
  } finally { release(); }
  await enterImportWorkflow(page);
  await expect(page.locator(".route-strip li")).toHaveCount(0);
});

async function startupHandover(page: Page) {
  await page.addInitScript(observeStartupProgress);
  await page.route("**/src/createApplication.ts*", route => route.fulfill({ contentType: "application/javascript", body: `
    import { createAccountContext } from "/src/accountContext.ts";
    import { progressOf } from "/src/legacyMigration.ts";
    export async function startApplication(platform, present, report) {
      let application, release;
      const state = { retried: false, signedOut: false };
      const show = () => {
        const context = createAccountContext(platform);
        application = context.application;
        present(context);
      };
      const signOut = () => { state.signedOut = true; show(); };
      const progress = completed => report({ ...progressOf({ completed, total: 10 }), signOut });
      window.startupHarness = {
        state, show,
        fail: () => report({ percent: 0, message: "", error: "Test migration failure", signOut,
          retry: () => { state.retried = true; progress(0); } }),
        pause: () => {
          const pending = new Promise(resolve => { release = resolve; });
          const original = application.bootstrap.bind(application);
          application.bootstrap = async (...args) => { await pending; return original(...args); };
        },
        release: () => release(),
      };
      progress(8);
    }
  ` }));
  await page.goto("/");
  await expect(page.getByRole("progressbar", { name: "準備の進み具合" })).toHaveAttribute("value", "32");
}

test("#422 main handover, retry and StrictMode startup keep one bar; new work resets before validation", async ({ page }) => {
  await startupHandover(page);
  await expect(page.getByRole("status")).toHaveText("プロジェクトを引継ぎ・検証中 8 / 10 件");
  await expect(page.locator(".map-frame")).toHaveCount(0);
  await page.evaluate(() => (window as any).startupHarness.fail());
  await expect(page.getByRole("alert")).toHaveText("Test migration failure");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "32");
  expect(await page.evaluate(() => (window as any).startupHarness.state.retried)).toBe(true);
  await page.evaluate(() => (window as any).startupHarness.show());
  await enterImportWorkflow(page);
  const values = await page.evaluate(() => (window as any).startupProgressValues as number[]);
  expect(values).toContain(32);
  expect(values.every((value, index) => index === 0 || value >= values[index - 1])).toBe(true);
  const frames = await page.evaluate(() => (window as any).startupProgressFrames as { percent: number; workspace: boolean }[]);
  expect(frames.some(frame => frame.workspace)).toBe(false);

  await page.evaluate(() => { (window as any).startupHarness.pause(); (window as any).startupProgressValues.length = 0; });
  await openProjectMenu(page);
  await page.getByRole("button", { name: "新規", exact: true }).click();
  try {
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(page.locator(".map-frame")).toBeVisible();
  } finally { await page.evaluate(() => (window as any).startupHarness.release()); }
  await enterImportWorkflow(page);
  const restarted = await page.evaluate(() => (window as any).startupProgressValues as number[]);
  expect(restarted).toEqual([]);
});

test("#422 handover preserves sign out while pending and after failure", async ({ page }) => {
  for (const failure of [false, true]) {
    await startupHandover(page);
    if (failure) await page.evaluate(() => (window as any).startupHarness.fail());
    await page.getByRole("button", { name: "ログアウト", exact: true }).click();
    await enterImportWorkflow(page);
    expect(await page.evaluate(() => (window as any).startupHarness.state.signedOut)).toBe(true);
    await page.unroute("**/src/createApplication.ts*");
  }
});
