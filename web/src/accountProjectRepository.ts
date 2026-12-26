import { atProjectStage, invalidProjectRecord, reportProjectFailure } from "./projectStorageDiagnostics";
import { ApplicationError } from "./application";
import { IndexedDbProjectRepository, type LocalProjectRecord, type LocalAccountContext, type ReplacedLatest, type ResumeFrom } from "./localProjectRepository";
import { deletionState, type SyncProject, type SyncMutation, type ConflictChoice } from "./accountSync";
import type { WorkingRecovery } from "./types";

interface SyncMetadata {
  baseVersion: string | null;
  baseRevision: number;
  value: SyncProject;
  dirty: boolean;
  conflict?: SyncProject;
  group: string;
  sent?: SyncMutation;
  resolutionCopyId?: string;
  resumeFrom?: ResumeFrom;
  replacedToken?: string | null;
  importPending?: boolean;
}
type ProjectWriter = Pick<IDBObjectStore, "add" | "put" | "delete">;
type Row = LocalProjectRecord & { sync?: SyncMetadata };
const conflict = () => new ApplicationError("他の端末の変更と競合しています。内容を選択してください。", "PROJECT_REVISION_CONFLICT");
const unavailable = () => new ApplicationError("このプロジェクトは利用できません。", "LOCAL_PROJECT_UNAVAILABLE");
const signature = (rows: Row[]) => JSON.stringify(rows.map(row => [
  row.id, row.token, row.sync?.baseVersion, row.sync?.value?.version,
  row.sync?.conflict?.version, row.sync?.dirty, row.sync?.group, row.sync?.sent?.value.version,
]));

function confirmedActive(row: Row) {
  const sync = row.sync;
  return !!sync && sync.dirty === false && !sync.sent && !sync.conflict && !sync.importPending &&
    sync.value?.deletion === "ACTIVE" && sync.value.id === row.id &&
    typeof sync.baseVersion === "string" && !!sync.baseVersion && sync.value.version === sync.baseVersion &&
    Number.isSafeInteger(sync.baseRevision) && sync.baseRevision > 0 && sync.value.revision === sync.baseRevision;
}
function sameConfirmedVersion(row: Row | undefined, value: SyncProject) {
  return !!row && confirmedActive(row) && row.id === value.id && value.deletion === "ACTIVE" &&
    row.sync!.baseRevision === value.revision && row.sync!.baseVersion === value.version;
}

// Account namespace keeps the existing #124 record and transaction store. Sync
// metadata is outside the domain record and is never passed to Python or UI.
export class AccountProjectRepository extends IndexedDbProjectRepository {
  onCommit: () => void = () => {};
  changed: () => void = () => {};
  private loaded = new Map<string, Row>();
  constructor(validate: (raw: unknown) => Promise<LocalProjectRecord>, context: LocalAccountContext,
    readonly deviceId: string, private readonly cleanCalculation: (record: LocalProjectRecord, copyId?: string) => Promise<LocalProjectRecord>,
    factory?: () => IDBFactory) {
    super(validate, undefined, factory, context);
  }
  private row(record: LocalProjectRecord, previous?: Row): Row {
    return { ...record, sync: { baseVersion: previous?.sync?.baseVersion ?? null, baseRevision: previous?.sync?.baseRevision ?? 0,
      value: { id: record.id, version: crypto.randomUUID(), revision: (previous?.sync?.baseRevision ?? 0) + 1, record,
        latestDeviceId: record.checkpoint ? null : this.deviceId, deletion: "ACTIVE", undoUntil: null },
      dirty: true, group: crypto.randomUUID(), sent: previous?.sync?.sent, importPending: !record.checkpoint && previous?.sync?.importPending } };
  }
  private async rows(): Promise<Row[]> {
    const raw = await this.safe(() => this.transaction("readonly", (_store, rows) => rows as Row[]));
    return raw;
  }
  private async decode(row: Row): Promise<LocalProjectRecord> {
    const { sync: _sync, ...record } = row;
    try {
      const valid = await this.validate(record);
      this.context?.assertActive();
      return valid;
    } catch (error) {
      this.forgetSummary(row.id);
      throw error;
    }
  }
  private async change<T>(action: (store: ProjectWriter, rows: Row[]) => T) {
    let modified = false;
    const result = await this.safe(() => this.transaction("readwrite", (store, rows) => {
      modified = false;
      return action({
        add: value => { modified = true; return store.add(value); },
        put: value => { modified = true; return store.put(value); },
        delete: key => { modified = true; return store.delete(key); },
      }, rows as Row[]);
    }), true);
    if (modified) this.onCommit();
    return result;
  }
  async initialize(imported: LocalProjectRecord[], stageLatest = false) {
    // Existing #184 account copies enter the outbox without changing their tokens.
    const originals = await this.rows();
    const valid = new Map<string, LocalProjectRecord>();
    for (const row of originals) {
      if (!row.sync) try { valid.set(row.id, await this.decode(row)); } catch { /* preserve corruption */ }
    }
    await this.change((store, rows) => {
      if (signature(originals) !== signature(rows)) throw conflict();
      const ids = new Set(rows.map(row => row.id));
      for (const row of rows) {
        if (!row.sync && valid.has(row.id)) store.put(this.row(valid.get(row.id)!));
        // Older clients retained the anonymous Latest hold after an explicit save.
        if (row.sync?.importPending && row.sync.dirty && row.checkpoint && row.sync.value?.latestDeviceId === null) {
          store.put({ ...row, sync: { ...row.sync, importPending: false } });
        }
      }
      for (const record of imported) if (!ids.has(record.id)) {
        if (!stageLatest && !record.checkpoint && rows.some(row => !row.checkpoint && (!row.sync || (row.sync.value.latestDeviceId === this.deviceId && deletionState(row.sync.value) === "ACTIVE")))) continue;
        const next = this.row(record);
        next.sync!.importPending = stageLatest && !record.checkpoint;
        store.put(next); ids.add(record.id);
      }
    });
  }
  private visibleRows(rows: Row[]) {
    return rows.filter(row => !(row.sync?.importPending && this.importCollision(row, rows)) &&
      (!row.sync || deletionState(row.sync.value) === "ACTIVE"));
  }
  async list() {
    return this.listRows(this.visibleRows(await this.rows()), row => this.decode(row), confirmedActive);
  }
  async addImported(records: LocalProjectRecord[], savedVersions: string) {
    const valid = await Promise.all(records.map(record => this.validate(record)));
    const additions = valid.map(record => this.row(record));
    await this.change((store, rows) => {
      if (rows.some(row => row.sync?.conflict) || this.savedVersions(this.visibleRows(rows)) !== savedVersions) throw conflict();
      for (const row of additions) store.add(row);
    });
    for (const record of valid) this.rememberRecord(record);
    this.changed();
  }
  async read(id: string, remember = true) {
    const row = await this.readRow<Row>(id);
    if (!row || (row.sync && deletionState(row.sync.value) !== "ACTIVE")) throw unavailable();
    const record = await this.decode(row);
    if (remember) this.loaded.set(id, structuredClone(row));
    return record;
  }
  async readWorking(id: string, token: string) {
    const loaded = this.loaded.get(id);
    return loaded?.token === token ? this.decode(loaded) : this.read(id);
  }
  async captureWorking(id: string, token: string) {
    const current = await this.readRow<Row>(id);
    const row = current?.token === token && (!current.sync || deletionState(current.sync.value) === "ACTIVE")
      ? current : this.loaded.get(id);
    if (!row || row.token !== token || !row.sync) return undefined;
    return { accountId: this.context!.account_id, token, checkpoint: row.checkpoint,
      baseVersion: row.sync.baseVersion, baseRevision: row.sync.baseRevision };
  }
  async restoreWorking(recovery: WorkingRecovery) {
    const { project, durableToken, repositoryRecovery } = recovery;
    if (!project || !durableToken) return;
    const current = await this.readRow<Row>(project.id);
    if (current?.token === durableToken && current.sync && deletionState(current.sync.value) === "ACTIVE" &&
      (!repositoryRecovery || current.sync.baseVersion === (repositoryRecovery as { baseVersion?: unknown }).baseVersion)) {
      this.loaded.set(project.id, current); return;
    }
    const base = repositoryRecovery as { accountId?: string; token?: string; checkpoint?: LocalProjectRecord["checkpoint"]; baseVersion?: string | null; baseRevision?: number } | undefined;
    if (!base || base.accountId !== this.context!.account_id || base.token !== durableToken ||
      !(base.baseVersion === null || typeof base.baseVersion === "string") || base.checkpoint === undefined || !Number.isSafeInteger(base.baseRevision)) return;
    const record = await this.validate({ schemaVersion: 2, id: project.id, token: durableToken,
      draft: project, checkpoint: base.checkpoint, lastCalculation: recovery.last_calculation ?? null,
      updatedAt: project.updated_at });
    this.context!.assertActive();
    const row = this.row(record);
    row.sync!.baseVersion = base.baseVersion; row.sync!.baseRevision = base.baseRevision!;
    this.loaded.set(project.id, row);
  }
  private replaced(row: Row | undefined, token: string) {
    return row?.sync?.replacedToken === token && row.token === token && !row.checkpoint &&
      row.sync.value.latestDeviceId === this.deviceId && row.sync.value.deletion === "DELETED";
  }
  override async wasReplaced(id: string, token: string) {
    return this.replaced(await this.readRow<Row>(id), token);
  }
  protected override recoveryFor(raw: unknown) {
    const row = raw as Row | undefined;
    if (!row?.sync?.resumeFrom || row.sync.value?.record?.id !== row.id ||
        (deletionState(row.sync.value) !== "ACTIVE" && !this.replaced(row, row.token))) return;
    const source = row.sync.resumeFrom;
    return typeof source === "string"
      ? { id: row.id, token: source, record: row.sync.value.record }
      : source.record?.id === row.id ? source : undefined;
  }
  private discardLatest(store: ProjectWriter, rows: Row[], except: string, group: string) {
    const merged = new Set<string>();
    for (const row of rows) if (row.id !== except && !row.checkpoint && row.sync &&
      row.sync.value.latestDeviceId === this.deviceId && deletionState(row.sync.value) === "ACTIVE") {
      if (row.sync.conflict) throw conflict();
      if (row.sync.dirty && row.sync.group !== group) merged.add(row.sync.group);
      // Update the transaction snapshot so the peer pass cannot restore an ACTIVE row.
      row.sync.replacedToken = row.token;
      row.sync.value.deletion = "DELETED";
      row.sync.value.version = crypto.randomUUID(); row.sync.value.revision = row.sync.baseRevision + 1;
      row.sync.dirty = true; row.sync.group = group;
      store.put(row);
    }
    // Commit unsent peers (including earlier deletions) with the new Latest.
    for (const peer of rows) {
      if (peer.id !== except && peer.sync?.dirty && merged.has(peer.sync.group)) {
        peer.sync.group = group;
        store.put(peer);
      }
    }
  }
  async write(record: LocalProjectRecord, expectedToken: string | null, replaceLatest: boolean, predecessor?: ReplacedLatest, sessionCandidates?: ReplacedLatest[]) {
    const valid = await this.validate(record);
    const written = await this.change((store, rows) => {
      if (rows.some(row => row.sync?.conflict)) throw conflict();
      const old = rows.find(row => row.id === record.id);
      let prior = this.recoveryFor(old);
      if (predecessor) {
        const previous = rows.find(row => row.id === predecessor.id);
        if (!previous?.sync || !this.replaced(previous, predecessor.token) || old || expectedToken !== null) throw conflict();
        prior = this.recoveryFor(previous);
        delete previous.sync.resumeFrom;
        previous.sync.replacedToken = null;
        store.put(previous);
      }
      const loaded = this.loaded.get(record.id);
      if (old?.sync?.replacedToken !== undefined) throw conflict();
      const remoteChanged = loaded?.token === expectedToken && (old?.token !== expectedToken || (old?.sync && deletionState(old.sync.value) !== "ACTIVE")) && old?.sync && !old.sync.dirty && loaded.sync?.baseVersion !== old.sync.baseVersion;
      if (!remoteChanged && ((old?.token ?? null) !== expectedToken || (old?.sync && deletionState(old.sync.value) !== "ACTIVE"))) throw conflict();
      const next = this.row(valid, remoteChanged ? loaded : old);
      const resumeFrom = this.continuationForWrite(valid, sessionCandidates, predecessor ?? old, prior);
      if (resumeFrom) next.sync!.resumeFrom = resumeFrom;
      if (remoteChanged) next.sync!.conflict = old.sync!.value;
      // Keep earlier atomic local operations in the same remote commit.
      if (old?.sync?.dirty) next.sync!.group = old.sync.group;
      if (replaceLatest) this.discardLatest(store, rows, record.id, next.sync!.group);
      store.put(next);
      return next;
    });
    this.rememberRecord(valid);
    this.loaded.set(record.id, written);
    this.changed();
  }
  async open(record: LocalProjectRecord, expectedToken = record.token) {
    const valid = await this.validate(record);
    const opened = await this.change((store, rows) => {
      if (rows.some(row => row.sync?.conflict)) throw conflict();
      const old = rows.find(row => row.id === record.id);
      if (!old || old.token !== expectedToken || (old.sync && deletionState(old.sync.value) !== "ACTIVE")) throw conflict();
      const changed = record.token !== expectedToken;
      const next = changed ? this.row(valid, old) : old;
      const group = old.sync?.dirty ? old.sync.group : next.sync?.group ?? crypto.randomUUID();
      if (changed) {
        const prior = this.recoveryFor(old);
        if (prior) next.sync!.resumeFrom = prior;
        next.sync!.group = group;
        store.put(next);
      }
      this.discardLatest(store, rows, record.id, group);
      return next;
    });
    this.loaded.set(record.id, structuredClone(opened));
    this.changed();
  }
  async delete(id: string, expectedToken: string | null) {
    await this.change((store, rows) => {
      if (rows.some(row => row.sync?.conflict)) throw conflict();
      const row = rows.find(row => row.id === id);
      if (!row || row.token !== expectedToken || !row.sync || deletionState(row.sync.value) !== "ACTIVE") throw conflict();
      const next = structuredClone(row);
      next.sync!.value = { ...next.sync!.value, deletion: "PENDING_DELETE", undoUntil: Date.now() + 10_000, version: crypto.randomUUID(), revision: next.sync!.baseRevision + 1 };
      next.sync!.dirty = true;
      store.put(next);
    });
    this.changed();
  }
  async undo(id: string) {
    await this.change((store, rows) => {
      const row = rows.find(row => row.id === id);
      if (!row?.sync || deletionState(row.sync.value) !== "PENDING_DELETE" || row.sync.conflict) throw unavailable();
      const next = structuredClone(row);
      next.sync!.value = { ...next.sync!.value, deletion: "ACTIVE", undoUntil: null, version: crypto.randomUUID(), revision: next.sync!.baseRevision + 1 };
      next.sync!.dirty = true; store.put(next);
    });
  }
  async status(imported: LocalProjectRecord[] = []) {
    const rows = await this.rows();
    const ids = new Set(rows.map(row => row.id));
    const imports = imported.filter(record => !ids.has(record.id) ||
      rows.some(row => row.id === record.id && row.sync?.importPending && this.importCollision(row, rows)))
      .map(row => ({ id: row.id, name: row.draft.name || "Latest" }));
    return { imports, conflicts: rows.filter(row => row.sync?.conflict).map(row => ({ id: row.id, name: row.draft?.name || "Latest" })),
      undo: rows.filter(row => row.sync && deletionState(row.sync.value) === "PENDING_DELETE").map(row => ({ id: row.id, name: row.draft?.name || "Latest", until: row.sync!.value.undoUntil! })) };
  }
  private importCollision(row: Row, rows: Row[]) {
    return rows.some(other => other.id !== row.id && !other.checkpoint && other.sync &&
      !other.sync.importPending && other.sync.value.latestDeviceId === this.deviceId &&
      deletionState(other.sync.value) === "ACTIVE");
  }
  async confirmImports() {
    await this.change((store, rows) => {
      for (const row of rows) if (row.sync?.importPending &&
        (deletionState(row.sync.value) !== "ACTIVE" || row.checkpoint || !this.importCollision(row, rows))) {
        store.put({ ...row, sync: { ...row.sync, importPending: false } });
      }
    });
  }
  async importLatest(record: LocalProjectRecord, name: string | null) {
    const snapshot = await this.readRow<Row>(record.id);
    if (snapshot && !snapshot.sync?.importPending) return;
    const copy = snapshot ? await this.decode(snapshot) : structuredClone(record);
    if (name !== null) {
      copy.draft.name = name.trim().slice(0, 60) || "route";
      copy.draft.revision += 1;
      copy.draft.updated_at = new Date().toISOString();
      copy.draft.metadata.project_name_auto = false;
      copy.checkpoint = structuredClone(copy.draft);
      copy.token = crypto.randomUUID();
    }
    const valid = await this.validate(copy);
    await this.change((store, rows) => {
      const current = rows.find(row => row.id === valid.id);
      if (current?.token !== snapshot?.token || current?.sync?.importPending !== snapshot?.sync?.importPending) throw conflict();
      const next = this.row(valid);
      if (name === null) next.sync!.value.deletion = "DELETED";
      store.put(next);
    });
    this.changed();
  }
  async pending(): Promise<SyncMutation[][]> {
    await this.change((store, rows) => {
      for (const row of rows) if (row.sync && !row.sync.conflict && !row.sync.sent &&
        row.sync.value.deletion === "PENDING_DELETE" && deletionState(row.sync.value) === "DELETED") {
        store.put({ ...row, sync: { ...row.sync, dirty: true, value: {
          ...row.sync.value, deletion: "DELETED", version: crypto.randomUUID(), revision: row.sync.baseRevision + 1,
        } } });
      }
    });
    const groups = new Map<string, SyncMutation[]>();
    const rows = await this.rows();
    const blocked = new Set(rows.filter(row => row.sync?.conflict || row.sync?.importPending).map(row => row.sync!.group));
    // Replay in-flight versions before sending any later members of the group.
    // Otherwise a retried ACTIVE version and its successor can both become Latest.
    const replaying = new Set(rows.filter(row => row.sync?.sent).map(row => row.sync!.group));
    for (const row of rows) if (row.sync?.dirty && !blocked.has(row.sync.group)) {
      if (!row.sync.sent && replaying.has(row.sync.group)) continue;
      const group = groups.get(row.sync.group) ?? [];
      group.push(row.sync.sent ?? { expectedVersion: row.sync.baseVersion, value: row.sync.value }); groups.set(row.sync.group, group);
    }
    const sendable: SyncMutation[][] = [];
    for (const group of groups.values()) {
      try {
        // Replay can include records queued by an older client. Keep an invalid
        // group intact locally; splitting it could retire its previous Latest.
        for (const mutation of group) {
          await this.validate(mutation.value.record);
        }
        this.context?.assertActive();
        sendable.push(group);
      } catch (error) {
        if (!invalidProjectRecord(error)) throw error;
      }
    }
    return sendable;
  }
  async markSending(mutations: SyncMutation[]): Promise<boolean> {
    return this.change((store, rows) => {
      if (mutations.some(mutation => {
        const sync = rows.find(row => row.id === mutation.value.id)?.sync;
        return !sync || !sync.dirty || sync.conflict || sync.importPending ||
          sync.baseVersion !== mutation.expectedVersion ||
          (sync.sent?.value.version ?? sync.value.version) !== mutation.value.version;
      })) return false;
      for (const mutation of mutations) {
        const row = rows.find(row => row.id === mutation.value.id)!;
        store.put({ ...row, sync: { ...row.sync!, sent: mutation } });
      }
      return true;
    });
  }
  private async invalidLocalCopy(row: Row) {
    try { await this.decode(row); return false; }
    catch (error) {
      this.context?.assertActive();
      reportProjectFailure("local-read", error);
      return invalidProjectRecord(error);
    }
  }
  private async cloudRecord(value: SyncProject) {
    return atProjectStage("cloud-validation", async () => {
      const record = await this.validate(value.record);
      if (value.id !== record.id) throw new ApplicationError("保存データの内容が不正です。", "LOCAL_PROJECT_RECORD_INVALID");
      return { ...value, record };
    });
  }

  // Both paths compare the confirmed envelope and the editor's token inside the IDB write transaction.
  private repair(store: ProjectWriter, current: Row | undefined, observed: Row, value: SyncProject) {
    if (!current || current.token !== observed.token || !sameConfirmedVersion(current, value)) return false;
    store.put({ ...value.record, sync: { ...current.sync!, value } });
    return true;
  }
  async retrieve(id: string, fetch: () => Promise<SyncProject | null>, stillCurrent: () => boolean) {
    const observed = await this.readRow<Row>(id);
    if (!observed || !confirmedActive(observed) || !await this.invalidLocalCopy(observed)) return false;
    const remote = await atProjectStage("cloud-fetch", fetch);
    this.context?.assertActive();
    if (!remote || !sameConfirmedVersion(observed, remote)) return false;
    const value = await this.cloudRecord(remote);
    return atProjectStage("receive-write", () => this.safe(() => this.transaction("readwrite", (store, rows) =>
      stillCurrent() && this.repair(store, rows[0] as Row | undefined, observed, value), id), true));
  }

  async receive(remote: SyncProject[], { allowInvalidActive = false, stillCurrent = () => true }: { allowInvalidActive?: boolean; stillCurrent?: () => boolean } = {}) {
    const validated: SyncProject[] = [];
    const unreadable = new Set<string>();
    const snapshot = new Map((await this.rows()).map(row => [row.id, row]));
    const repairs = new Map<string, Row>();
    for (const value of remote) {
      try {
        validated.push(await this.cloudRecord(value));
        const old = snapshot.get(value.id);
        if (old && sameConfirmedVersion(old, value) && await this.invalidLocalCopy(old)) repairs.set(value.id, old);
      } catch (error) {
        // A malformed active record must not hide other Projects. A tombstone
        // or infrastructure failure is not safe to ignore.
        if (!allowInvalidActive || value.deletion !== "ACTIVE" ||
          !invalidProjectRecord(error)) throw error;
        unreadable.add(value.id);
      }
    }
    const repaired = await atProjectStage("receive-write", () => this.change((store, rows) => {
      const ids: string[] = [];
      for (const value of validated) {
        const old = rows.find(row => row.id === value.id);
        if (old && !old.sync) continue; // No confirmed base for this pre-sync local copy.
        const observed = snapshot.get(value.id);
        if (observed?.sync && value.revision <= observed.sync.baseRevision) {
          const candidate = repairs.get(value.id);
          if (candidate && stillCurrent() && this.repair(store, old, candidate, value)) ids.push(value.id);
          continue;
        }
        if (old?.sync && value.revision <= old.sync.baseRevision) continue;
        if (old?.sync && deletionState(old.sync.value) === "DELETED" && deletionState(value) === "DELETED"
            && old.sync.value.version !== value.version) {
          // Independent expiry writes have the same terminal meaning. Adopt the
          // committed tombstone instead of offering to copy deleted content.
          store.put({ ...value.record, sync: { baseVersion: value.version, baseRevision: value.revision, value, dirty: false, group: crypto.randomUUID() } });
        } else if (old?.sync?.dirty) {
          // A committed write whose acknowledgement was lost is recognized by its
          // idempotency version. Newer local edits keep their original base.
          if (old.sync.value.version === value.version) {
            store.put({ ...old, sync: { ...old.sync, baseVersion: value.version, baseRevision: value.revision, dirty: false, conflict: undefined, sent: undefined } });
          } else if (old.sync.sent?.value.version === value.version) {
            store.put({ ...old, sync: { ...old.sync, baseVersion: value.version, baseRevision: value.revision, value: { ...old.sync.value, revision: value.revision + 1 }, sent: undefined, conflict: undefined } });
          } else if (old.sync.baseVersion !== value.version) {
            store.put({ ...old, sync: { ...old.sync, conflict: value, sent: undefined } });
          }
        } else if (!old || old.sync?.baseVersion !== value.version) {
          const resumeFrom = old?.sync && deletionState(old.sync.value) === "ACTIVE" && deletionState(value) === "ACTIVE"
            ? this.recoveryFor(old) : undefined;
          store.put({ ...value.record, sync: { baseVersion: value.version, baseRevision: value.revision, value,
            dirty: false, group: crypto.randomUUID(), ...(resumeFrom && { resumeFrom }) } });
        }
      }
      return ids;
    }));
    return { unreadable, repaired };
  }
  async acknowledge(mutations: SyncMutation[]) {
    await this.change((store, rows) => {
      for (const mutation of mutations) {
        const old = rows.find(row => row.id === mutation.value.id);
        if (!old?.sync) continue;
        // Editing while a network request is outstanding remains Local-first.
        if (old.sync.baseVersion !== mutation.expectedVersion) continue;
        store.put({ ...old, sync: { ...old.sync, baseVersion: mutation.value.version, baseRevision: mutation.value.revision,
          value: { ...old.sync.value, revision: mutation.value.revision + (old.sync.value.version !== mutation.value.version ? 1 : 0) },
          dirty: old.sync.value.version !== mutation.value.version, conflict: undefined, sent: undefined } });
      }
    });
  }
  async resolve(id: string, choice: ConflictChoice): Promise<string> {
    const snapshot = await this.rows();
    const old = snapshot.find(row => row.id === id);
    if (!old?.sync?.conflict) throw conflict();
    const remote = old.sync.conflict;
    const stagedCopy = snapshot.find(row => row.id === old.sync!.resolutionCopyId && row.sync?.dirty && row.sync.baseVersion === null);
    const local = await this.cleanCalculation(await this.decode(stagedCopy ?? old), stagedCopy ? id : undefined);
    const remoteRecord = await this.cleanCalculation(remote.record);
    const copyId = choice === "both" ? stagedCopy?.id ?? crypto.randomUUID() : id;
    const copy = choice === "both" ? await this.cleanCalculation(local, copyId) : local;
    await this.change((store, rows) => {
      if (signature(snapshot) !== signature(rows)) throw conflict();
      const group = crypto.randomUUID();
      if (stagedCopy) store.delete(stagedCopy.id);
      for (const row of rows) if (row.id !== id && row.id !== stagedCopy?.id && row.sync?.dirty && row.sync.group === old.sync!.group) {
        store.put({ ...row, sync: { ...row.sync, group, sent: undefined } });
      }
      // Adopting a deleted remote never resurrects its identity. Local content
      // can still be preserved with 'both'.
      if (choice === "local" && deletionState(remote) === "DELETED") throw new ApplicationError("同期先では削除済みです。両方残すでこの端末の内容を保存してください。", "PROJECT_DELETED");
      const originalRecord = { ...(choice === "local" ? local : remoteRecord), token: crypto.randomUUID() };
      if (choice === "local") {
        originalRecord.draft.revision = Math.max(local.draft.revision, remoteRecord.draft.revision) + 1;
        if (originalRecord.checkpoint) originalRecord.checkpoint.revision = originalRecord.draft.revision;
      }
      const value: SyncProject = { ...(choice === "local" ? old.sync!.value : remote), record: originalRecord, version: crypto.randomUUID(), revision: remote.revision + 1 };
      store.put({ ...originalRecord, sync: { baseVersion: remote.version, baseRevision: remote.revision, value, dirty: true, group, resolutionCopyId: choice === "both" ? copyId : undefined } });
      if (choice === "both") {
        const newRow = this.row(copy);
        // A retained conflict copy is a normal saved Project, never a second Latest.
        newRow.checkpoint = structuredClone(copy.draft);
        newRow.sync!.value.record = { ...copy, checkpoint: newRow.checkpoint };
        newRow.sync!.value.latestDeviceId = null;
        newRow.sync!.group = group;
        store.put(newRow);
      }
    });
    return copyId;
  }
}
