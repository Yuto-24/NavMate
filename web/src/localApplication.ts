import { restoreContinuation, stageContinuation, stagedSources, type SessionContinuation } from "./applicationSession";
import type { KeyValueStorage } from "./platform";
import { atProjectStage, invalidProjectRecord } from "./projectStorageDiagnostics";
import { fetchDestinationTaf, type TafAcquisition } from "./destinationTaf";
import { accountBoundaryClosed, type AuthProvider } from "./auth";
import { ApplicationError } from "./application";
import type { AutoNavLogApplication, CalculationOptions, CalculationCancellation, ImportRouteInput, ConfirmRouteInput, UpdateProjectInput, ProgressListener, LoadProjectOptions } from "./application";
import { prepareWbHandoff } from "./wbHandoff";
import { loadWbMasters, readWbEdits, type WbEdits, type WbInput } from "./weightBalanceInput";
import { sameProjectContent, sameProjectDraft } from "./projectLoad";
import type { CheckPointInput, Project, WebState, WorkingRecovery } from "./types";
import { LocalClient } from "./localClient";
import { StartupProgressStore } from "./startupProgress";
import type { LocalProjectRepository, LocalProjectRecord, ReplacedLatest, LocalProjectRepositoryFactory } from "./localProjectRepository";

function savedRecovery(record: LocalProjectRecord, project = record.draft): WorkingRecovery {
  const last = record.lastCalculation as { outcome: WorkingRecovery["outcome"]; destination_wind: WorkingRecovery["destination_wind"] } | null;
  return { version: 1, project,
    outcome: last?.outcome ?? null, destination_wind: last?.destination_wind ?? null,
    last_calculation: record.lastCalculation, import_result: null, import_filename: null };
}

const calculationPhaseMessages = {
  weather: "気象データを準備しています。",
  calculation: "経路と条件をもとに計算しています。",
};

type ApplicationClient = Pick<LocalClient, "request" | "dispose"> &
  Partial<Pick<LocalClient, "getWxProfile" | "getWxMoisture">>;

export class LocalApplication implements AutoNavLogApplication {
  readonly supportsCalculationCancellation = true;
  readonly startup = new StartupProgressStore();
  readonly checkpointLoads = true;
  workingCheckpoint: Project | null = null;
  weightBalance?: AutoNavLogApplication["weightBalance"];
  sync?: import("./accountSync").AccountSyncControl;
  private active = true;
  private tafCache = new Map<string, TafAcquisition>();
  private tafGeneration = 0;
  private tafResults = new WeakMap<WebState, { generation: number; saved: boolean }>();

  getWxProfile(input: import("./wxForecast").WxForecastInput, signal?: AbortSignal): Promise<import("./wxForecast").WxForecastResult> {
    return this.client?.getWxProfile?.(input, signal) ?? Promise.resolve({ error: { code: "WX_UNAVAILABLE" } });
  }

  async getWxMoisture(input: import("./wxForecast").WxMoistureInput, signal?: AbortSignal) {
    if (!this.client?.getWxMoisture) throw new Error("WX_UNAVAILABLE");
    return this.client.getWxMoisture(input, signal);
  }

  private applyTaf(state: WebState, acquisition: TafAcquisition) {
    return this.request<WebState | null>("applyDestinationTaf", {
      project_id: state.project!.id, icao: state.destinationWind!.airport_icao,
      eta: state.destinationWind!.valid_time_utc, acquisition,
    });
  }

  async finishDestinationTaf(state: WebState, isCurrent: () => boolean) {
    const result = this.tafResults.get(state);
    if (!result) return null;
    this.tafResults.delete(state);
    const current = () => this.active && result.generation === this.tafGeneration && isCurrent();
    if (!current()) return null;
    if (result.saved) return state;
    const airport = state.destinationWind!.airport_icao;
    const acquisition = await fetchDestinationTaf(import.meta.env.VITE_TAF_PROXY_URL, airport);
    if (!current()) return null;
    if (acquisition.expiresAt && acquisition.expiresAt > Date.now()) this.tafCache.set(airport, acquisition);
    return this.serial(async () => {
      if (!current()) return null;
      const updated = await this.applyTaf(state, acquisition);
      if (!updated || !current()) return null;
      const saved = await this.persist(updated, undefined, true);
      return current() ? saved : null;
    });
  }
  private client: ApplicationClient | undefined;
  private readonly repository: LocalProjectRepository;
  private tokens = new Map<string, string>();
  private listedTokens = new Map<string, string>();
  private cancelledWorkingState?: WebState;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(createRepository: LocalProjectRepositoryFactory,
    private readonly createClient: () => ApplicationClient = () => new LocalClient(),
    readonly auth?: AuthProvider, private readonly session?: KeyValueStorage) {
    this.repository = createRepository(record => this.request<LocalProjectRecord>("validateRecord", record), undefined,
      (record, copyId) => this.request<LocalProjectRecord>("prepareSyncResolution", { record, copy_id: copyId ?? null }));
  }

  dispose() {
    this.tafGeneration++;
    this.active = false;
    this.client?.dispose();
    this.client = undefined;
  }
  private assertActive() { if (!this.active) throw accountBoundaryClosed(); }
  private async request<T>(operation: string, input?: unknown, progress?: ProgressListener, signal?: AbortSignal): Promise<T> {
    this.assertActive();
    try {
      const result = await (this.client ??= this.createClient()).request<T>(operation, input, progress => {
        if (this.active) this.startup.update(progress);
      }, progress && ((phase, percent) => {
        if (this.active && !signal?.aborted) progress({ percent, message: calculationPhaseMessages[phase] });
      }), signal);
      this.assertActive();
      return result;
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError("処理を実行できませんでした。画面を再読み込みしてください。", "APPLICATION_UNAVAILABLE");
    }
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      this.assertActive();
      // Retry an interrupted rollback before letting another operation use the worker.
      if (this.cancelledWorkingState) await this.restoreCancelledCalculation();
      return operation();
    }).then(value => { this.assertActive(); return value; });
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async restoreCancelledCalculation() {
    const before = this.cancelledWorkingState!;
    await this.request("refreshSavedWork", {
      working: before.workingRecovery, rounding_mode: before.roundingMode ?? true,
    });
    this.cancelledWorkingState = undefined;
  }
  private async present(state: WebState): Promise<WebState> {
    if (state.workingRecovery && state.project) {
      // A newer edit can supersede the first response before React adopts its ID.
      if (this.session) state.continuedFrom = stagedSources(this.session, state.project.id) ?? state.continuedFrom;
      const token = this.tokens.get(state.project.id) ?? null;
      state.workingRecovery.durableToken = token;
      if (token && this.repository.captureWorking) {
        state.workingRecovery.repositoryRecovery = await this.repository.captureWorking(state.project.id, token);
      }
    }

    const listing = await atProjectStage("local-read", () => this.repository.list()).catch(() => null);
    if (!listing) {
      state.savedProjects = [];
      state.unavailableProjects = undefined;
      state.storageWarning = "端末の保存データにアクセスできません。ブラウザの保存設定を確認してください。";
      return state;
    }
    this.listedTokens = new Map(Object.entries(listing.tokens ?? {}));
    state.savedProjects = listing.projects;
    state.unavailableProjects = listing.issues ?? listing.unavailable.map(id => ({ id, name: id, canRetrieve: false }));
    state.storageWarning = undefined;
    return state;
  }
  private async persist(state: WebState, name?: string, background = false, wb?: WbEdits): Promise<WebState> {
    const project = state.workingRecovery?.project;
    const savingAutomaticName = name !== undefined && (name.trim().slice(0, 60) || "route") === project?.name;
    if (project?.metadata.project_name_auto === true
      && project.metadata.project_name_generated === project.name
      && (name === undefined || savingAutomaticName)) {
      const { projects } = await this.repository.list();
      const names = projects.filter(item => item.id !== project.id && item.kind === "SAVED").map(item => item.name);
      if (names.includes(project.name)) {
        state = await this.request<WebState>("resolveProjectName", { existing_names: names });
        if (savingAutomaticName) name = state.workingRecovery!.project!.name;
      }
    }
    const working = state.workingRecovery;
    if (!working?.project) {
      if (name !== undefined) throw new ApplicationError("保存するプロジェクトがありません。", "PROJECT_REQUIRED");
      return this.present(state);
    }
    const last = working.last_calculation as { project?: Project } | null;
    if (last?.project?.metadata?.wb !== undefined) {
      const { wb, ...metadata } = last.project.metadata;
      working.last_calculation = { ...last, project: { ...last.project, metadata } };
    }
    const current = working.project;
    const id = current.id;
    const expected = this.tokens.get(id) ?? null;
    const savedWorking = (record: LocalProjectRecord) => {
      const { durableToken: _token, repositoryRecovery: _repository, ...recovery } = working;
      return { ...recovery, project: record.draft, ...(record.id !== id && {
        outcome: recovery.outcome && { ...recovery.outcome, project_id: record.id },
        last_calculation: record.lastCalculation,
      }) };
    };
    const write = async (resume: boolean) => {
      const draft = structuredClone(current);
      if (wb) {
        if (Object.keys(wb).length) draft.metadata.wb = { version: 1, edits: wb };
        else delete draft.metadata.wb;
        if (!readWbEdits(draft)) throw new ApplicationError("入力形式を確認してください。", "WB_INVALID");
      }
      const existing = expected && !resume
        ? await (this.repository.readWorking?.(id, expected) ?? this.repository.read(id)) : undefined;
      if (existing && existing.draft.revision !== draft.revision) throw new ApplicationError(
        "別のタブでプロジェクトが保存されています。開き直してください。", "PROJECT_REVISION_CONFLICT");
      let lastCalculation = working.last_calculation ?? existing?.lastCalculation ?? null;
      if (resume) {
        // The old identity may already be permanently deleted at the sync destination.
        draft.id = crypto.randomUUID();
        if (lastCalculation) {
          const last = structuredClone(lastCalculation) as { project: Project; outcome: { project_id: string } };
          last.project.id = last.outcome.project_id = draft.id;
          lastCalculation = last;
        }
      }
      const updatedAt = new Date().toISOString();
      if (name !== undefined) {
        draft.updated_at = updatedAt;
        draft.name = name.trim().slice(0, 60) || "route";
        draft.revision += 1;
        if (draft.name !== current.name) draft.metadata.project_name_auto = false;
      }
      const record: LocalProjectRecord = {
        schemaVersion: 2, id: draft.id, token: crypto.randomUUID(),
        draft, checkpoint: name !== undefined ? structuredClone(draft) : existing?.checkpoint ?? null,
        lastCalculation, updatedAt,
      };
      let sessionCandidates: ReplacedLatest[] | undefined;
      if (expected && this.session && (resume || stagedSources(this.session, id))) {
        sessionCandidates = stageContinuation(this.session, id, expected, { ...savedWorking(record), durableToken: record.token });
      }
      await this.repository.write(record, resume ? null : expected, !record.checkpoint,
        resume && expected ? { id, token: expected } : undefined, sessionCandidates);
      return record;
    };
    const record = await atProjectStage("save", async () => {
      try { return await write(false); }
      catch (error) {
        if (!(error instanceof ApplicationError) || !expected ||
            !["LOCAL_PROJECT_UNAVAILABLE", "PROJECT_REVISION_CONFLICT"].includes(error.code) ||
            !await this.repository.wasReplaced?.(id, expected)) throw error;
        return background ? null : write(true);
      }
    });
    if (!record) return this.present(state);
    const continued = record.id !== id;
    this.workingCheckpoint = record.checkpoint;
    this.tokens.set(record.id, record.token);
    if (name !== undefined || continued || wb) {
      state = await this.request<WebState>("adoptSavedProject", {
        working: savedWorking(record), rounding_mode: state.roundingMode ?? true,
      });
      if (continued) {
        state.continuedFrom = [id];
        this.tokens.delete(id);
      }
    }
    return this.present(state);
  }
  seaPlan() { return this.serial(() => this.request<import("./sea").SeaPlan>("seaPlan")); }
  prepareWbHandoff(project: Project, token: string | null | undefined, reviewed: WbInput | null) {
    return this.serial(async () => {
      this.assertResolved();
      if (!reviewed || token === undefined) return null;
      const auth = this.auth?.getState();
      if (auth?.signOutPending || auth?.deletionPending) throw accountBoundaryClosed();
      const masters = this.weightBalance ? await loadWbMasters(this.weightBalance()) : null;
      const state = await this.request<WebState>("state");
      const current = state.project;
      if (!current || !sameProjectContent(current, project)
        || (this.tokens.get(project.id) ?? null) !== token) return null;
      if (token && (await this.repository.read(project.id, false)).token !== token) return null;
      this.assertResolved();
      const latest = this.auth?.getState();
      if (latest?.account?.account_id !== auth?.account?.account_id || latest?.signOutPending || latest?.deletionPending) {
        throw accountBoundaryClosed();
      }
      return prepareWbHandoff(state, masters, reviewed);
    });
  }
  updateWb(project: Project, edits: WbEdits) {
    return this.serial(async () => {
      this.assertResolved();
      const state = await this.request<WebState>("state");
      const latest = state.workingRecovery?.project;
      if (latest?.id !== project.id || !readWbEdits(latest) ||
          !sameProjectContent(project.metadata.wb, latest.metadata.wb)) {
        throw new ApplicationError("別のタブでプロジェクトが保存されています。開き直してください。", "PROJECT_REVISION_CONFLICT");
      }
      return this.persist(state, undefined, false, edits);
    });
  }
  updateSea(input: import("./sea").SeaUpdate) { return this.execute("updateSea", input); }
  refreshProjects() { return this.serial(async () => this.present(await this.request<WebState>("state"))); }
  private assertResolved() {
    const status = this.sync?.getState();
    if (status?.conflicts.length || status?.imports.length) throw new ApplicationError("表示中のプロジェクトの選択を完了してください。", "PROJECT_REVISION_CONFLICT");
  }
  private execute(operation: string, input?: unknown, progress?: ProgressListener, cancellation?: CalculationCancellation): Promise<WebState> {
    if (operation !== "updateSea") this.tafGeneration++;
    const tafGeneration = this.tafGeneration;
    return this.serial(async () => {
      this.assertResolved();
      const signal = cancellation?.signal;
      signal?.throwIfAborted();
      const before = cancellation && await this.request<WebState>("state");
      signal?.throwIfAborted();
      let resetDraft: WebState | undefined;
      let state: WebState;
      try {
        if (cancellation?.resetWind) resetDraft = await this.request<WebState>("updateProject", cancellation.resetWind);
        signal?.throwIfAborted();
        state = await this.request<WebState>(operation, input, progress, signal);
        signal?.throwIfAborted();
        cancellation?.beginCommit();
      }
      catch (error) {
        if (signal?.aborted && before?.workingRecovery) {
          // The worker may have finished Python calculation after the user cancelled.
          // Restore it before the queue admits another save, edit or calculation.
          this.cancelledWorkingState = before;
          await this.restoreCancelledCalculation();
          throw signal.reason;
        }
        // A regular calculation failure retains validated input changes.
        if (operation === "updateAndRecalculate" || resetDraft) {
          cancellation?.beginCommit();
          const committed = resetDraft ?? await this.request<WebState>("state");
          let presented: WebState;
          try { presented = await this.persist(committed); }
          catch (storageError) {
            if (storageError instanceof ApplicationError) throw new ApplicationError(
              storageError.message, storageError.code, storageError.details, await this.present(committed));
            throw storageError;
          }
          if (error instanceof ApplicationError) throw new ApplicationError(
            error.message, error.code, error.details, presented);
        }
        throw error;
      }
      if (operation === "importRoute") return this.present(state);
      progress?.({ percent: 90, message: "計算結果を反映しています。" });
      try {
        const wind = state.destinationWind;
        const acquire = (operation === "calculate" || operation === "updateAndRecalculate")
          && state.project?.weather_mode === "FORECAST" && wind?.valid_time_utc
          && state.readiness.calculationIsCurrent && wind.availability !== "AVAILABLE";
        const cached = acquire && this.tafCache.get(wind.airport_icao);
        if (cached && (cached.expiresAt ?? 0) > Date.now()) {
          const updated = await this.applyTaf(state, cached);
          state = updated ?? state;
          const saved = await this.persist(state);
          if (updated) this.tafResults.set(saved, { generation: tafGeneration, saved: true });
          return saved;
        }
        const saved = await this.persist(state, undefined, operation === "updateSea");
        if (acquire && import.meta.env.VITE_TAF_PROXY_URL) {
          this.tafResults.set(saved, { generation: tafGeneration, saved: false });
        }
        return saved;
      }
      catch (error) {
        if ((operation === "confirmRoute" || operation === "calculate" || operation === "updateSea") && error instanceof ApplicationError) {
          // Python has committed the result; retain it for recovery/save retry.
          const committed = await this.present(state).catch(() => state);
          throw new ApplicationError(error.message, error.code,
            { ...error.details, operation }, committed);
        }
        throw error;
      }
    });
  }
  bootstrap(recovery?: WorkingRecovery, continuation?: SessionContinuation, recoveryKey?: string) {
    this.tafGeneration++;
    return this.serial(async () => {
      // Only a committed successor (or its exact replacement marker) proves the
      // write finished. A failed transaction or explicit delete supplies neither.
      const from = recovery?.project?.id;
      const readContinuation = (id: string, token: string, key?: string) =>
        this.repository.readContinuation?.(id, token, key).catch(error => {
          if (invalidProjectRecord(error)) return undefined;
          throw error;
        });
      if (from && recovery?.durableToken && !continuation && typeof recoveryKey === "string" && recoveryKey) {
        const saved = await readContinuation(from, recovery.durableToken, recoveryKey);
        if (saved && saved.id !== from) {
          const next = { ...savedRecovery(saved), durableToken: saved.token };
          continuation = { id: from, token: recovery.durableToken, next };
          recovery = next;
        }
      } else if (from && recovery?.durableToken && continuation?.id === from && continuation.token === recovery.durableToken) {
        for (const candidate of [continuation.next, continuation.previous]) {
          const id = candidate?.project?.id, token = candidate?.durableToken;
          if (!id || !token || id === from) continue;
          const current = await this.repository.read(id, false).catch(error => {
            if (error instanceof ApplicationError && error.code === "LOCAL_PROJECT_UNAVAILABLE") return null;
            throw error;
          });
          if (current?.token === token || await this.repository.wasReplaced?.(id, token)) {
            recovery = candidate;
            break;
          }
          const saved = await readContinuation(id, token);
          if (saved) {
            recovery = { ...savedRecovery(saved), durableToken: saved.token };
            break;
          }
        }
      }
      const { durableToken, repositoryRecovery: _repository, ...working } = recovery ?? {};
      if (recovery) await this.repository.restoreWorking?.(recovery);
      this.workingCheckpoint = null;
      if (recovery?.project && durableToken) {
        this.tokens.set(recovery.project.id, durableToken);
        // Recovery can outlive its durable row. Preserve the working session in that case.
        const record = await (this.repository.readWorking?.(recovery.project.id, durableToken)
          ?? this.repository.read(recovery.project.id, false)).catch(() => null);
        this.workingCheckpoint = record?.token === durableToken ? record.checkpoint : null;
      }
      const state = await this.request<WebState>("bootstrap", recovery ? working : undefined);
      if (from && continuation && recovery?.project && recovery.project.id !== from) {
        state.continuedFrom = [from];
        if (this.session) restoreContinuation(this.session, continuation, recovery);
      }
      this.startup.update({ stage: "projects", percent: 90 });
      const presented = await this.present(state); // never select or write durable work during session hydration
      this.assertActive();
      this.startup.update({ stage: "projects", percent: 98 });
      return presented;
    });
  }
  importRoute(input: ImportRouteInput) { return this.execute("importRoute", input); }
  confirmRoute(input: ConfirmRouteInput) { return this.execute("confirmRoute", input); }
  updateProject(input: UpdateProjectInput) { return this.execute("updateProject", input); }
  updateAndRecalculate(input: UpdateProjectInput) { return this.execute("updateAndRecalculate", input); }
  renameRouteNode(nodeId: string, name: string) { return this.execute("renameRouteNode", { node_id: nodeId, name }); }
  replaceCheckPoints(checkPoints: CheckPointInput[]) { return this.execute("replaceCheckPoints", { check_points: checkPoints }); }
  acknowledge(key: string, checked: boolean) { return this.execute("acknowledge", { key, checked }); }
  async calculate(onProgress?: ProgressListener, options?: CalculationOptions, cancellation?: CalculationCancellation) {
    onProgress?.({ percent: 20, message: "計算を開始しています。" });
    const input = options && { rounding_mode: options.roundingMode };
    if (!cancellation) return this.execute("calculate", input, onProgress);
    // Release the UI immediately. The serial queue still owns the worker until rollback.
    const { signal } = cancellation;
    signal.throwIfAborted();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    const pending = this.execute("calculate", input, onProgress, {
      ...cancellation,
      beginCommit() {
        signal.removeEventListener("abort", cancel);
        cancellation.beginCommit();
      },
    });
    try { return await Promise.race([pending, cancelled]); }
    finally { signal.removeEventListener("abort", cancel); }
  }
  exportProject(ids: string[]) {
    return this.serial(async () => {
      if (!ids.length || ids.length > 50) throw new Error("Project数が上限（50件）を超えています。50件以下に分けてやり直してください。");
      const documents: string[] = [];
      let bytes = 0;
      for (const id of ids) {
        const { checkpoint } = await atProjectStage("local-read", () => this.repository.read(id, false));
        if (!checkpoint) throw new Error("保存済みのProjectがありません。");
        const text = await this.request<string>("exportProject", { checkpoint });
        bytes += new TextEncoder().encode(text).length;
        if (bytes > 10 * 1024 * 1024) throw new Error("選択したProjectの合計サイズが上限（10 MiB）を超えています。件数を減らしてもう一度お試しください。");
        documents.push(text);
      }
      if (documents.length === 1) return documents[0]!;
      const text = `{"format":"navmate.projects","version":1,"projects":[${documents.join(",")}]}`;
      if (new TextEncoder().encode(text).length > 10 * 1024 * 1024) throw new Error("ファイルサイズが上限（10 MiB）を超えています。件数を減らしてやり直してください。");
      return text;
    });
  }
  importProject(text: string) {
    return this.serial(async () => {
      this.assertResolved();
      const { projects, invalid } = await this.request<{ projects: Project[]; invalid: number }>("prepareProjectImport", { text });
      const state = await this.request<WebState>("state");
      const listing = await atProjectStage("local-read", () => this.repository.list());
      const names = new Set<string>();
      const seen = new Set<string>();
      const fingerprint = (checkpoint: Project) => this.request<string>("projectInputFingerprint", { checkpoint });
      for (const row of listing.projects) {
        if (row.kind !== "SAVED") continue;
        const { checkpoint } = await atProjectStage("local-read", () => this.repository.read(row.id, false));
        if (!checkpoint) continue;
        names.add(checkpoint.name);
        seen.add(await fingerprint(checkpoint));
      }
      const additions: LocalProjectRecord[] = [];
      for (const project of projects) {
        const key = await fingerprint(project);
        if (seen.has(key)) continue;
        seen.add(key);
        const base = project.name;
        for (let index = 2; names.has(project.name); index++) {
          const suffix = ` (${index})`;
          project.name = Array.from(base).slice(0, 60 - suffix.length).join("") + suffix;
        }
        names.add(project.name);
        additions.push({
          schemaVersion: 2, id: project.id, token: crypto.randomUUID(),
          draft: project, checkpoint: structuredClone(project), lastCalculation: null,
          updatedAt: project.updated_at,
        });
      }
      const added = additions.length;
      if (added) await atProjectStage("save", () => this.repository.addImported(additions, listing.savedVersions));
      return { ...await this.present(state), added, duplicate: projects.length - added, invalid };
    });
  }
  saveProject(name: string) {
    return this.serial(async () => { this.assertResolved(); return this.persist(await this.request<WebState>("state"), name); });
  }
  loadProject(projectId: string, options: LoadProjectOptions = {}) {
    this.tafGeneration++;
    return this.serial(async () => {
      this.assertResolved();
      const record = await atProjectStage("local-read", () => this.repository.read(projectId, false));
      const previous = await this.request<WebState>("state");
      const selected = options.restoreDraft ? record.draft : record.checkpoint ?? record.draft;
      const storedChanges = !sameProjectDraft(record.draft, selected);
      if (options.confirmDiscard && !options.confirmDiscard(selected, storedChanges, record.draft)) return null;
      const hasLegacyReferences = [record.draft, record.checkpoint].some(project =>
        project?.route_nodes.some(node => node.reference_snapshot && !("format" in node.reference_snapshot.source)));
      const prepared = hasLegacyReferences
        ? await this.request<LocalProjectRecord>("prepareReferenceUpdate", record) : record;
      let project = options.restoreDraft ? prepared.draft : prepared.checkpoint ?? prepared.draft;
      // Compatible working inputs can reuse terrain acquired after the explicit save.
      if (project !== prepared.draft && prepared.draft.metadata.sea && sameProjectDraft(prepared.draft, {
        ...project, metadata: { ...project.metadata, wb: prepared.draft.metadata.wb },
      })) {
        project = { ...project, metadata: { ...project.metadata, sea: prepared.draft.metadata.sea } };
      }
      const opened = !sameProjectContent(prepared.draft, project) ? { ...prepared, draft: structuredClone(project),
        token: crypto.randomUUID(), updatedAt: new Date().toISOString() } : prepared;
      const recovery = savedRecovery(record, project);
      let state: WebState;
      try {
        state = await this.request<WebState>("bootstrap", recovery);
        await this.repository.open(opened, record.token);
      }
      catch (error) {
        if (previous.workingRecovery) {
          const { durableToken: _token, repositoryRecovery: _repository, ...working } = previous.workingRecovery;
          await this.request("refreshSavedWork", {
            working, rounding_mode: previous.roundingMode ?? true,
          });
        }
        throw error;
      }
      this.workingCheckpoint = prepared.checkpoint;
      this.tokens.set(record.id, opened.token);
      return this.present(state);
    });
  }
  deleteProject(projectId: string) {
    this.tafGeneration++;
    return this.serial(async () => {
      const state = await this.request<WebState>("state");
      const expected = state.project?.id === projectId
        ? this.tokens.get(projectId) : this.listedTokens.get(projectId);
      await this.repository.delete(projectId, expected ?? null);
      this.tokens.delete(projectId);
      if (state.project?.id === projectId) {
        return this.present(await this.request<WebState>("bootstrap", { version: 1, project: null,
          outcome: null, destination_wind: null, import_result: null, import_filename: null }));
      }
      return this.present(state);
    });
  }
  async newWork() {
    this.tafGeneration++;
    await this.serial(async () => {
      // The queue drains previous writes before replacing Python work. Account disposal
      // still terminates the worker; only this same-account boundary retains Pyodide.
      if (this.client) await this.request("newWork");
      this.workingCheckpoint = null;
      this.tokens.clear();
      this.listedTokens.clear();
    });
  }
}
