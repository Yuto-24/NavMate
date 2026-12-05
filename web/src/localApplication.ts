import { atProjectStage } from "./projectStorageDiagnostics";
import { fetchDestinationTaf, type TafAcquisition } from "./destinationTaf";
import { ForecastBackupTransport, permitsForecastBackup, type BackupInput, type BackupTransport } from "./forecastBackup";
import { backupMessages } from "./forecastBackupMessages";
import { accountBoundaryClosed, type AuthProvider } from "./auth";
import { ApplicationError } from "./application";
import type { AutoNavLogApplication, CalculationOptions, ImportRouteInput, ConfirmRouteInput, UpdateProjectInput, ProgressListener, LoadProjectOptions } from "./application";
import { sameProjectContent, sameProjectDraft } from "./projectLoad";
import type { CheckPointInput, Project, WebState, WorkingRecovery } from "./types";
import { LocalClient } from "./localClient";
import { StartupProgressStore } from "./startupProgress";
import type { LocalProjectRepository, LocalProjectRecord, LocalProjectRepositoryFactory } from "./localProjectRepository";

const calculationPhaseMessages = {
  weather: "気象データを準備しています。",
  calculation: "経路と条件をもとに計算しています。",
};

type ApplicationClient = Pick<LocalClient, "request" | "dispose"> &
  Partial<Pick<LocalClient, "getWxProfile">>;

export class LocalApplication implements AutoNavLogApplication {
  readonly startup = new StartupProgressStore();
  readonly checkpointLoads = true;
  workingCheckpoint: Project | null = null;
  sync?: import("./accountSync").AccountSyncControl;
  private active = true;
  private tafCache = new Map<string, TafAcquisition>();
  private tafGeneration = 0;
  private tafResults = new WeakMap<WebState, { generation: number; saved: boolean }>();

  getWxProfile(input: import("./wxForecast").WxForecastInput, signal?: AbortSignal): Promise<import("./wxForecast").WxForecastResult> {
    return this.client?.getWxProfile?.(input, signal) ?? Promise.resolve({ error: { code: "WX_UNAVAILABLE" } });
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
      const saved = await this.persist(updated);
      return current() ? saved : null;
    });
  }
  private generation = 0;
  private pendingBackup?: AbortController;
  private client: ApplicationClient | undefined;
  private readonly repository: LocalProjectRepository;
  private tokens = new Map<string, string>();
  private listedTokens = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(createRepository: LocalProjectRepositoryFactory,
    private readonly createClient: () => ApplicationClient = () => new LocalClient(),
    readonly auth?: AuthProvider,
    private readonly backup: BackupTransport = new ForecastBackupTransport()) {
    this.repository = createRepository(record => this.request<LocalProjectRecord>("validateRecord", record), undefined,
      (record, copyId) => this.request<LocalProjectRecord>("prepareSyncResolution", { record, copy_id: copyId ?? null }));
  }

  dispose() {
    this.invalidatePending();
    this.active = false;
    this.client?.dispose();
    this.client = undefined;
  }
  private invalidatePending(keepTaf = false) {
    if (!keepTaf) this.tafGeneration++;
    this.generation++;
    this.pendingBackup?.abort();
    this.pendingBackup = undefined;
  }
  private assertActive() { if (!this.active) throw accountBoundaryClosed(); }
  private async request<T>(operation: string, input?: unknown, progress?: ProgressListener): Promise<T> {
    this.assertActive();
    try {
      const result = await (this.client ??= this.createClient()).request<T>(operation, input, progress => {
        if (this.active) this.startup.update(progress);
      }, progress && ((phase, percent) => {
        if (this.active) progress({ percent, message: calculationPhaseMessages[phase] });
      }));
      this.assertActive();
      return result;
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError("処理を実行できませんでした。画面を再読み込みしてください。", "APPLICATION_UNAVAILABLE");
    }
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => { this.assertActive(); return operation(); }).then(value => { this.assertActive(); return value; });
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async present(state: WebState): Promise<WebState> {
    if (state.workingRecovery && state.project) {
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
  private async persist(state: WebState, name?: string): Promise<WebState> {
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
    const draft = structuredClone(working.project);
    const expected = this.tokens.get(draft.id) ?? null;
    const existing = expected ? await (this.repository.readWorking?.(draft.id, expected) ?? this.repository.read(draft.id)) : undefined;
    if (existing && existing.draft.revision !== draft.revision) throw new ApplicationError(
      "別のタブでプロジェクトが保存されています。開き直してください。", "PROJECT_REVISION_CONFLICT");
    const updatedAt = new Date().toISOString();
    if (name !== undefined) {
      draft.updated_at = updatedAt;
      draft.name = name.trim().slice(0, 60) || "route";
      draft.revision += 1;
      if (draft.name !== working.project.name) draft.metadata.project_name_auto = false;
    }
    const record: LocalProjectRecord = {
      schemaVersion: 2, id: draft.id, token: crypto.randomUUID(),
      draft, checkpoint: name !== undefined ? structuredClone(draft) : existing?.checkpoint ?? null,
      lastCalculation: working.last_calculation ?? existing?.lastCalculation ?? null,
      updatedAt,
    };
    await atProjectStage("save", () => this.repository.write(record, expected, !record.checkpoint));
    this.workingCheckpoint = record.checkpoint;
    this.tokens.set(record.id, record.token);
    if (name !== undefined) {
      const { durableToken: _token, repositoryRecovery: _repository, ...recovery } = working;
      state = await this.request<WebState>("adoptSavedProject", {
        working: { ...recovery, project: draft }, rounding_mode: state.roundingMode ?? true,
      });
    }
    return this.present(state);
  }
  seaPlan() { return this.serial(() => this.request<import("./sea").SeaPlan>("seaPlan")); }
  updateSea(input: import("./sea").SeaUpdate) { return this.execute("updateSea", input); }
  refreshProjects() { return this.serial(async () => this.present(await this.request<WebState>("state"))); }
  private assertResolved() {
    const status = this.sync?.getState();
    if (status?.conflicts.length || status?.imports.length) throw new ApplicationError("表示中のプロジェクトの選択を完了してください。", "PROJECT_REVISION_CONFLICT");
  }
  private execute(operation: string, input?: unknown, progress?: ProgressListener): Promise<WebState> {
    // SEA evidence does not change flight inputs or cancel an in-flight weather fallback.
    // Other edits invalidate immediately, before waiting for network work.
    if (operation !== "updateSea") this.invalidatePending();
    const generation = this.generation;
    const tafGeneration = this.tafGeneration;
    return this.serial(async () => {
      this.assertResolved();
      let state: WebState;
      try {
        try { state = await this.request<WebState>(operation, input, progress); }
        catch (error) {
          if (!["calculate", "updateAndRecalculate"].includes(operation) || !permitsForecastBackup(error)) throw error;
          if (generation !== this.generation) throw new ApplicationError(backupMessages.stale_result, "FORECAST_BACKUP_STALE");
          const controller = new AbortController();
          this.pendingBackup = controller;
          try {
            const prepared = await this.request<BackupInput>("prepareForecastBackup", {
              reason: error.code, ...(operation === "calculate" && input ? input as object : {}),
            });
            progress?.({ percent: 30, message: backupMessages.backup_progress });
            const result = await this.backup.calculate(prepared, controller.signal,
              () => progress?.({ percent: 30, message: backupMessages.pending_unknown }));
            this.assertActive();
            if (generation !== this.generation || controller.signal.aborted)
              throw new ApplicationError(backupMessages.stale_result, "FORECAST_BACKUP_STALE");
            const previous = await this.request<WebState>("state");
            if (generation !== this.generation || controller.signal.aborted)
              throw new ApplicationError(backupMessages.stale_result, "FORECAST_BACKUP_STALE");
            state = await this.request<WebState>("adoptForecastBackup", result);
            if (generation !== this.generation || controller.signal.aborted) {
              // The worker may have committed while an edit queued in this adapter.
              // Restore before releasing the serial queue; no new edit ran yet.
              if (previous.workingRecovery) {
                const { durableToken: _token, repositoryRecovery: _repository, ...working } = previous.workingRecovery;
                await this.request("refreshSavedWork", { working, rounding_mode: previous.roundingMode ?? true });
              }
              throw new ApplicationError(backupMessages.stale_result, "FORECAST_BACKUP_STALE");
            }
          } catch (backupError) {
            if (controller.signal.aborted) throw new ApplicationError(backupMessages.stale_result, "FORECAST_BACKUP_STALE");
            if (backupError instanceof ApplicationError && backupError.code === "FORECAST_BACKUP_NOT_CONFIGURED")
              throw new ApplicationError(`${error.message}（${error.code}） ${backupError.message}`, backupError.code);
            if (backupError instanceof ApplicationError) throw backupError;
            throw new ApplicationError(backupMessages.backup_unavailable, "FORECAST_BACKUP_FAILED");
          } finally { if (this.pendingBackup === controller) this.pendingBackup = undefined; }
        }
      }
      catch (error) {
        // update/recalculate may have committed its validated draft before calculation failed.
        if (operation === "updateAndRecalculate") {
          const committed = await this.request<WebState>("state");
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
        const saved = await this.persist(state);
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
  bootstrap(recovery?: WorkingRecovery) {
    this.invalidatePending();
    return this.serial(async () => {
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
  async calculate(onProgress?: ProgressListener, options?: CalculationOptions) {
    onProgress?.({ percent: 20, message: "計算を開始しています。" });
    return this.execute("calculate", options && { rounding_mode: options.roundingMode }, onProgress);
  }
  exportProject() { return this.serial(() => this.request<string>("exportProject")); }
  importProject(text: string) {
    return this.serial(async () => {
      this.assertResolved();
      // Prepare is pure: a rejected file or write never changes the active work.
      const project = await this.request<Project>("prepareProjectImport", { text });
      const state = await this.request<WebState>("state");
      const record: LocalProjectRecord = {
        schemaVersion: 2, id: project.id, token: crypto.randomUUID(),
        draft: project, checkpoint: structuredClone(project), lastCalculation: null,
        updatedAt: project.updated_at,
      };
      await atProjectStage("save", () => this.repository.write(record, null, false));
      return this.present(state);
    });
  }
  saveProject(name: string) {
    this.invalidatePending(true);
    return this.serial(async () => { this.assertResolved(); return this.persist(await this.request<WebState>("state"), name); });
  }
  loadProject(projectId: string, options: LoadProjectOptions = {}) {
    this.invalidatePending();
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
      if (project !== prepared.draft && prepared.draft.metadata.sea && sameProjectDraft(prepared.draft, project)) {
        project = { ...project, metadata: { ...project.metadata, sea: prepared.draft.metadata.sea } };
      }
      const opened = !sameProjectContent(prepared.draft, project) ? { ...prepared, draft: structuredClone(project),
        token: crypto.randomUUID(), updatedAt: new Date().toISOString() } : prepared;
      const last = record.lastCalculation as { outcome: WorkingRecovery["outcome"]; destination_wind: WorkingRecovery["destination_wind"] } | null;
      const recovery: WorkingRecovery = { version: 1, project,
        outcome: last?.outcome ?? null, destination_wind: last?.destination_wind ?? null,
        last_calculation: record.lastCalculation, import_result: null, import_filename: null };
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
    this.invalidatePending();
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
    this.invalidatePending();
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
