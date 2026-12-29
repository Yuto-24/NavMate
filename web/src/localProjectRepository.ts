import { evictWeatherCache } from "./browserStorage";
import { ApplicationError } from "./application";
import { invalidProjectRecord, reportProjectFailure } from "./projectStorageDiagnostics";
import type { UnavailableProject, Project, SavedProject, WorkingRecovery } from "./types";

export interface LocalProjectRecord {
  schemaVersion: 2;
  id: string;
  token: string;
  checkpoint: Project | null;
  draft: Project;
  lastCalculation: WorkingRecovery["last_calculation"];
  updatedAt: string;
}
export interface LocalProjectRepository {
  claimAnonymous?(accountId: string): Promise<LocalProjectRecord[]>;
  addImported(records: LocalProjectRecord[], savedVersions: string): Promise<void>;
  list(): Promise<{ savedVersions: string; projects: SavedProject[]; unavailable: string[]; issues?: UnavailableProject[]; tokens: Record<string, string> }>;
  captureWorking?(id: string, token: string): Promise<unknown>;
  restoreWorking?(recovery: WorkingRecovery): Promise<void>;
  readContinuation?(id: string, token: string, recoveryKey?: string): Promise<LocalProjectRecord | undefined>;
  wasReplaced?(id: string, token: string): Promise<boolean>;
  readWorking?(id: string, token: string): Promise<LocalProjectRecord>;
  read(id: string, remember?: boolean): Promise<LocalProjectRecord>;
  write(record: LocalProjectRecord, expectedToken: string | null, replaceLatest: boolean, predecessor?: ReplacedLatest, sessionCandidates?: ReplacedLatest[]): Promise<void>;
  open(record: LocalProjectRecord, expectedToken?: string): Promise<void>;
  delete(id: string, expectedToken: string | null): Promise<void>;
}
export interface ReplacedLatest { id: string; token: string; recoveryKey?: string }
type ResumeSnapshot = ReplacedLatest & { record: LocalProjectRecord };
export type ResumeFrom = string | ResumeSnapshot;
type AnonymousRow = LocalProjectRecord & { claimedAccount?: string; resumeFrom?: ResumeFrom };
type Replacement = { id: string; replacedToken: string; recovery?: AnonymousRow | ResumeSnapshot };
function projectRecord({ resumeFrom: _resumeFrom, ...record }: AnonymousRow) { return record; }
function isReplacement(row: unknown): row is Replacement {
  return !!row && typeof row === "object" && "replacedToken" in row && typeof row.replacedToken === "string"
    && "id" in row && typeof row.id === "string" && (Object.keys(row).length === 2 || ("recovery" in row && Object.keys(row).length === 3));
}

export interface LocalAccountContext {
  account_id: string | null;
  storage_id?: string | null;
  assertActive(): void;
  onClose(listener: () => void): () => void;
}
export type LocalProjectRepositoryFactory = (
  validate: (record: unknown) => Promise<LocalProjectRecord>, context?: LocalAccountContext,
  cleanCalculation?: (record: LocalProjectRecord, copyId?: string) => Promise<LocalProjectRecord>,
) => LocalProjectRepository;
export const LOCAL_DATABASE = "autonavlog.projects";
// A one-way writer boundary, independent of the portable record's schemaVersion.
// v3 writers can erase the replacement token during eviction or sync receipt.
export const LOCAL_DATABASE_VERSION = 4;
export const storageFailure = () => new ApplicationError(
  "端末への保存に失敗しました。空き容量やブラウザの保存設定を確認して再試行してください。", "LOCAL_STORAGE_FAILED");
// Compare only transaction identity/version markers. Invalid structured-clone payloads
// (for example cyclic objects or BigInt) must not poison other Projects' writes.
const rowVersions = (rows: unknown[]) => JSON.stringify(rows.map(raw => {
  const row = raw as Partial<LocalProjectRecord> & { claimedAccount?: unknown };
  return [String(row.id), typeof row.token === "string" ? row.token : null, row.checkpoint === null,
    typeof row.claimedAccount === "string" ? row.claimedAccount : null];
}));
const conflict = () => new ApplicationError(
  "別のタブでプロジェクトが更新または削除されています。編集内容を確認してから開き直してください。", "PROJECT_REVISION_CONFLICT");
const unavailable = (id: string) => new ApplicationError(
  "このProjectの保存データを読み込めません。元データは保持されています。", "LOCAL_PROJECT_UNAVAILABLE", { projectId: id });

export class IndexedDbProjectRepository implements LocalProjectRepository {
  constructor(
    protected readonly validate: (record: unknown) => Promise<LocalProjectRecord>,
    private readonly evict: () => Promise<void> = evictWeatherCache,
    private readonly factory: () => IDBFactory = () => indexedDB,
    protected readonly context?: LocalAccountContext,
  ) {}

  private summaries = new Map<string, { token: string; project: SavedProject }>();

  private database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const scope = this.context?.storage_id ?? this.context?.account_id;
      const request = this.factory().open(scope ? `${LOCAL_DATABASE}.${scope}` : LOCAL_DATABASE, LOCAL_DATABASE_VERSION);
      let blocked = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("projects")) {
          request.result.createObjectStore("projects", { keyPath: "id" });
        }
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(storageFailure()); };
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }

  protected async transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, rows: unknown[]) => T, id?: string): Promise<T> {
    this.context?.assertActive();
    const db = await this.database();
    try {
      this.context?.assertActive();
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction("projects", mode);
        let value: T, error: unknown;
        const unsubscribe = this.context?.onClose(() => {
          try { tx.abort(); } catch { /* already committed/aborted */ }
        });
        tx.oncomplete = () => {
          unsubscribe?.();
          try { this.context?.assertActive(); resolve(value); } catch (error) { reject(error); }
        };
        tx.onabort = () => {
          unsubscribe?.();
          try { this.context?.assertActive(); reject(error ?? tx.error ?? storageFailure()); }
          catch (cause) { reject(cause); }
        };
        tx.onerror = () => { /* abort reports the transaction failure, never request success */ };
        const store = tx.objectStore("projects");
        const read = id === undefined ? store.getAll() : store.get(id);
        read.onsuccess = () => {
          try { this.context?.assertActive(); value = action(store, id === undefined ? read.result : read.result === undefined ? [] : [read.result]); }
          catch (cause) {
            error = cause;
            try { tx.abort(); } catch { reject(cause); } // another context may already have closed this transaction
          }
        };
      });
    } finally { db.close(); }
  }
  protected async safe<T>(operation: () => Promise<T>, retryQuota = false): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (retryQuota && error instanceof DOMException && error.name === "QuotaExceededError") {
        try { await this.evict(); return await operation(); }
        catch (retryError) { if (retryError instanceof ApplicationError) throw retryError; }
      }
      if (error instanceof ApplicationError) throw error;
      throw storageFailure();
    }
  }
  async wasReplaced(id: string, token: string) {
    const row = await this.readRow(id);
    return isReplacement(row) && row.replacedToken === token;
  }
  protected recoveryFor(raw: unknown): ResumeSnapshot | undefined {
    if (isReplacement(raw)) {
      const saved = raw.recovery;
      if (!saved || typeof saved !== "object") return;
      if ("record" in saved) return saved.record?.id === raw.id ? saved : undefined;
      if (saved.id !== raw.id || saved.token !== raw.replacedToken) return;
      raw = saved;
    }
    const row = raw as AnonymousRow;
    if (!row?.resumeFrom || row.claimedAccount) return;
    return typeof row.resumeFrom === "string"
      ? { id: row.id, token: row.resumeFrom, record: projectRecord(row) }
      : row.resumeFrom.record?.id === row.id ? row.resumeFrom : undefined;
  }
  protected continuationForWrite(record: LocalProjectRecord, candidates?: ReplacedLatest[],
    current?: ReplacedLatest, prior?: ResumeSnapshot) {
    // A staged token becomes proof of commitment only when this transaction succeeds.
    if (candidates?.some(candidate => candidate.id === record.id && candidate.token === record.token)) return record.token;
    const source = candidates?.find(candidate =>
      (candidate.id === current?.id && candidate.token === current.token) ||
      (candidate.id === prior?.id && candidate.token === prior.token && candidate.recoveryKey === prior.recoveryKey &&
        prior.record.token === current?.token));
    if (source) return { id: source.id, token: source.token, recoveryKey: source.recoveryKey, record };
    // An overwrite by another tab must not advance the original tab's snapshot.
    return prior?.record.id === record.id ? prior : undefined;
  }
  async readContinuation(id: string, token: string, recoveryKey?: string) {
    const record = await this.safe(() => this.transaction("readonly", (_store, rows) => {
      for (const row of rows) {
        const saved = this.recoveryFor(row);
        if (!saved) continue;
        if (saved.id === id && saved.token === token && saved.recoveryKey === recoveryKey) return saved.record;
        // A later render may have persisted the exact candidate after the initial quota failure.
        if (!recoveryKey && saved.record.id === id && saved.record.token === token) return saved.record;
      }
    }));
    if (record) return this.validate(record);
  }
  async claimAnonymous(accountId: string): Promise<LocalProjectRecord[]> {
    if (this.context?.account_id) throw storageFailure();
    const snapshots = await this.safe(() => this.transaction("readonly", (_store, rows) => rows.filter(row => !isReplacement(row)) as AnonymousRow[]));
    const validated = new Map<string, { token: string; record: LocalProjectRecord }>();
    for (const { claimedAccount, resumeFrom: _resumeFrom, ...record } of snapshots) {
      if (claimedAccount && claimedAccount !== accountId) continue;
      try {
        const valid = await this.validate(record);
        validated.set(record.id, { token: record.token, record: valid });
      } catch { /* retain invalid originals, unclaimed and visible as unavailable */ }
    }
    return this.safe(() => this.transaction("readwrite", (store, rows) => {
      const records: LocalProjectRecord[] = [];
      for (const row of rows as AnonymousRow[]) {
        const candidate = validated.get(row.id);
        // Every repository edit changes the token. Recheck it and ownership
        // inside the claim transaction after asynchronous validation.
        if (!candidate || row.token !== candidate.token || (row.claimedAccount && row.claimedAccount !== accountId)) continue;
        store.put({ ...row, claimedAccount: accountId });
        records.push(candidate.record);
      }
      return records;
    }), true);
  }

  protected forgetSummary(id: string) { this.summaries.delete(id); }

  protected rememberRecord(record: LocalProjectRecord) {
    const source = record.checkpoint ?? record.draft;
    const project: SavedProject = { id: record.id, kind: record.checkpoint ? "SAVED" : "LATEST",
      flightDate: source.flight_date,
      departureAirportId: source.departure_airport_id, destinationAirportId: source.destination_airport_id,
      name: record.checkpoint?.name ?? "Latest", status: record.draft.status,
      revision: record.draft.revision, updatedAt: record.updatedAt };
    const summary = { token: record.token, project };
    this.summaries.set(record.id, summary);
    return summary;
  }

  protected async listRows(rows: LocalProjectRecord[], decode: (row: LocalProjectRecord) => Promise<LocalProjectRecord>,
    canRetrieve?: (row: LocalProjectRecord) => boolean) {
    const projects: SavedProject[] = [], unavailable: string[] = [];
    const tokens: Record<string, string> = {};
    const issues: UnavailableProject[] = [];
    const summaries = new Map<string, { token: string; project: SavedProject }>();
    for (const row of rows) {
      let summary = this.summaries.get(row.id);
      if (!summary || summary.token !== row.token) {
        try {
          summary = this.rememberRecord(await decode(row));
        } catch (error) {
          this.context?.assertActive();
          unavailable.push(row.id);
          reportProjectFailure("local-read", error);
          const name = row.checkpoint?.name ?? row.draft?.name;
          issues.push({ id: row.id, name: typeof name === "string" && name.trim() ? name : row.id,
            canRetrieve: invalidProjectRecord(error) && !!canRetrieve?.(row) });
          continue;
        }
      }
      summaries.set(row.id, summary);
      tokens[row.id] = summary.token;
      projects.push({ ...summary.project });
    }
    this.context?.assertActive();
    this.summaries = summaries;
    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { projects, unavailable, tokens, issues, savedVersions: this.savedVersions(rows) };
  }
  protected savedVersions(rows: LocalProjectRecord[]) {
    return rowVersions(rows.filter(row => row.checkpoint));
  }
  async addImported(records: LocalProjectRecord[], savedVersions: string) {
    const valid = await Promise.all(records.map(record => this.validate(record)));
    await this.safe(() => this.transaction("readwrite", (store, rows) => {
      // A concurrent import or save invalidates the duplicate and name checks.
      const visible = (rows as AnonymousRow[]).filter(row => !row.claimedAccount && !isReplacement(row));
      if (this.savedVersions(visible) !== savedVersions) throw conflict();
      for (const record of valid) store.add(record);
    }), true);
    for (const record of valid) this.rememberRecord(record);
  }
  async list() {
    const rows = await this.safe(() => this.transaction("readonly", (_store, rows) =>
      (rows as AnonymousRow[]).filter(row => !row.claimedAccount && !isReplacement(row))));
    return this.listRows(rows, row => this.validate(projectRecord(row)));
  }
  protected readRow<T>(id: string) {
    return this.safe(() => this.transaction("readonly", (_store, rows) => rows[0] as T | undefined, id));
  }
  async read(id: string) {
    const raw = await this.readRow<AnonymousRow>(id);
    if (!raw || isReplacement(raw) || raw.claimedAccount) throw unavailable(id);
    try {
      const record = await this.validate(projectRecord(raw));
      this.context?.assertActive();
      return record;
    } catch { this.context?.assertActive(); throw unavailable(id); }
  }
  private async latestTokens(except: string) {
    const rows = await this.safe(() => this.transaction("readonly", (_store, rows) => rows));
    const latest = new Map<string, AnonymousRow>();
    for (const row of rows) {
      const candidate = row as AnonymousRow;
      if (isReplacement(row) || candidate.claimedAccount || candidate.id === except || candidate.checkpoint != null) continue;
      const known = this.summaries.get(candidate.id);
      if (known && known.token === candidate.token) {
        if (known.project?.kind === "LATEST") latest.set(candidate.id, candidate);
        continue;
      }
      try {
        const record = await this.validate(projectRecord(candidate));
        if (!record.checkpoint && record.id === candidate.id && record.token === candidate.token) latest.set(record.id, candidate);
      } catch { /* keep unavailable records intact */ }
    }
    return { latest, snapshot: rowVersions(rows) };
  }
  private replaceLatest(store: IDBObjectStore, latest: Map<string, AnonymousRow>) {
    // Only validated, unclaimed drafts from the rechecked snapshot can be replaced.
    for (const [id, row] of latest) {
      // The replacement marker itself proves an exact staged commit.
      const recovery = row.resumeFrom === row.token ? undefined : this.recoveryFor(row);
      store.put({ id, replacedToken: row.token, ...(recovery && { recovery }) });
    }
  }
  async write(record: LocalProjectRecord, expectedToken: string | null, replaceLatest: boolean, predecessor?: ReplacedLatest, sessionCandidates?: ReplacedLatest[]) {
    const valid = await this.validate(record);
    const candidates = replaceLatest ? await this.latestTokens(record.id) : undefined;
    await this.safe(() => this.transaction("readwrite", (store, rows) => {
      if (candidates && rowVersions(rows) !== candidates.snapshot) throw conflict();
      const existing = rows.find(row => (row as LocalProjectRecord).id === valid.id) as AnonymousRow | undefined;
      let prior = this.recoveryFor(existing);
      if (predecessor) {
        const marker = rows.find(row => isReplacement(row) && row.id === predecessor.id && row.replacedToken === predecessor.token);
        if (!marker || expectedToken !== null) throw conflict();
        prior = this.recoveryFor(marker);
        store.delete(predecessor.id);
      }
      if (existing?.claimedAccount) throw conflict();
      if (expectedToken === null ? existing !== undefined : existing?.token !== expectedToken) throw conflict();
      const resumeFrom = this.continuationForWrite(valid, sessionCandidates, predecessor ?? existing, prior);
      store.put(resumeFrom ? { ...valid, resumeFrom } : valid);
      if (candidates) this.replaceLatest(store, candidates.latest);
    }, replaceLatest || predecessor ? undefined : valid.id), true);
    this.rememberRecord(valid);
  }
  async open(record: LocalProjectRecord, expectedToken = record.token) {
    const candidates = await this.latestTokens(record.id);
    await this.safe(() => this.transaction("readwrite", (store, rows) => {
      if (rowVersions(rows) !== candidates.snapshot) throw conflict();
      const current = rows.find(row => (row as LocalProjectRecord).id === record.id) as AnonymousRow | undefined;
      if (!current || current.claimedAccount || current.token !== expectedToken) throw conflict();
      const resumeFrom = this.recoveryFor(current);
      store.put(resumeFrom ? { ...record, resumeFrom } : record);
      this.replaceLatest(store, candidates.latest);
    }), true);
  }
  async delete(id: string, expectedToken: string | null) {
    await this.safe(() => this.transaction("readwrite", (store, rows) => {
      const current = rows.find(row => (row as LocalProjectRecord).id === id) as LocalProjectRecord | undefined;
      if ((current as { claimedAccount?: string })?.claimedAccount) throw conflict();
      if (isReplacement(current) || (current?.token ?? null) !== expectedToken) throw conflict();
      store.delete(id);
    }, id));
  }
}
