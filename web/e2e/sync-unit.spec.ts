import { expect, test } from "@playwright/test";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { AccountProjectRepository } from "../src/accountProjectRepository";
import { IndexedDbProjectRepository, type LocalProjectRecord } from "../src/localProjectRepository";
import { deletionState, type SyncMutation, type SyncProject } from "../src/accountSync";
import { decodeSession, emptyCheckPointDraft, writeSession } from "../src/applicationSession";
import { initialPlanningForm } from "../src/forms";
import { LocalApplication } from "../src/localApplication";
import { AccountSyncController } from "../src/accountSyncController";
import { ApplicationError } from "../src/application";
import type { Project } from "../src/types";

const validate = async (raw: unknown) => {
  const value = structuredClone(raw) as LocalProjectRecord;
  if (!value.draft || value.draft.id !== value.id || (value.checkpoint && value.checkpoint.revision !== value.draft.revision)) {
    throw new ApplicationError("invalid record", "LOCAL_PROJECT_RECORD_INVALID");
  }
  return value;
};
function record(id = crypto.randomUUID(), saved = true): LocalProjectRecord {
  const draft = { id, revision: 0, name: id, status: "DRAFT", metadata: {}, updated_at: new Date().toISOString() } as Project;
  return { schemaVersion: 2, id, token: crypto.randomUUID(), draft, checkpoint: saved ? structuredClone(draft) : null,
    lastCalculation: { sentinel: "calculation" }, updatedAt: draft.updated_at };
}
const edit = (row: LocalProjectRecord, name: string) => ({ ...structuredClone(row), token: crypto.randomUUID(), draft: { ...row.draft, name } });
class TestAccountRepository extends AccountProjectRepository {
  async stored(id: string) {
    return this.transaction("readonly", (_store, rows) => rows[0] as LocalProjectRecord & {
      sync: { value: SyncProject; baseVersion: string; baseRevision: number; dirty: boolean }
    }, id);
  }
  async seed(raw: unknown) {
    await this.transaction("readwrite", store => { store.put(raw); });
  }
}
function repo(device: string, factory = new IDBFactory(), account = "account-a", validator = validate) {
  let active = true;
  const callbacks = new Set<() => void>();
  const context = { account_id: account, assertActive() { if (!active) throw Error("closed"); },
    onClose(fn: () => void) { callbacks.add(fn); return () => { callbacks.delete(fn); }; } };
  const repository = new TestAccountRepository(validator, context, device, async (raw, id) => {
    const value = structuredClone(raw);
    if (id) { value.id = id; value.draft.id = id; value.draft.revision = 0; if (value.checkpoint) { value.checkpoint.id = id; value.checkpoint.revision = 0; } }
    return value;
  }, () => factory);
  return { repository, close() { active = false; callbacks.forEach(fn => fn()); } };
}
class Remote {
  rows = new Map<string, SyncProject>();
  async commit(mutations: SyncMutation[]) {
    const conflicts = mutations.filter(m => {
      const current = this.rows.get(m.value.id);
      return current?.version !== m.value.version && ((current?.version ?? null) !== m.expectedVersion ||
        (current && deletionState(current) === "DELETED" && deletionState(m.value) !== "DELETED"));
    }).map(m => this.rows.get(m.value.id)!);
    if (conflicts.length) return { committed: false as const, conflicts };
    mutations.forEach(m => this.rows.set(m.value.id, structuredClone(m.value)));
    return { committed: true as const };
  }
  async sync(local: AccountProjectRepository) {
    for (const mutations of await local.pending()) {
      await local.markSending(mutations);
      const result = await this.commit(mutations);
      if (result.committed) await local.acknowledge(mutations); else await local.receive(result.conflicts);
    }
    await local.receive([...this.rows.values()]);
  }
}
test("union, full Last Calculation, fresh device offline copies and account isolation", async () => {
  const a = repo("A").repository, factory = new IDBFactory(), b = repo("B", factory).repository, remote = new Remote();
  const first = record(), second = record();
  await a.write(first, null, false); await b.write(second, null, false);
  await remote.sync(a); await remote.sync(b); await remote.sync(a);
  expect((await a.list()).projects).toHaveLength(2);
  expect((await b.read(first.id)).lastCalculation).toEqual(first.lastCalculation);
  const reopened = repo("B", factory).repository;
  expect((await reopened.list()).projects).toHaveLength(2);
  expect((await repo("B", factory, "account-b").repository.list()).projects).toHaveLength(0);
});
test("Latest moves only on edit; own open discards durably, another device's Latest survives", async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote();
  const aLatest = record(undefined, false), bLatest = record(undefined, false), saved = record();
  aLatest.draft.flight_date = "2026-11-05";
  saved.draft.flight_date = "2026-04-10";
  saved.checkpoint!.flight_date = "2026-06-20";
  aLatest.draft.departure_airport_id = saved.draft.departure_airport_id = "RJFS";
  aLatest.draft.destination_airport_id = saved.draft.destination_airport_id = "RJFM";
  saved.checkpoint!.departure_airport_id = "RJFM";
  saved.checkpoint!.destination_airport_id = "RJFS";
  await a.write(aLatest, null, true); await a.write(saved, null, false); await b.write(bLatest, null, true);
  await remote.sync(a); await remote.sync(b); await remote.sync(a);
  expect((await a.list()).projects).toHaveLength(3);
  expect((await b.list()).projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: aLatest.id, flightDate: "2026-11-05", departureAirportId: "RJFS", destinationAirportId: "RJFM" }),
    expect.objectContaining({ id: saved.id, flightDate: "2026-06-20", departureAirportId: "RJFM", destinationAirportId: "RJFS" }),
  ]));
  await b.open(await b.read(aLatest.id));
  await remote.sync(b);
  expect(remote.rows.get(aLatest.id)?.latestDeviceId).toBe("A");
  expect(deletionState(remote.rows.get(bLatest.id)!)).toBe("DELETED");
  const loaded = await b.read(aLatest.id);
  await b.write(edit(loaded, "B edit"), loaded.token, true); await remote.sync(b); await remote.sync(a);
  expect(remote.rows.get(aLatest.id)?.latestDeviceId).toBe("B");
  await a.open(await a.read(saved.id)); await remote.sync(a);
  expect(deletionState(remote.rows.get(aLatest.id)!)).toBe("ACTIVE");
  await b.open(await b.read(saved.id)); await remote.sync(b);
  expect(deletionState(remote.rows.get(aLatest.id)!)).toBe("DELETED");
});
test("stale remote revision autosaves locally, blocks further edits and keeps both atomically", async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const aRead = await a.read(original.id), bRead = await b.read(original.id);
  await a.write(edit(aRead, "remote"), aRead.token, false); await remote.sync(a);
  await b.write(edit(bRead, "local"), bRead.token, false); await remote.sync(b);
  expect((await b.status()).conflicts).toHaveLength(1);
  expect((await b.read(original.id)).draft.name).toBe("local");
  await expect(b.write(edit(bRead, "more"), bRead.token, false)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  const copyId = await b.resolve(original.id, "both");
  const groups = await b.pending(); expect(groups).toHaveLength(1); expect(groups[0]).toHaveLength(2);
  await remote.sync(b);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe("remote");
  expect(remote.rows.get(copyId)?.record.draft).toMatchObject({ id: copyId, name: "local", revision: 0 });
  expect((await b.status()).conflicts).toHaveLength(0);
});
test("remote refresh while an open Project is clean does not reject the first local autosave", async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const before = await b.read(original.id), current = await a.read(original.id);
  await a.write(edit(current, "remote update"), current.token, false); await remote.sync(a); await remote.sync(b);
  expect((await b.readWorking(original.id, before.token)).draft.name).toBe(original.draft.name);
  await b.write(edit(before, "local update"), before.token, false);
  expect((await b.read(original.id)).draft.name).toBe("local update");
  expect((await b.status()).conflicts).toHaveLength(1);
});
test("durable deletion, Undo, expiry without tab, offline stale resurrection prevented", async () => {
  const factory = new IDBFactory(), a = repo("A", factory).repository, b = repo("B").repository, remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const stale = await b.read(original.id);
  await a.delete(original.id, original.token); await remote.sync(a); await remote.sync(b);
  expect((await b.list()).projects).toHaveLength(0);
  await a.undo(original.id); await remote.sync(a); expect(deletionState(remote.rows.get(original.id)!)).toBe("ACTIVE");
  await a.delete(original.id, original.token); await remote.sync(a);
  const deadline = remote.rows.get(original.id)!.undoUntil!;
  const now = Date.now; Date.now = () => deadline + 1;
  try {
    expect(deletionState(remote.rows.get(original.id)!)).toBe("DELETED");
    const restart = repo("A", factory).repository;
    expect((await restart.status()).undo).toHaveLength(0);
    await expect(restart.undo(original.id)).rejects.toMatchObject({ code: "LOCAL_PROJECT_UNAVAILABLE" });
    await b.write(edit(stale, "stale offline"), stale.token, false);
    await remote.sync(b);
    expect(deletionState(remote.rows.get(original.id)!)).toBe("DELETED");
    expect((await b.status()).conflicts).toHaveLength(1);
  } finally { Date.now = now; }
});
test("lost commit acknowledgement survives restart and newer local edits", async () => {
  const factory = new IDBFactory(), a = repo("A", factory).repository, remote = new Remote(), original = record();
  await a.write(original, null, false);
  const [sent] = await a.pending(); await a.markSending(sent!); await remote.commit(sent!);
  await a.write(edit(original, "second"), original.token, false);
  const restart = repo("A", factory).repository; await remote.sync(restart); await remote.sync(restart);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe("second");
  expect((await restart.status()).conflicts).toHaveLength(0);
});
test("anonymous claim is durable, hidden from anonymous/B, interrupted import resumes for A", async () => {
  const factory = new IDBFactory(), anonymous = new IndexedDbProjectRepository(validate, undefined, () => factory);
  const one = record(); await anonymous.write(one, null, false);
  const claimed = await anonymous.claimAnonymous("account-a");
  expect((await anonymous.list()).projects).toHaveLength(0);
  expect(await anonymous.claimAnonymous("account-b")).toEqual([]);
  expect(await anonymous.claimAnonymous("account-a")).toEqual(claimed);
  await expect(anonymous.write(edit(one, "stale anonymous"), one.token, false)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  const account = repo("A", factory).repository; await account.initialize(claimed);
  expect((await account.list()).projects).toHaveLength(1);
});
test("anonymous Latest collision preserves account Latest until named save or discard", async () => {
  const account = repo("A").repository, existing = record(undefined, false), imported = record(undefined, false);
  await account.write(existing, null, true); await account.initialize([imported]);
  expect((await account.status([imported])).imports).toHaveLength(1);
  expect((await account.list()).projects.map(p => p.id)).toEqual([existing.id]);
  await account.importLatest(imported, "Imported");
  expect((await account.read(imported.id)).checkpoint?.name).toBe("Imported");
  expect((await account.list()).projects.filter(p => p.kind === "LATEST").map(p => p.id)).toEqual([existing.id]);
  const discarded = record(undefined, false); await account.importLatest(discarded, null);
  await account.initialize([discarded]); expect((await account.status([discarded])).imports).toHaveLength(0);
  expect((await account.list()).projects).toHaveLength(2);
});

test("own sync acknowledgement never conflicts with the next edit", async () => {
  const a = repo("A").repository, remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a);
  const second = edit(original, "second");
  await a.write(second, original.token, false); await remote.sync(a);
  await a.write(edit(second, "third"), second.token, false); await remote.sync(a);
  expect((await a.status()).conflicts).toHaveLength(0);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe("third");
});

test("first sync unions cloud Latest before importing an anonymous Latest on the same device", async () => {
  const account = repo("A").repository, remote = new Remote();
  const previous = record(undefined, false), anonymous = record(undefined, false);
  const old = repo("A").repository;
  await old.write(previous, null, true); await remote.sync(old);
  const controller = new AccountSyncController(account,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => [...remote.rows.values()], commit: m => remote.commit(m),
      subscribe: () => () => {}, dispose() {} }), async () => [anonymous]);
  try {
    await controller.run();
    expect(controller.getState().imports.map(p => p.id)).toEqual([anonymous.id]);
    expect((await account.list()).projects.map(p => p.id)).toEqual([previous.id]);
    expect(remote.rows.has(anonymous.id)).toBe(false);
    await controller.importLatest(anonymous.id, "Imported");
    await controller.run();
    expect(remote.rows.get(anonymous.id)?.record.checkpoint?.name).toBe("Imported");
    expect(remote.rows.get(previous.id)?.latestDeviceId).toBe("A");
  } finally { controller.dispose(); }
});

test("reload retains the old checkpoint and autosaves before a remote revision conflict", async () => {
  const factory = new IDBFactory(), a = repo("A").repository, b = repo("B", factory).repository, remote = new Remote();
  const original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const loaded = await b.read(original.id);
  const baseline = await b.captureWorking(original.id, loaded.token);
  const saved = edit(original, "new remote save"); saved.draft.revision = 1;
  saved.checkpoint = structuredClone(saved.draft);
  await a.write(saved, original.token, false); await remote.sync(a); await remote.sync(b);
  const reloaded = repo("B", factory).repository;
  await reloaded.restoreWorking({ version: 1, project: loaded.draft, durableToken: loaded.token,
    repositoryRecovery: baseline, last_calculation: loaded.lastCalculation } as any);
  const working = await reloaded.readWorking(original.id, loaded.token);
  expect(working.checkpoint?.revision).toBe(0);
  await reloaded.write(edit(working, "local after reload"), loaded.token, false);
  expect((await reloaded.read(original.id)).draft.name).toBe("local after reload");
  expect((await reloaded.status()).conflicts).toHaveLength(1);
});

for (const choice of ["local", "remote", "both"] as const) test("resolution retry retains one atomic choice: " + choice, async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const base = await b.read(original.id);
  let current = await a.read(original.id);
  await a.write(edit(current, "remote first"), current.token, false); await remote.sync(a);
  await b.write(edit(base, "local"), base.token, false); await remote.sync(b);
  const firstCopy = await b.resolve(original.id, "both");
  current = await a.read(original.id);
  await a.write(edit(current, "remote again"), current.token, false); await remote.sync(a);
  await remote.sync(b);
  expect((await b.status()).conflicts).toHaveLength(1);
  const selected = await b.resolve(original.id, choice);
  const groups = await b.pending();
  expect(groups).toHaveLength(1);
  expect(groups[0]).toHaveLength(choice === "both" ? 2 : 1);
  await remote.sync(b);
  expect(remote.rows.size).toBe(choice === "both" ? 2 : 1);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe(choice === "local" ? "local" : "remote again");
  if (choice === "local") {
    expect(selected).toBe(original.id);
    const retained = await b.read(original.id);
    expect(retained.draft.revision).toBe(1);
    expect(retained.checkpoint?.revision).toBe(1);
  }
  if (choice === "both") { expect(selected).toBe(firstCopy); expect(remote.rows.get(selected)?.record.draft.name).toBe("local"); }
});

test("quota and backend outage preserve local writes and retry without idle full downloads", async () => {
  const local = repo("A").repository, remote = new Remote();
  let failure = "resource-exhausted", lists = 0;
  const controller = new AccountSyncController(local,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => { lists++; return [...remote.rows.values()]; },
      commit: async m => { if (failure) throw { code: failure }; return remote.commit(m); },
      subscribe: () => () => {}, dispose() {} }), async () => []);
  try {
    const original = record(); await local.write(original, null, false);
    await controller.run();
    await expect.poll(() => controller.getState().notice).toContain("他の端末");
    expect((await local.read(original.id)).lastCalculation).toEqual(original.lastCalculation);
    const modified = edit(original, "offline edit");
    await local.write(modified, original.token, false);
    failure = "unavailable"; await controller.run();
    expect((await local.read(original.id)).draft.name).toBe("offline edit");
    failure = ""; await controller.run(); await controller.run(); await controller.run();
    expect(remote.rows.get(original.id)?.record.draft.name).toBe("offline edit");
    expect(controller.getState().notice).toBe("");
    expect(lists).toBe(1);
  } finally { controller.dispose(); }
});

test("two tabs cannot pin an obsolete sent mutation over a newer local edit", async () => {
  const factory = new IDBFactory(), a = repo("A", factory).repository, b = repo("A", factory).repository;
  const remote = new Remote(), original = record();
  await a.write(original, null, false);
  const [stale] = await b.pending();
  await remote.sync(a);
  await a.write(edit(original, "newer"), original.token, false);
  expect(await b.markSending(stale!)).toBe(false);
  await remote.sync(b);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe("newer");
});
test("another tab's acknowledgement advances the sent base without a false conflict", async () => {
  const a = repo("A").repository, remote = new Remote(), original = record();
  await a.write(original, null, false);
  const [sent] = await a.pending(); await a.markSending(sent!); await remote.commit(sent!);
  await a.write(edit(original, "newer"), original.token, false);
  await a.receive([...remote.rows.values()]);
  expect((await a.status()).conflicts).toHaveLength(0);
  await remote.sync(a);
  expect(remote.rows.get(original.id)?.record.draft.name).toBe("newer");
});
test("remote tombstone cannot replace the loaded session baseline before reload", async () => {
  const factory = new IDBFactory(), a = repo("A").repository, b = repo("B", factory).repository;
  const remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  const loaded = await b.read(original.id), baseline = await b.captureWorking(original.id, loaded.token);
  await a.delete(original.id, original.token); await remote.sync(a); await remote.sync(b);
  expect(await b.captureWorking(original.id, loaded.token)).toEqual(baseline);
  const reloaded = repo("B", factory).repository;
  await reloaded.restoreWorking({ version: 1, project: loaded.draft, durableToken: loaded.token,
    repositoryRecovery: baseline, last_calculation: loaded.lastCalculation } as any);
  const working = await reloaded.readWorking(original.id, loaded.token);
  await reloaded.write(edit(working, "retained after deletion"), loaded.token, false);
  expect((await reloaded.read(original.id)).draft.name).toBe("retained after deletion");
  expect((await reloaded.status()).conflicts).toHaveLength(1);
});
test("anonymous Latest remains locally editable while initial cloud union is unavailable", async () => {
  const local = repo("A").repository, original = record(undefined, false);
  const controller = new AccountSyncController(local,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => { throw { code: "unavailable" }; }, async () => [original]);
  try {
    await controller.run();
    expect((await local.list()).projects.map(p => p.id)).toEqual([original.id]);
    const row = await local.read(original.id);
    await local.write(edit(row, "offline import edit"), row.token, true);
    expect((await local.read(original.id)).draft.name).toBe("offline import edit");
    expect(await local.pending()).toEqual([]);
    expect(controller.getState().imports).toEqual([]);
  } finally { controller.dispose(); }
});

test("#650 restart releases a named save left import-pending by an earlier client", async () => {
  const factory = new IDBFactory(), local = repo("A", factory).repository;
  const named = record(), latest = record(undefined, false);
  await local.write(named, null, false);
  const stored = await local.stored(named.id);
  await local.seed({ ...stored, sync: { ...stored.sync, importPending: true } });

  const reopened = repo("A", factory).repository;
  await reopened.initialize([latest], true);
  const groups = await reopened.pending();
  expect(groups.map(group => group.map(mutation => mutation.value.id))).toEqual([[named.id]]);
  expect(await reopened.markSending(groups[0]!)).toBe(true);
});

test("a delayed server snapshot cannot roll back an acknowledged autosave", async () => {
  const a = repo("A").repository, remote = new Remote(), first = record();
  await a.write(first, null, false); await remote.sync(a);
  const delayed = structuredClone([...remote.rows.values()]);
  let current = first;
  for (const name of ["second", "third"]) {
    const updated = edit(current, name);
    await a.write(updated, current.token, false); await remote.sync(a); current = updated;
  }
  await a.receive(delayed);
  expect((await a.read(first.id)).draft.name).toBe("third");
  await a.write(edit(current, "fourth"), current.token, false); await remote.sync(a);
  expect(remote.rows.get(first.id)?.record.draft.name).toBe("fourth");
});

test("concurrent expiry converges tombstones without a conflict or a retained copy", async () => {
  const a = repo("A").repository, factory = new IDBFactory(), b = repo("B", factory).repository;
  const remote = new Remote(), original = record();
  await a.write(original, null, false); await remote.sync(a); await remote.sync(b);
  await a.delete(original.id, original.token); await remote.sync(a); await remote.sync(b);
  const now = Date.now; Date.now = () => remote.rows.get(original.id)!.undoUntil! + 1;
  try {
    const [aPending] = await a.pending(), [bPending] = await b.pending();
    expect(aPending![0]!.value.version).not.toBe(bPending![0]!.value.version);
    await remote.sync(a); await remote.sync(b);
    expect((await b.status()).conflicts).toEqual([]);
    expect(await b.pending()).toEqual([]);
    expect((await b.list()).projects).toEqual([]);
    const restarted = repo("B", factory).repository;
    await remote.sync(restarted);
    expect((await restarted.status()).conflicts).toEqual([]);
    expect(remote.rows.size).toBe(1);
    expect(remote.rows.get(original.id)?.deletion).toBe("DELETED");
    await expect(restarted.resolve(original.id, "both")).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  } finally { Date.now = now; }
});

test("invalid anonymous records stay unclaimed and visible as unavailable", async () => {
  const factory = new IDBFactory();
  class SeedRepository extends IndexedDbProjectRepository {
    async seed(raw: unknown) { await this.transaction("readwrite", store => { store.put(raw); }); }
  }
  const anonymous = new SeedRepository(validate, undefined, () => factory);
  const good = record(), invalid = { ...record(), draft: null };
  await anonymous.seed(good); await anonymous.seed(invalid);
  expect((await anonymous.claimAnonymous("account-a")).map(row => row.id)).toEqual([good.id]);
  expect((await anonymous.list()).unavailable).toEqual([invalid.id]);
  expect(await anonymous.claimAnonymous("account-b")).toEqual([]);
});

for (const race of ["edit", "claim"] as const) test("anonymous claim rechecks a concurrent " + race, async () => {
  const factory = new IDBFactory(), other = new IndexedDbProjectRepository(validate, undefined, () => factory);
  const original = record(); await other.write(original, null, false);
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const anonymous = new IndexedDbProjectRepository(async raw => {
    const valid = await validate(raw); enter(); await paused; return valid;
  }, undefined, () => factory);
  const claiming = anonymous.claimAnonymous("account-a");
  await entered;
  if (race === "edit") await other.write(edit(original, "changed"), original.token, false);
  else await other.claimAnonymous("account-b");
  resume();
  expect(await claiming).toEqual([]);
  if (race === "edit") expect((await other.read(original.id)).draft.name).toBe("changed");
  else expect((await other.claimAnonymous("account-b")).map(row => row.id)).toEqual([original.id]);
});

for (const operation of ["replaceLatest", "open"] as const) test("claim after Latest snapshot preserves import recovery during " + operation, async () => {
  const factory = new IDBFactory(), anonymous = new IndexedDbProjectRepository(validate, undefined, () => factory);
  const latest = record(undefined, false), saved = record(), replacement = record(undefined, false);
  await anonymous.write(latest, null, false);
  let entered!: () => void, resume!: () => void;
  const validating = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const claimer = new IndexedDbProjectRepository(async raw => {
    const valid = await validate(raw); entered(); await paused; return valid;
  }, undefined, () => factory);
  // Login snapshots only Latest; the other tab then saves a Project to open.
  const claiming = claimer.claimAnonymous("account-a");
  await validating;
  await anonymous.write(saved, null, false);
  class RacingRepository extends IndexedDbProjectRepository {
    protected override async transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, rows: unknown[]) => T): Promise<T> {
      if (mode === "readwrite") { resume(); await claiming; }
      return super.transaction(mode, action);
    }
  }
  const stale = new RacingRepository(validate, undefined, () => factory);
  // Commit the claim after latestTokens() but before the stale delete transaction.
  await expect(operation === "open" ? stale.open(saved) : stale.write(replacement, null, true))
    .rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  expect((await anonymous.list()).projects.map(row => row.id)).toEqual([saved.id]);
  // No account initialize occurred before the interruption. A fresh instance must
  // still recover the claimed original with its token, draft and Last Calculation.
  const restarted = new IndexedDbProjectRepository(validate, undefined, () => factory);
  const recovered = await restarted.claimAnonymous("account-a");
  expect(recovered.find(row => row.id === latest.id)).toEqual(latest);
  expect(await restarted.claimAnonymous("account-b")).toEqual([]);
  const account = repo("A", factory).repository;
  await account.initialize(recovered, true);
  expect(await account.read(latest.id)).toEqual(latest);
});


test("#358 checkpoint open syncs atomically, retains calculation and conflicts with a concurrent remote edit", async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote();
  const saved = record();
  await a.write(saved, null, false); await remote.sync(a); await remote.sync(b);
  const edited = edit(saved, "Draft");
  await a.write(edited, saved.token, false); await remote.sync(a); await remote.sync(b);
  const read = await b.read(saved.id);
  const restored = { ...read, token: crypto.randomUUID(), draft: structuredClone(read.checkpoint!) };
  await b.open(restored, read.token);
  expect((await b.read(saved.id)).draft).toEqual(saved.checkpoint);
  expect((await b.read(saved.id)).lastCalculation).toEqual(saved.lastCalculation);
  await remote.sync(b); await remote.sync(a);
  expect((await a.read(saved.id)).draft).toEqual(saved.checkpoint);
  // Offline reset cannot silently overwrite a newer remote branch.
  const nextA = edit(await a.read(saved.id), "New remote edit");
  await a.write(nextA, restored.token, false); await remote.sync(a);
  const staleReset = { ...restored, token: crypto.randomUUID() };
  await b.open(staleReset, restored.token); await remote.sync(b);
  expect((await b.status()).conflicts).toHaveLength(1);
  expect(remote.rows.get(saved.id)?.record.draft.name).toBe("New remote edit");
});

test("#358 cancelled preview keeps the loaded account recovery baseline and stale open preserves deletion", async () => {
  const a = repo("A").repository, b = repo("B").repository, remote = new Remote();
  const saved = record();
  await a.write(saved, null, false); await remote.sync(a); await remote.sync(b);
  const read = await b.read(saved.id);
  const baseline = await b.captureWorking(saved.id, read.token);
  const newer = edit(saved, "Remote");
  await a.write(newer, saved.token, false); await remote.sync(a); await remote.sync(b);
  await b.read(saved.id, false);
  expect(await b.captureWorking(saved.id, read.token)).toEqual(baseline);
  await expect(b.open({ ...read, token: crypto.randomUUID(), draft: read.checkpoint! }, read.token))
    .rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  await a.delete(saved.id, newer.token); await remote.sync(a); await remote.sync(b);
  await expect(b.open({ ...newer, token: crypto.randomUUID(), draft: newer.checkpoint! }, newer.token))
    .rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
});

test("one invalid active record does not block downloads and is not overwritten", async () => {
  const local = repo("A").repository;
  const healthy = record(), invalid = record(), anonymous = record(undefined, false);
  const bad = { ...invalid, draft: { ...invalid.draft, id: crypto.randomUUID() } };
  let rows: SyncProject[] = [
    { id: invalid.id, version: "bad", revision: 2, latestDeviceId: null, record: bad, deletion: "ACTIVE", undoUntil: null },
    { id: healthy.id, version: "good", revision: 1, latestDeviceId: null, record: healthy, deletion: "ACTIVE", undoUntil: null },
  ];
  let writes = 0, changed = () => {};
  const controller = new AccountSyncController(local,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => rows, commit: async () => { writes++; return { committed: true }; },
      subscribe: fn => { changed = fn; return () => {}; }, dispose() {} }), async () => [anonymous]);
  try {
    await controller.run();
    expect((await local.list()).projects.map(project => project.id)).toContain(healthy.id);
    expect((await local.list()).projects.map(project => project.id)).not.toContain(invalid.id);
    expect(controller.getState().notice).toContain("1件");
    expect(writes).toBe(0); // Initial import stays pending until a complete read.
    await local.write(invalid, null, false);
    await controller.run();
    expect(writes).toBe(0);
    rows = rows.map(row => row.id === invalid.id ? { ...row, record: invalid } : row);
    changed();
    await controller.run();
    expect(controller.getState().notice).toBe("");
  } finally { controller.dispose(); }
});

test("an invalid tombstone does not allow a partial snapshot", async () => {
  const local = repo("A").repository, healthy = record(), deleted = record();
  const make = (raw: LocalProjectRecord, deletion: "ACTIVE" | "DELETED"): SyncProject => ({
    id: raw.id, version: crypto.randomUUID(), revision: 1, latestDeviceId: null, record: raw, deletion, undoUntil: null,
  });
  await expect(local.receive([make(healthy, "ACTIVE"), make({
    ...deleted, draft: { ...deleted.draft, id: crypto.randomUUID() },
  }, "DELETED")], { allowInvalidActive: true })).rejects.toMatchObject({ code: "LOCAL_PROJECT_RECORD_INVALID" });
  expect((await local.list()).projects).toHaveLength(0);
});

test("restart preserves a malformed cloud record even when the pending edit matches its base", async () => {
  const factory = new IDBFactory(), local = repo("A", factory).repository, remote = new Remote();
  const original = record(), healthy = record();
  await local.write(original, null, false);
  await remote.sync(local);
  await local.write(edit(original, "offline edit"), original.token, false);
  const cloud = remote.rows.get(original.id)!;
  const damaged = { ...cloud, record: { ...original, draft: { ...original.draft, id: healthy.id } } };
  remote.rows.set(original.id, damaged);
  remote.rows.set(healthy.id, { ...cloud, id: healthy.id, record: healthy });
  const reopened = repo("A", factory).repository;
  const controller = new AccountSyncController(reopened,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => [...remote.rows.values()], commit: m => remote.commit(m),
      subscribe: () => () => {}, dispose() {} }), async () => []);
  try {
    await controller.run();
    expect(remote.rows.get(original.id)).toEqual(damaged);
    expect((await reopened.read(original.id)).draft.name).toBe("offline edit");
    expect((await reopened.read(healthy.id)).id).toBe(healthy.id);
    expect(controller.getState().notice).toContain("1件");
  } finally { controller.dispose(); }
});

test("a malformed active conflict arriving after list does not block an unrelated upload", async () => {
  const local = repo("A").repository, remote = new Remote();
  const pending = record(), other = record();
  await local.write(pending, null, false);
  await local.write(other, null, false);
  let attempts = 0;
  const controller = new AccountSyncController(local,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => [...remote.rows.values()], commit: async mutations => {
      const target = mutations.find(m => m.value.id === pending.id);
      if (target) {
        attempts++;
        remote.rows.set(pending.id, { ...target.value, version: "concurrent",
          record: { ...pending, draft: { ...pending.draft, id: other.id } } });
      }
      return remote.commit(mutations);
    }, subscribe: () => () => {}, dispose() {} }), async () => []);
  try {
    await controller.run();
    await controller.run();
    expect(remote.rows.get(other.id)?.record).toEqual(other);
    expect(remote.rows.get(pending.id)?.version).toBe("concurrent");
    expect(attempts).toBe(1);
    expect(controller.getState().notice).toContain("1件");
  } finally { controller.dispose(); }
});

test("#621 restores an unreadable local copy from the identical committed version", async () => {
  const storage = new IDBFactory(), local = repo("A", storage).repository;
  const original = record(), remote = new Remote();
  await local.write(original, null, false);
  await remote.sync(local);
  await local.seed({ ...await local.stored(original.id), draft: null });
  const reopened = repo("A", storage).repository;
  expect((await reopened.list()).unavailable).toEqual([original.id]);
  await reopened.receive([...remote.rows.values()]);
  expect((await reopened.list()).unavailable).toEqual([]);
  expect(await repo("A", storage).repository.read(original.id)).toEqual(original);
});

async function recoveryFixture() {
  const factory = new IDBFactory(), local = repo("A", factory).repository;
  const original = record(), remote = new Remote();
  await local.write(original, null, false);
  await remote.sync(local);
  const cloud = remote.rows.get(original.id)!;
  const good = await local.stored(original.id);
  const bad = { ...good, draft: null };
  await local.seed(bad);
  return { factory, local, cloud, good, bad };
}

test("#621 healthy local content and sync metadata stay byte-for-byte unchanged", async () => {
  const { local, good, cloud } = await recoveryFixture();
  const valid = { ...good, draft: { ...good.draft, name: "valid local draft" } };
  await local.seed(valid);
  await local.receive([cloud]);
  expect(await local.stored(good.id)).toEqual(valid);
});

test("#621 protected local states survive automatic and individual retrieval", async () => {
  const { local, cloud, bad } = await recoveryFixture();
  const { sync } = bad;
  for (const protectedState of [
    undefined, { ...sync, dirty: true }, { ...sync, sent: { expectedVersion: null, value: cloud } },
    { ...sync, conflict: cloud }, { ...sync, importPending: true },
    { ...sync, value: { ...cloud, deletion: "PENDING_DELETE", undoUntil: Date.now() + 10000 } },
    { ...sync, value: { ...cloud, deletion: "DELETED" } },
    { ...sync, baseRevision: cloud.revision + 1 }, { ...sync, value: { ...cloud, revision: cloud.revision + 1 } },
    { ...sync, baseVersion: "different" },
  ]) {
    const row = { ...bad, sync: protectedState };
    await local.seed(row);
    await local.receive([cloud]);
    let fetched = false;
    expect(await local.retrieve(cloud.id, async () => { fetched = true; return cloud; }, () => true)).toBe(false);
    expect(fetched).toBe(false);
    expect(await local.stored(cloud.id)).toEqual(row);
  }
});

test("#621 invalid, missing, unconfirmed or unreachable cloud leaves a retryable item intact", async () => {
  const { factory, cloud, bad } = await recoveryFixture(), local = repo("B", factory).repository;
  const invalid = { ...cloud, record: { ...cloud.record, draft: { ...cloud.record.draft, id: "mismatch" } } };
  expect((await local.receive([invalid], { allowInvalidActive: true })).unreadable).toEqual(new Set([cloud.id]));
  for (const response of [null, { ...cloud, version: "different" }, { ...cloud, id: "other" },
    { ...cloud, deletion: "DELETED" as const }]) {
    expect(await local.retrieve(cloud.id, async () => response, () => true)).toBe(false);
  }
  await expect(local.retrieve(cloud.id, async () => invalid, () => true)).rejects.toMatchObject({ code: "LOCAL_PROJECT_RECORD_INVALID" });
  await expect(local.retrieve(cloud.id, async () => { throw Error("offline"); }, () => true)).rejects.toThrow("offline");
  expect(await local.retrieve(cloud.id, async () => cloud, () => false)).toBe(false);
  expect(await local.stored(cloud.id)).toEqual(bad);
  expect((await local.list()).issues).toMatchObject([{ id: cloud.id, canRetrieve: true }]);
  expect(await local.retrieve(cloud.id, async () => cloud, () => true)).toBe(true);
  expect(await local.read(cloud.id)).toEqual(cloud.record);
});

test("#621 a temporary worker error leaves local content intact and disables retrieval", async () => {
  const { factory, cloud, bad } = await recoveryFixture();
  const local = repo("B", factory, "account-a", async raw => {
    if (!(raw as LocalProjectRecord).draft) throw new ApplicationError("worker unavailable", "APPLICATION_UNAVAILABLE");
    return validate(raw);
  }).repository;
  await local.receive([cloud]);
  expect((await local.list()).issues).toMatchObject([{ canRetrieve: false }]);
  expect(await local.stored(cloud.id)).toEqual(bad);
});

for (const manual of [false, true]) test(`#621 ${manual ? "individual" : "automatic"} repair rechecks editing, version and account during validation`, async () => {
  for (const race of ["edit", "version", "account"]) {
    const { factory, local, cloud, bad, good } = await recoveryFixture();
    let validating!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { validating = resolve; });
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const session = repo("B", factory, "account-a", async raw => {
      if (!(raw as LocalProjectRecord).draft) { validating(); await paused; }
      return validate(raw);
    });
    const operation = manual ? session.repository.retrieve(cloud.id, async () => cloud, () => true)
      : session.repository.receive([cloud]);
    await started;
    if (race === "edit") await local.write(edit(good, "concurrent edit"), good.token, false);
    if (race === "version") await local.seed({ ...bad, sync: { ...good.sync, baseVersion: "changed" } });
    if (race === "account") session.close();
    const expected = await local.stored(cloud.id);
    resume();
    if (race === "account") await expect(operation).rejects.toThrow();
    else await operation;
    expect(await local.stored(cloud.id)).toEqual(expected);
  }
});

test("#621 individual retrieval fetches only the selected project and retains other notices", async () => {
  const { factory, local, cloud, bad } = await recoveryFixture();
  const other = record();
  const otherCloud = { ...cloud, id: other.id, record: other };
  await local.receive([otherCloud]);
  await local.seed({ ...await local.stored(other.id), draft: null });
  const broken = [cloud, otherCloud].map(value => ({ ...value, record: { ...value.record,
    draft: { ...value.record.draft, id: "invalid" } } }));
  const reopened = repo("B", factory).repository;
  const reads: string[] = [];
  let lists = 0;
  const controller = new AccountSyncController(reopened,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({ list: async () => { lists++; return broken; },
      get: async id => { reads.push(id); return cloud; },
      commit: async () => { throw Error("unexpected write"); }, subscribe: () => () => {}, dispose() {} }),
    async () => []);
  try {
    await controller.run();
    expect(controller.getState().unreadableCloud).toHaveLength(2);
    expect(await controller.retrieve(cloud.id)).toBe(true);
    await controller.run();
    expect(reads).toEqual([cloud.id]);
    expect(lists).toBe(1);
    expect(controller.getState().unreadableCloud).toEqual([other.id]);
    expect(controller.getState().notice).toContain("1件");
    expect((await reopened.list()).unavailable).toEqual([other.id]);
    expect((await reopened.read(bad.id)).lastCalculation).toEqual(cloud.record.lastCalculation);
  } finally { controller.dispose(); }
});

test("#621 failed repair transaction preserves the row and logs only its failure stage and kind", async () => {
  const { local, cloud, bad } = await recoveryFixture();
  const put = IDBObjectStore.prototype.put, warn = console.warn;
  const diagnostics: unknown[][] = [];
  try {
    console.warn = (...args) => { diagnostics.push(args); };
    IDBObjectStore.prototype.put = () => { throw new DOMException("private record contents", "UnknownError"); };
    await expect(local.retrieve(cloud.id, async () => cloud, () => true))
      .rejects.toMatchObject({ code: "LOCAL_STORAGE_FAILED" });
  } finally { IDBObjectStore.prototype.put = put; console.warn = warn; }
  expect(diagnostics).toContainEqual(["Project storage", "receive-write/storage"]);
  for (const entry of diagnostics) {
    expect(entry).toEqual(["Project storage", expect.stringMatching(/^(local-read\/record-invalid|receive-write\/storage)$/)]);
  }
  expect(await local.stored(cloud.id)).toEqual(bad);
});

test("#621 publishes successful recovery even if another project's upload fails", async () => {
  const { factory, cloud } = await recoveryFixture();
  const reopened = repo("B", factory).repository;
  await reopened.write(record(), null, false);
  let connected = false;
  const controller = new AccountSyncController(reopened,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({
      list: async () => { if (!connected) throw Error("offline"); return [cloud]; },
      commit: async () => { throw Error("upload failed"); }, subscribe: () => () => {}, dispose() {},
    }), async () => []);
  try {
    expect(controller.getState().initialProjectList).toBe("loading");
    await controller.run();
    expect(controller.getState().initialProjectList).toBe("waiting");
    const before = controller.getState().generation;
    connected = true;
    await controller.run();
    expect((await reopened.list()).unavailable).toEqual([]);
    expect(controller.getState().generation).toBeGreaterThan(before);
    expect(controller.getState().initialProjectList).toBe("received");
    expect(await reopened.pending()).toHaveLength(1);
  } finally { controller.dispose(); }
});

for (const state of ["ACTIVE", "PENDING_DELETE", "DELETED"] as const) {
  test(`an invalid queued ${state} Project stays local while two healthy Projects sync`, async () => {
    const factory = new IDBFactory();
    const original = repo("A", factory);
    const bad = record(), good = [record(), record()];
    bad.draft.metadata = { ui_state: { reference_data_snapshot: {
      departure_airport: { latitude_deg: 91, longitude_deg: 130 },
    } } };
    await original.repository.write(bad, null, false);
    if (state !== "ACTIVE") await original.repository.delete(bad.id, bad.token);
    if (state === "DELETED") {
      const queued = await original.repository.stored(bad.id);
      queued.sync.value.undoUntil = 0;
      await original.repository.seed(queued);
    }
    for (const row of good) await original.repository.write(row, null, false);
    original.close();

    const upgradedValidator: typeof validate = async raw => {
      const row = await validate(raw);
      // The real portable validator is exercised by test_local_persistence.py.
      if (row.draft.metadata.ui_state) throw new ApplicationError("bad airport coordinate", "LOCAL_PROJECT_RECORD_INVALID");
      return row;
    };
    const upgraded = repo("A", factory, "account-a", upgradedValidator);
    const remote = new Remote();
    await remote.sync(upgraded.repository);
    expect([...remote.rows.keys()].sort()).toEqual(good.map(row => row.id).sort());
    const otherDevice = repo("B", undefined, "account-a", upgradedValidator);
    await remote.sync(otherDevice.repository);
    for (const row of good) expect(await otherDevice.repository.read(row.id)).toEqual(row);
    upgraded.close();
    const queued = await repo("A", factory).repository.stored(bad.id);
    expect(queued.sync.dirty).toBe(true);
    expect(queued.sync.value.deletion).toBe(state);
    expect(queued.sync.value.record).toEqual(bad);
  });
}

test("#652 idle status reads and cross-tab Undo", async () => {
  const factory = new IDBFactory(), remote = new Remote();
  const first = repo("A", factory).repository, second = repo("A", factory).repository;
  const projects = Array.from({ length: 8 }, () => record());
  for (const project of projects) await first.write(project, null, false);
  await remote.sync(first);
  let lists = 0, commits = 0;
  const start = (local: AccountProjectRepository) => new AccountSyncController(local,
    { account_id: "account-a", assertActive() {}, onClose() { return () => {}; } },
    async () => ({
      list: async () => { lists++; return [...remote.rows.values()]; },
      commit: async mutations => { commits++; return remote.commit(mutations); },
      subscribe: () => () => {}, dispose() {},
    }), async () => []);
  const viewer = start(first);
  const getAll = IDBObjectStore.prototype.getAll, now = Date.now;
  let writer: AccountSyncController | undefined;
  try {
    await expect.poll(() => viewer.getState().generation).toBeGreaterThanOrEqual(4);
    let reads = 0;
    IDBObjectStore.prototype.getAll = function (...args) {
      reads++;
      return getAll.apply(this, args);
    };
    await new Promise(resolve => setTimeout(resolve, 3000));
    expect({ reads, lists, commits }).toEqual({ reads: 0, lists: 1, commits: 0 });

    writer = start(second);
    await expect.poll(() => writer!.getState().generation).toBeGreaterThanOrEqual(4);
    const project = projects[0]!;
    await second.delete(project.id, project.token);
    await expect.poll(() => writer!.getState().undo.length).toBe(1);
    await expect.poll(() => viewer.getState().undo).toEqual(writer.getState().undo);
    const deadline = viewer.getState().undo[0]!.until;
    writer.dispose();
    writer = undefined;
    Date.now = () => deadline;
    await expect.poll(() => viewer.getState().undo).toEqual([]);
    expect(lists).toBe(2);
  } finally {
    IDBObjectStore.prototype.getAll = getAll;
    Date.now = now;
    writer?.dispose();
    viewer.dispose();
  }
});

for (const account of [false, true]) test(`moves autosave to last edited tab and allows manual save (account=${account})`, async () => {
  const factory = new IDBFactory(), remote = new Remote();
  function tab(name: string) {
    const repository = account ? repo("same", factory).repository : new IndexedDbProjectRepository(validate, undefined, () => factory);
    let working: any = { project: { ...record(undefined, false).draft, name } };
    const app = new LocalApplication(() => repository, () => ({
      async request<T>(operation: string, input?: any) {
        if (operation === "bootstrap") working = input;
        if (operation === "adoptSavedProject") working = input.working;
        if (operation === "updateProject") working.project.name = input.name;
        return { project: structuredClone(working.project), workingRecovery: structuredClone(working) } as T;
      }, dispose() {},
    }));
    const sync = async () => { if (repository instanceof AccountProjectRepository) await remote.sync(repository); };
    const edit = async (name: string) => {
      const result = await app.updateProject({ name } as any);
      await sync();
      return result.workingRecovery!;
    };
    return { app, repository, edit, sync };
  }
  const a = tab("A"), b = tab("B");
  const original = await a.edit("A");
  const second = (await b.app.updateProject({ name: "B" } as any)).workingRecovery!;
  if (b.repository instanceof AccountProjectRepository) {
    const [batch] = await b.repository.pending();
    await b.repository.markSending(batch);
    expect((await remote.commit(batch)).committed).toBe(true);
    await b.repository.receive([...remote.rows.values()]);
    await b.repository.acknowledge(batch);
  }
  const restored = tab("restored");
  await restored.app.bootstrap(original);
  await restored.app.updateSea({} as any);
  expect((await b.repository.list()).projects.map(r => r.id)).toEqual([second.project!.id]);
  const resumed = await restored.edit("A2");
  expect((await b.repository.list()).projects.map(r => r.id)).toEqual([resumed.project!.id]);
  expect((await b.repository.read(resumed.project!.id)).draft.name).toBe("A2");
  await expect(a.edit("stale A")).rejects.toBeInstanceOf(ApplicationError);
  expect((await b.repository.list()).projects.map(r => r.id)).toEqual([resumed.project!.id]);
  await b.app.saveProject("B saved");
  await b.sync();
  expect((await restored.repository.list()).projects.map(r => r.name).sort()).toEqual(["B saved", "Latest"]);
  await restored.app.saveProject("A saved");
  await restored.sync();
  expect((await b.repository.list()).projects.map(r => r.name).sort()).toEqual(["A saved", "B saved"]);
  if (b.repository instanceof AccountProjectRepository) {
    expect((await b.repository.status()).conflicts).toEqual([]);
    expect([...remote.rows.values()].filter(row => row.deletion === "ACTIVE").map(row => row.record.draft.name).sort())
      .toEqual(["A saved", "B saved"]);
  }
});

test("#720 a v3 receipt cannot erase the replacement before acknowledgement", async () => {
  const factory = new IDBFactory(), a = repo("A", factory).repository, remote = new Remote();
  const original = record(undefined, false), other = record(undefined, false);
  await a.write(original, null, true);
  await remote.sync(a);
  await a.write(other, null, true);
  const [batch] = await a.pending();
  expect(await a.markSending(batch!)).toBe(true);
  await remote.commit(batch!);
  await new Promise<void>((resolve, reject) => {
    const open = factory.open("autonavlog.projects.account-a", 3);
    open.onerror = () => { expect(open.error?.name).toBe("VersionError"); resolve(); };
    open.onsuccess = () => { open.result.close(); reject(Error("v3 writer still active")); };
  });
  const reopened = repo("A", factory).repository;
  await reopened.receive([...remote.rows.values()]);
  expect(await reopened.wasReplaced(original.id, original.token)).toBe(true);
  const saved = record();
  await reopened.write(saved, null, false, original);
  await expect(reopened.write(record(), null, false, original)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  expect(await reopened.read(saved.id)).toEqual(saved);
});

test("#722 retiring two active Latest in one conflict group keeps both deletions", async () => {
  const local = repo("A").repository, other = repo("B").repository, remote = new Remote();
  const a = record(undefined, false), b = record(undefined, false), c = record(undefined, false);
  await local.write(a, null, true);
  await remote.sync(local);
  await remote.sync(other);
  await local.write(b, null, true);
  await other.delete(a.id, a.token);
  await remote.sync(other);
  await other.undo(a.id);
  await remote.sync(other);
  await local.receive([...remote.rows.values()]);
  await local.resolve(a.id, "remote");
  await local.write(c, null, true);
  expect((await local.list()).projects.map(row => row.id)).toEqual([c.id]);
  const batches = await local.pending();
  expect(batches).toHaveLength(1);
  expect(batches[0]!.filter(m => m.value.deletion === "DELETED").map(m => m.value.id).sort()).toEqual([a.id, b.id].sort());
  await remote.sync(local);
  expect([...remote.rows.values()].filter(row => row.deletion === "ACTIVE").map(row => row.id)).toEqual([c.id]);
});

test("#722 unsent A to B to A keeps the old deletion and new Latest in one retryable commit", async () => {
  const factory = new IDBFactory(), a = repo("A", factory).repository, remote = new Remote();
  const other = repo("other").repository, untouched = record(undefined, false), saved = record();
  const original = record(undefined, false), b = record(undefined, false), resumed = record(undefined, false);
  await other.write(untouched, null, true);
  await remote.sync(other);
  await a.write(saved, null, false);
  await a.write(original, null, true);
  await remote.sync(a);
  await a.write(b, null, true);
  const [obsolete] = await a.pending();
  await a.write(resumed, null, true, original);
  expect(await a.markSending(obsolete!)).toBe(false);
  const batches = await a.pending();
  expect(batches).toHaveLength(1);
  expect(await a.markSending(batches[0]!)).toBe(true);
  await remote.sync(other);
  expect(await other.read(original.id)).toEqual(original);
  // Interrupt again after the cloud transaction, before local acknowledgement.
  expect((await remote.commit(batches[0]!)).committed).toBe(true);
  await remote.sync(other);
  expect(await other.read(resumed.id)).toEqual(resumed);
  const reopened = repo("A", factory).repository;
  await remote.sync(reopened);
  await remote.sync(reopened);
  expect(await reopened.pending()).toEqual([]);
  expect([...remote.rows.values()].filter(row => row.deletion === "ACTIVE").map(row => row.id).sort())
    .toEqual([saved.id, untouched.id, resumed.id].sort());
  expect(await reopened.wasReplaced(b.id, b.token)).toBe(true);
});

test("#722 a conflict on an earlier deletion holds the replacement until resolution", async () => {
  const local = repo("A").repository, other = repo("B").repository, remote = new Remote();
  const a = record(undefined, false), b = record(undefined, false), c = record(undefined, false);
  await local.write(a, null, true);
  await remote.sync(local);
  await remote.sync(other);
  await local.write(b, null, true);
  await local.write(c, null, true);
  await other.write(edit(a, "remote"), a.token, true);
  await remote.sync(other);
  await remote.sync(local);
  expect(await local.pending()).toEqual([]);
  expect(await local.read(c.id)).toEqual(c);
  expect(remote.rows.has(c.id)).toBe(false);
  await local.resolve(a.id, "local");
  const batches = await local.pending();
  expect(batches).toHaveLength(1);
  expect(batches[0]!.map(m => m.value.id).sort()).toEqual([a.id, b.id, c.id].sort());
  await remote.sync(local);
  expect([...remote.rows.values()].filter(row => row.deletion === "ACTIVE").map(row => row.id)).toEqual([c.id]);
});

for (const account of [false, true]) for (const scenario of [
  "normal", "quota", "new id", "other writer", "initial quota", "transient quota", "staged overwrite", ...(account ? ["remote update"] : []),
])
test(`#721 recover the last committed successor before render (account=${account}, ${scenario})`, async () => {
  const quota = !["normal", "staged overwrite", "transient quota"].includes(scenario);
  const factory = new IDBFactory();
  const open = () => account ? repo("same", factory).repository : new IndexedDbProjectRepository(validate, undefined, () => factory);
  const local = open(), a = record(undefined, false);
  const working = { version: 1 as const, project: a.draft, durableToken: a.token, outcome: null,
    import_result: null, import_filename: null, destination_wind: null, last_calculation: null };
  let raw = "", full = false;
  const storage = { getItem: () => raw, setItem: (_: string, value: string) => {
    if (full) throw new DOMException("full", "QuotaExceededError");
    raw = value;
  }, removeItem: () => { raw = ""; } };
  const snapshot = { version: 1 as const, working, form: initialPlanningForm(), altitudeInputs: {}, navLogDrafts: {},
    vorColumns: [], checkPointDraft: emptyCheckPointDraft(), nodeNameDraft: { id: null, name: "" }, projectDraft: null,
    calculationInputsAreLocallyCurrent: true, pastedKml: "", projectName: "", selectedProjectId: "", pendingKmz: null, selectedKmzDocument: "" };
  const client = () => {
    let state: any;
    return {
      async request<T>(operation: string, input?: any) {
        if (operation === "bootstrap") state = structuredClone(input);
        if (operation === "adoptSavedProject") state = structuredClone(input.working);
        if (operation === "updateAndRecalculate") {
          state.project.name = input.name;
          state.outcome = { project_id: state.project.id, altitude: input.name };
          state.last_calculation = structuredClone({ project: state.project, outcome: state.outcome });
        }
        return structuredClone({ project: state.project, workingRecovery: state }) as T;
      }, dispose() {},
    };
  };
  const reload = async (tab = new LocalApplication(open, client)) => {
    const session = decodeSession(raw);
    return (await tab.bootstrap(session.working, session.continuation, session.recoveryKey)).workingRecovery!;
  };
  await local.write(a, null, true);
  const app = new LocalApplication(() => local, client, undefined, storage);
  await app.bootstrap(working);
  writeSession(snapshot, storage);
  await open().write(record(undefined, false), null, true);
  const update = (name: string) => app.updateAndRecalculate({ name } as any);
  full = scenario === "initial quota" || scenario === "transient quota";
  const first = (await update("1300")).workingRecovery!;
  if (full) {
    expect(decodeSession(raw).continuation).toBeUndefined();
    expect(await reload()).toMatchObject(first);
    const original = raw;
    writeSession(snapshot, { ...storage, setItem: (_, value) => { raw = value; } });
    expect((await reload()).project!.id).toBe(a.id);
    raw = original;
  }
  expect(first.project!.id).not.toBe(a.id);
  full = quota;
  if (scenario === "new id") {
    const fresh = { ...storage };
    const reopened = new LocalApplication(open, client, undefined, fresh);
    const recovered = await reload(reopened);
    expect(writeSession({ ...snapshot, working: recovered }, fresh)).toBe(false);
    await open().write(record(undefined, false), null, true);
    const response = await reopened.updateAndRecalculate({ name: "1400" } as any);
    expect(response.continuedFrom).toEqual([a.id, first.project!.id]);
    const continued = response.workingRecovery!;
    expect(continued.project!.id).not.toBe(first.project!.id);
    expect(await reload()).toMatchObject(continued);
    const latest = (await reopened.updateAndRecalculate({ name: "1500" } as any)).workingRecovery!;
    expect(await reload()).toMatchObject(latest);
    expect(await open().readContinuation(a.id, first.durableToken!)).toBeUndefined();
    await open().delete(latest.project!.id, latest.durableToken!);
    expect((await reload()).project!.id).toBe(a.id);
    return;
  }
  const committed = ({ project, durableToken, outcome, last_calculation }: typeof first) =>
    ({ project, durableToken, outcome, last_calculation });
  if (scenario === "transient quota") {
    expect(writeSession(snapshot, storage)).toBe(true);
    const saved = await open().read(first.project!.id);
    await open().write(edit(saved, "1800"), saved.token, true);
    expect(await reload()).toMatchObject(committed(first));
    return;
  }
  const second = (await update("1400")).workingRecovery!;
  expect(second.project!.id).toBe(first.project!.id);
  expect(second.durableToken).not.toBe(first.durableToken);
  writeSession(snapshot, storage); // The UI is still displaying A.
  if (quota && scenario !== "initial quota") expect(decodeSession(raw).continuation?.next.durableToken).toBe(first.durableToken);
  let expected = committed(second);
  expect(await reload()).toMatchObject(expected);
  const reader = open(), saved = await reader.read(second.project!.id);
  expect(saved).not.toHaveProperty("resumeFrom");
  await reader.open(saved);
  if (scenario === "remote update" && local instanceof AccountProjectRepository) {
    const device = repo("B").repository, remote = new Remote();
    await remote.sync(local);
    await remote.sync(device);
    const other = edit(await device.read(saved.id), "1800");
    await device.write(other, saved.token, true);
    await remote.sync(device);
    await remote.sync(local);
    expect(await local.read(saved.id)).toEqual(other);
    expect(await reload()).toMatchObject(expected);
    await device.delete(other.id, other.token);
    await remote.sync(device);
    await remote.sync(local);
    expect((await reload()).project!.id).toBe(a.id);
    return;
  }
  if (scenario === "other writer" || scenario === "staged overwrite") {
    const other = edit(saved, "1800");
    other.lastCalculation = null;
    await reader.write(other, saved.token, true);
    expect(await reload()).toMatchObject(expected);
    expect(await reader.read(other.id)).toEqual(other);
    await reader.delete(other.id, other.token);
    expect((await reload()).project!.id).toBe(a.id);
    return;
  }
  local.write = async () => { throw new ApplicationError("failed", "LOCAL_STORAGE_FAILED"); };
  await expect(update("1500")).rejects.toMatchObject({ code: "LOCAL_STORAGE_FAILED" });
  expect(await reload()).toMatchObject(expected);
  if (quota) {
    const fresh = { ...storage };
    const reopened = new LocalApplication(open, client, undefined, fresh);
    const recovered = await reload(reopened);
    expect(recovered).toMatchObject(second);
    expect(writeSession({ ...snapshot, working: recovered }, fresh)).toBe(false);
    expect((await open().read(second.project!.id)).token).toBe(second.durableToken);
    expected = committed((await reopened.updateAndRecalculate({ name: "1600" } as any)).workingRecovery!);
    expect(expected.project!.name).toBe("1600");
    expect(expected.project!.id).toBe(second.project!.id);
    expect(await reload()).toMatchObject(expected);
  }
  const other = record(undefined, false);
  await open().write(other, null, true);
  await open().delete(other.id, other.token);
  // Deleting the other tab's Latest must not invalidate this tab's own work.
  const restored = new LocalApplication(open, client);
  expect(await reload(restored)).toMatchObject(expected);
  expect((await open().list()).projects).toEqual([]);
  await restored.saveProject("Recovered");
  const { projects } = await open().list();
  expect(projects.map(row => row.name)).toEqual(["Recovered"]);
  expect(projects[0]!.id).not.toBe(other.id);
  await expect(open().read(other.id)).rejects.toMatchObject({ code: "LOCAL_PROJECT_UNAVAILABLE" });
});

for (const account of [false, true]) test(`#721 quota recovery stays bound to this tab and commit (account=${account})`, async () => {
  const factory = new IDBFactory();
  const local = account ? repo("same", factory).repository : new IndexedDbProjectRepository(validate, undefined, () => factory);
  const first = record(undefined, false), second = edit(first, "1400"), third = edit(second, "1500");
  await local.write(first, null, true);
  const candidates = [{ id: first.id, token: first.token }];
  await local.write(second, first.token, true, undefined, candidates);
  await local.write(third, second.token, true, undefined, candidates);
  expect(await local.readContinuation(first.id, first.token)).toEqual(third);
  expect(await local.readContinuation(first.id, "unrelated")).toBeUndefined();
  if (local instanceof AccountProjectRepository) {
    expect((await local.pending()).flat().find(m => m.value.id === first.id)?.value.record).toEqual(third);
  }
  await local.delete(third.id, third.token);
  expect(await local.readContinuation(first.id, first.token)).toBeUndefined();
});

for (const account of [false, true]) test(`#721 only the committed continuation recovers across another replacement (account=${account})`, async () => {
  const factory = new IDBFactory(), remote = new Remote();
  const open = () => account ? repo("same", factory).repository : new IndexedDbProjectRepository(validate, undefined, () => factory);
  const local = open();
  const sync = async () => { if (local instanceof AccountProjectRepository) await remote.sync(local); };
  const a = record(undefined, false), b = record(undefined, false), latest = record(undefined, false);
  const recovery = (row: LocalProjectRecord) => ({
    version: 1 as const, durableToken: row.token, project: row.draft, last_calculation: row.lastCalculation,
    import_result: null, import_filename: null, outcome: null, destination_wind: null,
  });
  const session = recovery(a);
  const pending = { id: a.id, token: a.token, next: recovery(latest) };
  const reload = async (candidate = pending, previous = session) => {
    const app = new LocalApplication(() => open(), () => {
      let working: any;
      return {
        async request<T>(operation: string, input?: any) {
          if (operation === "bootstrap") working = input;
          if (operation === "adoptSavedProject") working = input.working;
          return { project: working.project, workingRecovery: structuredClone(working) } as T;
        }, dispose() {},
      };
    });
    return { app, state: await app.bootstrap(previous, candidate) };
  };
  await local.write(a, null, true);
  await sync();
  await local.write(b, null, true);
  // A candidate by itself must not advance the session before the commit.
  expect((await reload()).state.project).toEqual(a.draft);
  latest.lastCalculation = { project: latest.draft, outcome: { project_id: latest.id } };
  pending.next = recovery(latest);
  await local.write(latest, null, true, a);
  await sync();
  expect((await reload({ ...pending, token: "different" })).state.project).toEqual(a.draft);
  expect((await reload()).state.project).toEqual(latest.draft);
  const nextB = record(undefined, false);
  await local.write(nextB, null, true, b);
  await sync();
  const first = await reload(), retry = await reload();
  expect(first.state.workingRecovery).toMatchObject(pending.next);
  expect((await local.list()).projects.map(row => row.id)).toEqual([nextB.id]);
  await first.app.saveProject("A");
  await expect(retry.app.saveProject("duplicate")).rejects.toBeInstanceOf(ApplicationError);
  expect((await local.list()).projects.map(row => row.name).sort()).toEqual(["A", "Latest"]);
  expect((await reload()).state.project).toEqual(a.draft);
  await local.delete(nextB.id, nextB.token);
  const deleted = { id: b.id, token: b.token, next: recovery(nextB) };
  const reloadDeleted = async () => expect((await reload(deleted, recovery(b))).state.project).toEqual(b.draft);
  await reloadDeleted();
  if (local instanceof TestAccountRepository) {
    const tombstone = await local.stored(nextB.id);
    tombstone.sync.value.undoUntil = 0;
    await local.seed(tombstone);
    await sync();
    expect(await local.wasReplaced(nextB.id, nextB.token)).toBe(false);
    await reloadDeleted();
  }
});

test("#722 replay the outstanding A edit before retiring A and activating its successor", async () => {
  const a = repo("A").repository, remote = new Remote();
  const first = record(undefined, false), b = record(undefined, false), resumed = record(undefined, false);
  await a.write(first, null, true);
  await remote.sync(a);
  const edited = edit(first, "A before interruption");
  await a.write(edited, first.token, true);
  const [sent] = await a.pending();
  expect(await a.markSending(sent!)).toBe(true);
  await a.write(b, null, true);
  await a.write(resumed, null, true, edited);
  const active = () => [...remote.rows.values()].filter(row => row.deletion === "ACTIVE").map(row => row.id);
  await remote.sync(a);
  expect(active()).toEqual([first.id]);
  await remote.sync(a);
  expect(active()).toEqual([resumed.id]);
  expect(await a.pending()).toEqual([]);
});
