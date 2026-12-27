import { expect, test } from "@playwright/test";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { IndexedDbProjectRepository, type LocalProjectRecord } from "../src/localProjectRepository";
import { accountBoundaryClosed, type AuthProvider } from "../src/auth";
import { FirebaseAuthProvider, googleAccount, retainAuthDuringOutage } from "../src/firebaseAuthProvider";
import type { Auth, User } from "firebase/auth";
import { createAccountContext } from "../src/accountContext";
import { browserPlatform } from "../src/browserPlatform";
import { LocalApplication } from "../src/localApplication";
import { currentAccount, removeLocalAccount } from "../src/accountLifecycle";
import type { Project } from "../src/types";

const validate = async (row: unknown) => structuredClone(row) as LocalProjectRecord;
const record = (id: string, saved = false): LocalProjectRecord => ({ schemaVersion: 2, id, token: crypto.randomUUID(),
  draft: { id, name: id, revision: 0, status: "DRAFT" } as Project,
  checkpoint: saved ? { id, name: id } as Project : null, lastCalculation: { outcome: { secret: id } }, updatedAt: "2026-09-16" });

test("internal account identity is stable across devices/Firebase UIDs and independent of email", async () => {
  const user = (uid: string, email: string) => ({ uid, email, displayName: "Pilot", providerData: [{ providerId: "google.com", uid: "google-subject" }] }) as any;
  const account = await googleAccount(user("firebase-one", "old@example.test"));
  expect(account.account_id).toBe("account_v1_c8ed2cf1b1bdddb3f305f6d3fddb63df02594ca0769832b3b58f76faf4812739");
  expect(await googleAccount(user("firebase-two", "new@example.test"))).toEqual(account);
  expect((await googleAccount({ ...user("firebase-one", "old@example.test"), providerData: [{ providerId: "google.com", uid: "other" }] })).account_id).not.toBe(account.account_id);
  await expect(googleAccount({ ...user("a", "a"), providerData: [] })).rejects.toThrow();
});

async function withBetaAccount(run: (fixture: {
  user: User; auth: Auth; online: { onLine: boolean }; cache: Map<string, string>;
  provider: (read: (email: string) => Promise<boolean>) => FirebaseAuthProvider;
}) => Promise<void>) {
  const online = { onLine: true };
  const cache = new Map<string, string>();
  const user = { email: "Pilot@example.test", emailVerified: true, getIdToken: async () => "synthetic",
    providerData: [{ providerId: "google.com", uid: "pilot" }] } as unknown as User;
  const auth = { currentUser: user, app: { options: { projectId: "demo-autonavlog-sync" } },
    async signOut() { this.currentUser = null; } } as unknown as Auth;
  const provider = (read: (email: string) => Promise<boolean>) => new FirebaseAuthProvider(auth,
    async () => ({ accountId: "generation-1", deleting: false }),
    async (_user, _id, onDeleting) => { onDeleting(); }, read);
  const globals = { navigator: online, localStorage: {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => cache.set(key, value),
    removeItem: (key: string) => cache.delete(key),
  } };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
    await run({ user, auth, online, cache, provider });
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("retains confirmed grant across temporary failures and offline restarts, and revokes on disable", async () => {
  await withBetaAccount(async ({ user, online, cache, provider }) => {
    let reads = 0;
    const read = async (email: string) => {
      expect(email).toBe("pilot@example.test");
      if (++reads === 2) throw { code: "unavailable" };
      return reads === 1;
    };
    const first = provider(read);
    await first.signInWith(async () => user);
    expect(first.getState().betaEnabled).toBe(true);
    await first.refresh();
    expect(first.getState().betaEnabled).toBe(true);
    online.onLine = false;
    const restored = provider(read);
    await (restored as any).accept(user);
    expect(restored.getState().betaEnabled).toBe(true);
    expect(reads).toBe(2);
    online.onLine = true;
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(false);
    expect(restored.getState().account?.account_id).toBe("generation-1");
    expect(cache.size).toBe(0);
    online.onLine = false;
    const revoked = provider(read);
    await (revoked as any).accept(user);
    expect(revoked.getState().betaEnabled).toBe(false);
    expect(cache.size).toBe(0);
  });
});

test("clears local state on changed or unverified email", async () => {
  await withBetaAccount(async ({ user, online, cache, provider }) => {
    for (const change of [{ email: "other@example.test" }, { emailVerified: false }]) {
      const current = provider(async () => true);
      online.onLine = true;
      await (current as any).accept(user);
      expect(current.getState().betaEnabled).toBe(true);
      online.onLine = false;
      const previous = { email: user.email, emailVerified: user.emailVerified };
      Object.assign(user, change);
      await current.refresh();
      expect(current.getState().betaEnabled).toBe(false);
      expect(cache.size).toBe(0);
      Object.assign(user, previous);
    }
  });
});

test("invalidates local grant and drops late reads on logout, account switch, and account deletion", async () => {
  for (const action of ["signOut", "switch", "deleteAccount", "external"]) {
    await withBetaAccount(async ({ auth, user, cache, provider, online }) => {
      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<boolean>();
      let reads = 0;
      const current = provider(async () => {
        if (++reads === 1) return true;
        started.resolve();
        return pending.promise;
      });
      await (current as any).accept(user);
      expect(current.getState().betaEnabled).toBe(true);
      const refresh = current.refresh();
      await started.promise;
      if (action === "switch" || action === "external") {
        online.onLine = false;
        const other = action === "external" ? null : { ...user, providerData: [{ providerId: "google.com", uid: "other" }] };
        Object.assign(auth, { currentUser: other });
        const switching = (current as any).accept(other);
        expect(cache.size).toBe(0);
        await switching;
      } else if (action === "signOut") await current.signOut();
      else await current.deleteAccount();
      expect(current.getState().betaEnabled).toBeFalsy();
      expect(cache.size).toBe(0);
      pending.resolve(true);
      await refresh;
      expect(current.getState().betaEnabled).toBeFalsy();
      expect(cache.size).toBe(0);
    });
  }
});

test("permission-denied clears cached beta grant across offline restart while keeping login and recovers on verified true", async () => {
  await withBetaAccount(async ({ provider, user, cache, online }) => {
    let failure = "";
    const read = async () => {
      if (failure === "permission-denied") online.onLine = false;
      if (failure) throw { code: failure };
      return true;
    };
    const current = provider(read);
    await current.signInWith(async () => user);
    expect(current.getState().betaEnabled).toBe(true);
    failure = "permission-denied";
    await current.refresh();
    expect(current.getState().account?.account_id).toBe("generation-1");
    expect(current.getState().notice).toBeUndefined();
    expect(current.getState().betaEnabled).toBe(false);
    expect(cache.size).toBe(0);

    const restored = provider(read);
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(false);
    online.onLine = true;
    failure = "deadline-exceeded";
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(false);
    failure = "";
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(true);
    failure = "deadline-exceeded";
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(true);
  });
});

for (const outcome of ["is pending", "times out", "reconfirms"]) test(`handles overlapping same-account lookups when older betaUsers check is denied and newer lookup ${outcome}`, async () => {
  await withBetaAccount(async ({ provider, user, cache, online }) => {
    const olderStarted = Promise.withResolvers<void>();
    const newerStarted = Promise.withResolvers<void>();
    const denied = Promise.withResolvers<boolean>();
    const next = Promise.withResolvers<boolean>();
    let reads = 0;
    const current = provider(async () => {
      if (++reads === 1) return true;
      if (reads === 2) { olderStarted.resolve(); return denied.promise; }
      newerStarted.resolve();
      return next.promise;
    });
    await current.signInWith(async () => user);
    const older = (current as any).accept(user);
    await olderStarted.promise;
    const newer = current.refresh();
    await newerStarted.promise;
    if (outcome === "reconfirms") next.resolve(true);
    else if (outcome === "times out") next.reject({ code: "deadline-exceeded" });
    if (outcome !== "is pending") await newer;
    denied.reject({ code: "permission-denied" });
    await older;
    const confirmed = outcome === "reconfirms";
    expect(current.getState().betaEnabled).toBe(confirmed);
    expect(cache.size).toBe(confirmed ? 2 : 0);
    if (outcome === "is pending") next.reject({ code: "deadline-exceeded" });
    await newer;
    expect(current.getState().account?.account_id).toBe("generation-1");
    expect(current.getState().betaEnabled).toBe(confirmed);
    online.onLine = false;
    const restored = provider(async () => true);
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(confirmed);
  });
});

for (const timing of ["before cache write", "after cache write"]) test(`re-reads beta grant on marker replacement ${timing} without publishing false or late grant`, async () => {
  await withBetaAccount(async ({ user, provider, cache }) => {
    const published: (boolean | undefined)[] = [];
    let reads = 0;
    const first = provider(async () => {
      if (++reads === 1) {
        const [key] = cache.keys();
        const replace = () => cache.set(key, crypto.randomUUID());
        if (timing === "before cache write") replace();
        else {
          const set = cache.set.bind(cache);
          cache.set = (key, value) => {
            cache.set = set;
            set(key, value);
            replace();
            return cache;
          };
        }
      }
      return true;
    });
    first.subscribe(() => {
      const state = first.getState();
      if (state.account) published.push(state.betaEnabled);
    });
    await first.signInWith(async () => user);
    expect(published).toEqual([true]);
    expect(reads).toBe(2);
    expect(cache.size).toBe(2);
  });
});

for (const cached of [false, true]) test(`delayed positive response cannot restore another tab's revoked cached beta grant after offline restart (cached=${cached})`, async () => {
  await withBetaAccount(async ({ user, cache, online, provider }) => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<boolean>();
    const first = provider(async () => { started.resolve(); return pending.promise; });
    let enabled = true;
    const second = provider(async () => enabled);
    if (cached) await second.signInWith(async () => user);
    const delayed = first.refresh();
    await started.promise;
    if (!cached) await second.signInWith(async () => user);
    expect(second.getState().betaEnabled).toBe(true);
    enabled = false;
    await second.refresh();
    expect(cache.size).toBe(0);
    pending.resolve(true);
    await delayed;
    expect(first.getState().betaEnabled).toBe(false);
    expect(cache.size).toBe(0);
    online.onLine = false;
    const restored = provider(async () => true);
    await restored.refresh();
    expect(restored.getState().betaEnabled).toBe(false);
  });
});

for (const writeFails of [false, true]) test(`prevents a delayed lookup write from restoring beta access after another tab revokes it (writeFails=${writeFails})`, async () => {
  await withBetaAccount(async ({ user, cache, online, provider }) => {
    const other = provider(async () => false);
    const current = provider(async () => {
      const set = cache.set.bind(cache);
      cache.set = (key, value) => {
        (other as any).accept(null);
        if (writeFails) throw new DOMException("", "QuotaExceededError");
        return set(key, value);
      };
      return true;
    });
    await current.signInWith(async () => user);
    expect(current.getState().betaEnabled).toBe(false);
    expect(cache.size).toBe(0);
    online.onLine = false;
    const restored = provider(async () => true);
    await (restored as any).accept(user);
    expect(restored.getState().betaEnabled).toBe(false);
  });
});

test("account purge removes its namespace and claimed originals while preserving another owner", async () => {
  const factory = new IDBFactory();
  const previousIdb = globalThis.indexedDB;
  const previousSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const sessions = new Map<string, string>();
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const views = new Map([["autonavlog.map-viewport.v1.owner-a.last", "a"],
    ["autonavlog.map-viewport.v1.owner-a.project.route", "a"],
    ["autonavlog.map-viewport.v1.owner-ab.last", "b"],
    ["autonavlog.map-viewport.v1.anonymous.last", "anonymous"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return views.size; }, key(index: number) { return [...views.keys()][index] ?? null; },
    removeItem(key: string) { views.delete(key); },
  } });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    removeItem(key: string) { sessions.delete(key); },
  } });
  try {
    const scope = (account_id: string | null) => new IndexedDbProjectRepository(validate, undefined, () => factory,
      { account_id, assertActive() {}, onClose: () => () => {} });
    const anonymous = scope(null), owner = scope("owner-a"), other = scope("owner-b");
    await anonymous.write(record("claimed", true), null, false);
    await anonymous.claimAnonymous("owner-a");
    await anonymous.write(record("unclaimed", true), null, false);
    await owner.write(record("owner-data", true), null, false);
    await other.write(record("other-data", true), null, false);
    sessions.set("autonavlog.working-session.v1.owner-a", "old input");
    await removeLocalAccount("owner-a");
    expect((await scope("owner-a").list()).projects).toHaveLength(0);
    expect((await anonymous.list()).projects.map(row => row.id)).toEqual(["unclaimed"]);
    expect((await other.list()).projects.map(row => row.id)).toEqual(["other-data"]);
    expect(sessions.size).toBe(0);
    expect([...views.keys()]).toEqual(["autonavlog.map-viewport.v1.owner-ab.last", "autonavlog.map-viewport.v1.anonymous.last"]);
  } finally {
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
    if (previousIdb) Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: previousIdb });
    else delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (previousSession) Object.defineProperty(globalThis, "sessionStorage", previousSession);
    else delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
  }
});

test("a remotely retired account cache cannot reopen its Local namespace offline", async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key: string) { return values.get(key) ?? null; },
  } });
  const user = { uid: "firebase-owner", providerData: [{ providerId: "google.com", uid: "offline-owner" }] } as User;
  try {
    values.set("autonavlog.account.current.offline-owner", "account_v1_old");
    expect((await currentAccount(user)).accountId).toBe("account_v1_old");
    values.set("autonavlog.account.current.offline-owner", "retired:account_v1_old");
    await expect(currentAccount(user)).rejects.toThrow("オンライン接続と再認証が必要");
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else delete (globalThis as { navigator?: Navigator }).navigator;
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

test("remote generation change closes an in-flight old owner write before purging its database", async () => {
  const factory = new IDBFactory(), previousIdb = globalThis.indexedDB;
  const previousSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { removeItem() {} } });
  const user = { uid: "firebase-owner", providerData: [{ providerId: "google.com", uid: "google-owner" }] } as User;
  const auth = { currentUser: user } as Auth;
  let changed = false, active = true, change: Promise<void> | undefined;
  const closures = new Set<() => void>();
  const provider = new FirebaseAuthProvider(auth, async (_user, _register, close) => {
    if (!changed) return { accountId: "owner-old", deleting: false };
    close();
    await removeLocalAccount("owner-old");
    return { accountId: "owner-new", deleting: false };
  });
  const context = { account_id: "owner-old", assertActive() { if (!active) throw accountBoundaryClosed(); },
    onClose(fn: () => void) { closures.add(fn); return () => { closures.delete(fn); }; } };
  const repo = new IndexedDbProjectRepository(validate, undefined, () => factory, context);
  const get = IDBObjectStore.prototype.get;
  try {
    await (provider as any).accept(user);
    provider.subscribe(() => {
      if (!provider.getState().account) { active = false; closures.forEach(fn => fn()); }
    });
    await repo.write(record("old", true), null, false);
    changed = true;
    IDBObjectStore.prototype.get = function (...args: Parameters<typeof get>) {
      const request = get.apply(this, args);
      change ??= (provider as any).accept(user);
      return request;
    };
    await expect(repo.write(record("racing", true), null, false)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
    await change;
    expect((await new IndexedDbProjectRepository(validate, undefined, () => factory, context).list().catch(() => null))).toBeNull();
    active = true;
    expect((await new IndexedDbProjectRepository(validate, undefined, () => factory, context).list()).projects).toHaveLength(0);
  } finally {
    IDBObjectStore.prototype.get = get;
    if (previousIdb) Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: previousIdb });
    else delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (previousSession) Object.defineProperty(globalThis, "sessionStorage", previousSession);
    else delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
  }
});

test("all Repository operations isolate anonymous, A and B including Latest cleanup and Last Calculation", async () => {
  const factory = new IDBFactory();
  const scope = (account_id: string | null) => new IndexedDbProjectRepository(validate, undefined, () => factory, { account_id, assertActive() {}, onClose: () => () => {} });
  const anon = scope(null), a = scope("A"), b = scope("B");
  const anonymous = record("anonymous"), secret = record("secret", true), latest = record("A-latest"), foreign = record("B", true);
  await anon.write(anonymous, null, true); await a.write(secret, null, false); await a.write(latest, null, true); await b.write(foreign, null, false);
  expect((await anon.list()).projects.map(row => row.id)).toEqual(["anonymous"]);
  expect((await b.list()).projects.map(row => row.id)).toEqual(["B"]);
  await expect(b.read(secret.id)).rejects.toMatchObject({ code: "LOCAL_PROJECT_UNAVAILABLE" });
  await expect(b.open(secret)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  await expect(b.delete(secret.id, secret.token)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  await expect(b.write(secret, secret.token, false)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  await b.write(record(secret.id, true), null, false); // identical Project ID, different ownership
  await b.open(foreign); await b.delete(secret.id, (await b.read(secret.id)).token);
  expect(await a.read(secret.id)).toEqual(secret);
  expect(await a.read(latest.id)).toEqual(latest);
  expect(await anon.read(anonymous.id)).toEqual(anonymous);
  expect(await scope("A").read(secret.id)).toEqual(secret); // same account reauthentication
});

test("closed account handles reject reads and writes, including an in-flight transaction", async () => {
  const factory = new IDBFactory();
  let active = true;
  const assertActive = () => { if (!active) throw accountBoundaryClosed(); };
  const repository = new IndexedDbProjectRepository(validate, undefined, () => factory, { account_id: "A", assertActive, onClose: () => () => {} });
  const original = record("original", true);
  await repository.write(original, null, false);
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (...args: Parameters<typeof get>) {
    const request = get.apply(this, args);
    request.addEventListener("success", () => { active = false; });
    return request;
  };
  try { await expect(repository.write(record("late"), null, false)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" }); }
  finally { IDBObjectStore.prototype.get = get; }
  await expect(repository.list()).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  await expect(repository.read(original.id)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  await expect(repository.delete(original.id, original.token)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  active = true;
  expect((await repository.list()).projects.map(row => row.id)).toEqual(["original"]);
});

test("account Session cannot hydrate another account; disposing disables old UI persistence", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const platform = { ...browserPlatform, session: { storage, isReload: () => true } };
  const auth = (id: string) => ({ getState: () => ({ account: { account_id: id, displayName: id }, available: true }) }) as AuthProvider;
  const a = createAccountContext(platform, auth("A"));
  a.platform.session.storage.setItem("ignored", "A raw drafts and snapshot");
  const b = createAccountContext(platform, auth("B"));
  const anon = createAccountContext(platform);
  expect(b.platform.session.storage.getItem("ignored")).toBeNull();
  expect(anon.platform.session.storage.getItem("ignored")).toBeNull();
  a.dispose();
  expect(() => a.platform.session.storage.setItem("ignored", "late A write")).toThrow();
  expect(createAccountContext(platform, auth("A"), false).platform.session.isReload()).toBe(false);
  expect(createAccountContext(platform, auth("A")).platform.session.storage.getItem("ignored")).toBeNull();
});

test("disposed Application cannot commit delayed worker output or queued operations", async () => {
  let release!: (value: any) => void;
  let writes = 0;
  const app = new LocalApplication(() => ({ write: async () => { writes++; }, list: async () => ({ projects: [], unavailable: [], tokens: {} }) }) as any,
    () => ({ request: () => new Promise(resolve => { release = resolve; }), dispose() {} }));
  const pending = app.confirmRoute({} as any);
  const queued = app.saveProject("queued");
  await new Promise(resolve => setTimeout(resolve, 0));
  app.dispose(); release({ workingRecovery: { project: record("late").draft } });
  await expect(pending).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  await expect(queued).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  expect(writes).toBe(0);
});

test("SDK startup outage guard preserves terminal responses and unrelated fetches, then restores fetch", async () => {
  const original = globalThis.fetch;
  try {
    for (const status of [429, 500, 503]) {
      globalThis.fetch = async () => Response.json({ error: { message: "INTERNAL_ERROR" } }, { status });
      const fetchBefore = globalThis.fetch;
      await expect(retainAuthDuringOutage(() => fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup"))).rejects.toThrow(TypeError);
      expect(globalThis.fetch).toBe(fetchBefore);
    }
    globalThis.fetch = async () => Response.json({ error: { message: "TOO_MANY_ATTEMPTS_TRY_LATER" } }, { status: 400 });
    await expect(retainAuthDuringOutage(() => fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup"))).rejects.toThrow(TypeError);
    globalThis.fetch = async () => Response.json({ error: { message: "USER_DISABLED" } }, { status: 400 });
    expect((await retainAuthDuringOutage(() => fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup"))).status).toBe(400);
    globalThis.fetch = async () => new Response("unrelated", { status: 503 });
    expect((await retainAuthDuringOutage(() => fetch("https://example.test/weather"))).status).toBe(503);
  } finally { globalThis.fetch = original; }
});


test("closing an account aborts writes after request success but before transaction commit", async () => {
  const factory = new IDBFactory();
  const callbacks = new Set<() => void>();
  let active = true;
  const context = { account_id: "A", assertActive() { if (!active) throw accountBoundaryClosed(); },
    onClose(listener: () => void) { callbacks.add(listener); return () => { callbacks.delete(listener); }; } };
  const repo = new IndexedDbProjectRepository(validate, undefined, () => factory, context);
  const original = record("latest"); await repo.write(original, null, true);
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
    const request = put.apply(this, args);
    request.addEventListener("success", () => { active = false; for (const callback of callbacks) callback(); });
    return request;
  };
  try { await expect(repo.write(record("replacement"), null, true)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" }); }
  finally { IDBObjectStore.prototype.put = put; }
  active = true;
  expect(await repo.read(original.id)).toEqual(original);
  expect((await repo.list()).projects.map(row => row.id)).toEqual(["latest"]);
  expect(callbacks.size).toBe(0);
});


for (const operation of ["list", "read"] as const) test(`closing during async validation rejects Repository ${operation} without exposing data`, async () => {
  const factory = new IDBFactory();
  let active = true, hold = false;
  let release!: () => void;
  const context = { account_id: "A", assertActive() { if (!active) throw accountBoundaryClosed(); }, onClose: () => () => {} };
  const repo = new IndexedDbProjectRepository(async row => {
    if (hold) await new Promise<void>(resolve => { release = resolve; });
    return validate(row);
  }, undefined, () => factory, context);
  const writer = new IndexedDbProjectRepository(validate, undefined, () => factory, context);
  await writer.write(record("secret", true), null, false);
  hold = true;
  const pending = operation === "list" ? repo.list() : repo.read("secret");
  await expect.poll(() => Boolean(release)).toBe(true);
  active = false; release();
  await expect(pending).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
});

test("deletion rejects delayed account checks and token events until cleanup ends", async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  const user = { providerData: [{ providerId: "google.com", uid: "deleting-owner" }] } as User;
  const auth = { currentUser: user } as Auth;
  let resolveDelayed!: (value: { accountId: string; deleting: boolean }) => void;
  let finishCleanup!: () => void;
  let calls = 0, pending = false;
  let cachedOwner = "old-owner";
  const provider = new FirebaseAuthProvider(auth, async (_user, _register, _close, assertCurrent) => {
    calls++;
    if (calls === 2) {
      const identity = await new Promise<{ accountId: string; deleting: boolean }>(resolve => { resolveDelayed = resolve; });
      assertCurrent?.();
      cachedOwner = identity.accountId;
      return identity;
    }
    return { accountId: "old-owner", deleting: pending };
  }, async (_user, _id, close) => {
    pending = true;
    cachedOwner = "retired:old-owner";
    close();
    await new Promise<void>(resolve => { finishCleanup = resolve; });
    throw new Error("cleanup failed");
  });
  try {
    await (provider as any).accept(user);
    const delayed = (provider as any).accept(user);
    const deleting = provider.deleteAccount();
    await expect.poll(() => provider.getState().deletionPending).toBe(true);
    resolveDelayed({ accountId: "old-owner", deleting: false });
    await delayed;
    expect(cachedOwner).toBe("retired:old-owner");
    await (provider as any).accept(user); // onIdTokenChanged after fresh token
    await provider.refresh(); // focus/periodic refresh
    expect(provider.getState().account).toBeNull();
    expect(provider.getState().deletionPending).toBe(true);
    expect(calls).toBe(3);
    await expect(provider.deleteAccount()).rejects.toThrow("既に実行中");
    finishCleanup();
    await expect(deleting).rejects.toThrow("cleanup failed");
    await (provider as any).accept(user);
    expect(provider.getState().account).toBeNull();
    expect(provider.getState().deletionPending).toBe(true);
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete (globalThis as { navigator?: Navigator }).navigator;
  }
});

test("external account switch closes access during deletion preflight and opens only the new owner afterwards", async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  const oldUser = { providerData: [{ providerId: "google.com", uid: "old" }] } as User;
  const newUser = { providerData: [{ providerId: "google.com", uid: "new" }] } as User;
  const auth = { currentUser: oldUser } as Auth;
  let rejectPreflight!: (error: Error) => void;
  let calls = 0;
  const provider = new FirebaseAuthProvider(auth, async user => {
    if (++calls === 2) return new Promise((_resolve, reject) => { rejectPreflight = reject; });
    return { accountId: user === oldUser ? "old-owner" : "new-owner", deleting: false };
  });
  try {
    await (provider as any).accept(oldUser);
    const deleting = provider.deleteAccount();
    expect(provider.getState().account?.account_id).toBe("old-owner");
    const invalidUser = { providerData: [] } as unknown as User;
    (auth as any).currentUser = invalidUser;
    await (provider as any).accept(invalidUser);
    expect(provider.getState().account).toBeNull();
    (auth as any).currentUser = null;
    await (provider as any).accept(null);
    expect(provider.getState().account).toBeNull();
    (auth as any).currentUser = newUser;
    await (provider as any).accept(newUser);
    expect(provider.getState().account).toBeNull();
    rejectPreflight(new Error("preflight failed"));
    await expect(deleting).rejects.toThrow("preflight failed");
    expect(provider.getState().account?.account_id).toBe("new-owner");
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete (globalThis as { navigator?: Navigator }).navigator;
  }
});

test("lifecycle checks an invalidated lookup before accessing cached ownership", async () => {
  const user = { providerData: [{ providerId: "google.com", uid: "invalidated" }] } as User;
  let asserted = false;
  await expect(currentAccount(user, false, () => {}, () => {
    asserted = true;
    throw accountBoundaryClosed();
  })).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
  expect(asserted).toBe(true);
});

test("successful deletion retains its completion notice after its own logout", async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  const user = { providerData: [{ providerId: "google.com", uid: "completed" }] } as User;
  const auth = { currentUser: user } as Auth;
  const provider = new FirebaseAuthProvider(auth,
    async () => ({ accountId: "old-owner", deleting: false }), async (_user, _id, close) => { close(); });
  provider.signOut = async () => {
    (auth as any).currentUser = null;
    (provider as any).publish({ account: null, available: true });
  };
  try {
    await (provider as any).accept(user);
    await provider.deleteAccount();
    expect(provider.getState().account).toBeNull();
    expect(provider.getState().notice).toContain("NavMateアカウントを削除しました");
    expect(provider.getState().deletionPending).toBeUndefined();
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete (globalThis as { navigator?: Navigator }).navigator;
  }
});

for (const logoutFails of [false, true]) test(`deleted account ends Firebase authentication; persistence failure=${logoutFails}`, async () => {
  const user = { providerData: [{ providerId: "google.com", uid: "deleted" }], getIdToken: async () => "token" } as unknown as User;
  let failure = logoutFails, lookups = 0;
  const auth = { currentUser: user as User | null, async signOut() {
    if (failure) throw new Error("storage unavailable");
    this.currentUser = null;
  } } as unknown as Auth;
  const provider = new FirebaseAuthProvider(auth, async () => {
    lookups++;
    throw new Error("ACCOUNT_DELETED");
  });
  await (provider as any).accept(user);
  expect(provider.getState().account).toBeNull();
  if (logoutFails) {
    expect(provider.getState().signOutPending).toBe(true);
    expect(provider.getState().notice).toContain("ログアウト状態を保存できませんでした");
    await (provider as any).accept(user);
    await provider.refresh();
    expect(lookups).toBe(1);
    failure = false;
    await provider.signOut();
  } else {
    await (provider as any).accept(null); // initial SDK notification after startup logout
    expect(provider.getState().notice).toBe("このNavMateアカウントは削除されました。");
  }
  expect(auth.currentUser).toBeNull();
});
