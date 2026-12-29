import { manageShare, shareEnabled } from "./projectShare";
import { atProjectStage } from "./projectStorageDiagnostics";
import type { AccountProjectRepository } from "./accountProjectRepository";
import type { LocalAccountContext, LocalProjectRecord } from "./localProjectRepository";
import type { AccountSyncControl, AccountSyncRepository, ConflictChoice, SyncStatus } from "./accountSync";

export class AccountSyncController implements AccountSyncControl {
  private state: SyncStatus = { initialProjectList: "loading", conflicts: [], imports: [], undo: [], generation: 0 };
  private listeners = new Set<() => void>();
  private remote?: AccountSyncRepository;
  private unsubscribe?: () => void;
  private running = false;
  private active = true;
  private initialized = false;
  private shareCleanupPending = new Set<string>();
  private shareCleanupRunning = false;
  private deletedVersions = new Map<string, string>();

  private shareFailures = 0;
  private shareRetryAt = 0;
  private remoteInitialized = false;
  private remoteChanged = true;
  private remoteGeneration = 0;
  private publishGeneration = 0;
  private transportNotice?: string;
  private refreshNeeded = false;
  private unreadable = new Set<string>();
  private subscriptionFailed = false;
  private imported: LocalProjectRecord[] = [];
  private failures = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private statusDirty = false;
  private channel?: BroadcastChannel;
  private statusTimer: ReturnType<typeof setInterval>;
  private again = false;
  constructor(private readonly local: AccountProjectRepository,
    private readonly context: LocalAccountContext,
    private readonly createRemote: () => Promise<AccountSyncRepository>,
    private readonly importAnonymous: () => Promise<LocalProjectRecord[]>) {
    local.changed = () => { void this.publish(); this.wake(); };
    try {
      this.channel = new BroadcastChannel(`autonavlog.sync.status.${context.storage_id ?? context.account_id}`);
      this.channel.onmessage = () => { this.statusDirty = true; };
    } catch { /* Regular sync also refreshes status. */ }
    local.onCommit = () => {
      if (!this.active) return;
      this.statusDirty = true;
      try { this.channel?.postMessage(null); } catch { /* The local write already committed. */ }
    };
    this.statusTimer = setInterval(() => {
      if (this.statusDirty || this.state.undo.some(item => item.until <= Date.now())) void this.publish();
    }, 1000);
    globalThis.addEventListener?.("online", this.wake);
    globalThis.addEventListener?.("focus", this.wake);
    this.wake();
  }
  // Retry deletion notifications independently of the ordinary save and sync path.
  private reconcileShares() {
    const account = this.context.account_id;
    if (!account || !this.active || !this.shareCleanupPending.size ||
      this.shareCleanupRunning || Date.now() < this.shareRetryAt) return;
    const projects = [...this.shareCleanupPending].slice(0, 30);
    for (const id of projects) this.shareCleanupPending.delete(id);
    this.shareCleanupRunning = true;
    void manageShare(account, { action: "reconcile", projects })
      .then(() => { this.shareFailures = 0; })
      .catch(() => {
        for (const id of projects) this.shareCleanupPending.add(id);
        this.shareRetryAt = Date.now() + Math.min(3_600_000, 30_000 * 2 ** this.shareFailures++);
      })
      .finally(() => { this.shareCleanupRunning = false; });
  }

  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private setInitialProjectList(phase: NonNullable<SyncStatus["initialProjectList"]>) {
    if (!this.active || this.state.initialProjectList === "received" || this.state.initialProjectList === phase) return;
    // Only a received listing needs to refresh the saved options in the App.
    this.state = { ...this.state, initialProjectList: phase, generation: this.state.generation + Number(phase === "received") };
    for (const listener of this.listeners) listener();
  }
  private async publish(nextNotice?: string, force = false) {
    if (nextNotice !== undefined) this.transportNotice = nextNotice;
    this.refreshNeeded ||= force;
    const generation = ++this.publishGeneration;
    try {
      this.statusDirty = false;
      const status = await this.local.status(this.imported);
      this.context.assertActive();
      if (!this.active || generation !== this.publishGeneration) return;
      const unreadableCloud = [...this.unreadable];
      const notice = this.transportNotice || (unreadableCloud.length
        ? `読み込めなかったプロジェクトが${unreadableCloud.length}件あります。他のプロジェクトは利用できます。`
        : this.transportNotice);
      const previous = this.state;
      if (!this.refreshNeeded &&
        JSON.stringify([status.conflicts, status.undo, status.imports, notice, unreadableCloud]) ===
        JSON.stringify([previous.conflicts, previous.undo, previous.imports, previous.notice, previous.unreadableCloud])) return;
      this.refreshNeeded = false;
      this.state = { ...this.state, ...status, notice, unreadableCloud, generation: this.state.generation + 1 };
      for (const listener of this.listeners) listener();
    } catch { if (this.active && generation === this.publishGeneration) this.statusDirty = true; }
  }
  private failed = (error: unknown) => {
    if (!this.active) return;
    this.setInitialProjectList("waiting");
    this.statusDirty = true;
    this.failures++;
    const code = (error as { code?: string })?.code ?? "";
    const terminal = /permission-denied|unauthenticated|resource-exhausted|SYNC_DATA_INVALID|invalid-argument/.test(code);
    const offline = globalThis.navigator?.onLine === false;
    if (terminal || (this.failures >= 5 && !offline)) {
      void this.publish(/unauthenticated/.test(code) && !this.context.account_id?.startsWith("dev_shared_")
        ? "他の端末に変更を同期できません。Googleアカウントで再ログインしてください。"
        : "他の端末に変更を同期できていません。この端末の保存データは保持されています。時間をおいても続く場合は接続と保存容量を確認してください。");
    }
  };
  wake = () => {
    if (!this.active) return;
    if (this.running) { this.again = true; return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.run(); }, 250);
  };
  async run() {
    if (!this.active || this.running) return;
    this.running = true; this.again = false;
    this.setInitialProjectList("loading");
    try {
      if (!this.initialized) {
        this.imported = await this.importAnonymous();
        await this.local.initialize(this.imported, true);
        await this.publish();
        this.initialized = true;
      }
      this.context.assertActive();
      if (this.subscriptionFailed) {
        this.unsubscribe?.(); this.remote?.dispose(); this.remote = undefined;
        this.subscriptionFailed = false;
      }
      if (!this.remote) {
        this.remote = await this.createRemote();
        this.context.assertActive();
        this.unsubscribe = this.remote.subscribe(() => { this.remoteGeneration++; this.remoteChanged = true; this.wake(); }, error => { this.remoteGeneration++; this.remoteChanged = true; this.subscriptionFailed = true; this.failed(error); this.wake(); });
      }
      // Check invalidated remote records before sending durable local changes.
      // receive recognizes an already committed mutation by its version.
      if (this.remoteChanged) {
        this.remoteChanged = false;
        try {
          const generation = this.remoteGeneration;
          const unreadableBodies = new Set<string>();
          const received = await atProjectStage("cloud-fetch", () => this.remote!.list(unreadableBodies));
          const { unreadable, repaired } = await this.local.receive(received, { allowInvalidActive: true,
            stillCurrent: () => this.active && generation === this.remoteGeneration });
          if (shareEnabled && this.active && generation === this.remoteGeneration) {
            const versions = new Map<string, string>();
            for (const { id, deletion, version } of received) if (deletion !== "ACTIVE") {
              if (this.deletedVersions.get(id) !== version) this.shareCleanupPending.add(id);
              versions.set(id, version);
            }
            this.deletedVersions = versions;
          }
          this.unreadable = new Set([...unreadableBodies, ...unreadable]);
          this.setInitialProjectList("received");
          if (repaired.length) await this.publish(undefined, true);
        } catch (error) { this.remoteChanged = true; throw error; }
      }
      for (const mutations of await this.local.pending()) {
        if (mutations.some(mutation => this.unreadable.has(mutation.value.id))) continue;
        if (!await this.local.markSending(mutations)) { this.again = true; continue; }
        const generation = this.remoteGeneration;
        const result = await this.remote.commit(mutations);
        this.context.assertActive();
        if (result.committed) {
          if (shareEnabled) {
            for (const { value } of mutations) if (value.deletion !== "ACTIVE") {
              this.deletedVersions.set(value.id, value.version);
              this.shareCleanupPending.add(value.id);
            }
          }
          await this.local.acknowledge(mutations);
        } else {
          this.remoteChanged = true;
          const { unreadable, repaired } = await this.local.receive(result.conflicts, { allowInvalidActive: true,
            stillCurrent: () => this.active && generation === this.remoteGeneration });
          for (const id of unreadable) this.unreadable.add(id);
          for (const id of repaired) this.unreadable.delete(id);
          if (repaired.length) await this.publish(undefined, true);
          this.again = true;
        }
      }
      if (!this.remoteInitialized && !this.remoteChanged && !this.unreadable.size) {
        // A returning device may have an existing Latest only in the cloud.
        // Keep the claimed anonymous originals durable until this union is known.
        await this.local.confirmImports();
        this.remoteInitialized = true;
        this.again = true;
      }
      this.failures = 0;
      await this.publish("", true);
    } catch (error) { this.failed(error); }
    finally {
      this.running = false;
      if (shareEnabled) this.reconcileShares();
      if (!this.active) this.remote?.dispose();
      if (this.active) this.timer = setTimeout(() => { void this.run(); }, this.again ? 250 : Math.min(60_000, 15_000 * Math.max(1, this.failures)));
    }
  }
  async retrieve(id: string) {
    this.context.assertActive();
    const generation = this.remoteGeneration;
    const remote = this.remote;
    if (!remote?.get) { this.wake(); return false; }
    try {
      const repaired = await this.local.retrieve(id, () => remote.get!(id),
        () => this.active && remote === this.remote && generation === this.remoteGeneration);
      this.context.assertActive();
      if (repaired) this.unreadable.delete(id);
      return repaired;
    } finally { await this.publish(undefined, true); }
  }
  async resolve(id: string, choice: ConflictChoice) {
    const selected = await this.local.resolve(id, choice);
    await this.publish(); this.wake(); return selected;
  }
  async importLatest(id: string, name: string | null) {
    const record = this.imported.find(row => row.id === id);
    if (!record) return;
    await this.local.importLatest(record, name);
    await this.publish(); this.wake();
  }
  async undo(id: string) { await this.local.undo(id); await this.publish(); this.wake(); }
  dispose() {
    this.channel?.close();
    this.active = false; clearTimeout(this.timer); clearInterval(this.statusTimer);
    globalThis.removeEventListener?.("online", this.wake);
    globalThis.removeEventListener?.("focus", this.wake);
    this.unsubscribe?.(); this.remote?.dispose(); this.listeners.clear();
  }
}
