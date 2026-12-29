import { getApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { collection, doc, getDocFromServer, getDocsFromServer, getFirestore, onSnapshot, runTransaction,
  type Firestore, type DocumentData, type CollectionReference } from "firebase/firestore";
import { ApplicationError } from "./application";
import { decodeSyncPayload, encodeSyncPayload } from "./syncPayload";
import { accountBoundaryClosed } from "./auth";
import { deletionState, type AccountSyncRepository, type SyncProject, type SyncMutation, type SyncCommit } from "./accountSync";
import type { LocalAccountContext } from "./localProjectRepository";

const invalid = () => new ApplicationError("他の端末の保存データを読み込めません。端末内のデータは保持されています。", "SYNC_DATA_INVALID");
async function decode(data: DocumentData, id: string): Promise<SyncProject | null> {
  if (data.schema !== 1 || data.id !== id || typeof data.version !== "string" || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
    !["ACTIVE", "PENDING_DELETE", "DELETED"].includes(data.deletion) ||
    (data.deletion === "PENDING_DELETE" && !Number.isFinite(data.undoUntil))) {
    throw invalid();
  }
  let record;
  try {
    if (typeof data.payload !== "string") throw invalid();
    record = JSON.parse(await decodeSyncPayload(data.payload));
    if (!record || record.id !== id) throw invalid();
  } catch {
    if (data.deletion === "ACTIVE") return null;
    throw invalid();
  }
  return { id: data.id, version: data.version, revision: data.revision, record, latestDeviceId: data.latestDeviceId,
    deletion: data.deletion, undoUntil: data.undoUntil };
}
async function requireReadable(data: DocumentData, id: string): Promise<SyncProject> {
  const value = await decode(data, id);
  if (!value) throw invalid();
  return value;
}
export function firestoreAccount(context: LocalAccountContext) {
  const auth = getAuth(getApp());
  const user = auth.currentUser;
  if (!user || !context.account_id) throw accountBoundaryClosed();
  const subject = user.providerData.find(identity => identity.providerId === "google.com")?.uid;
  if (!subject) throw accountBoundaryClosed();
  const assert = () => {
    context.assertActive();
    const current = auth.currentUser;
    if (current?.uid !== user.uid || current.providerData.find(identity => identity.providerId === "google.com")?.uid !== subject) throw accountBoundaryClosed();
  };
  return { db: getFirestore(getApp()), subject, assert, accountId: context.account_id };
}
export async function createFirestoreSyncRepository(context: LocalAccountContext): Promise<AccountSyncRepository> {
  const { db, subject, assert, accountId } = firestoreAccount(context);
  return new FirestoreSyncRepository(db, subject, assert, accountId);
}
export class FirestoreSyncRepository implements AccountSyncRepository {
  private active = true;
  private readonly projects;
  constructor(private readonly db: Firestore, subject: string, private readonly assertContext: () => void,
    accountId?: string, projects?: CollectionReference) {
    // Backend key is verified by Rules against the authenticated Google subject.
    // Internal account_id remains independent of provider paths/UIDs.
    this.projects = projects ?? (accountId?.startsWith("account_v2_")
      ? collection(db, "googleAccounts", subject, "generations", accountId, "projects")
      : collection(db, "googleAccounts", subject, "projects"));
  }
  private assert() { this.assertContext(); if (!this.active) throw accountBoundaryClosed(); }
  private assertConfirmed(metadata: { fromCache: boolean; hasPendingWrites: boolean }) {
    this.assert();
    if (metadata.fromCache || metadata.hasPendingWrites) throw new Error("Unconfirmed server snapshot");
  }
  async get(id: string) {
    this.assert();
    const row = await getDocFromServer(doc(this.projects, id));
    this.assertConfirmed(row.metadata);
    const value = row.exists() ? await requireReadable(row.data(), row.id) : null;
    this.assert();
    return value;
  }
  async list(unreadableActive?: Set<string>) {
    this.assert();
    const snapshot = await getDocsFromServer(this.projects);
    this.assertConfirmed(snapshot.metadata);
    const values = await Promise.all(snapshot.docs.map(row => decode(row.data(), row.id)));
    this.assert();
    return values.flatMap((value, index) => {
      if (value) return [value];
      if (!unreadableActive) throw invalid();
      unreadableActive.add(snapshot.docs[index]!.id);
      return [];
    });
  }
  async commit(mutations: SyncMutation[]): Promise<SyncCommit> {
    this.assert();
    return runTransaction(this.db, async transaction => {
      this.assert();
      const refs = mutations.map(mutation => doc(this.projects, mutation.value.id));
      const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
      this.assert();
      const conflicts: SyncProject[] = [];
      for (let index = 0; index < mutations.length; index++) {
        const mutation = mutations[index]!;
        const snapshot = snapshots[index]!;
        const current = snapshot.exists() ? await requireReadable(snapshot.data(), snapshot.id) : null;
        if (current?.version === mutation.value.version) continue; // retry after lost acknowledgement
        if ((current?.version ?? null) !== mutation.expectedVersion ||
          (current && deletionState(current) === "DELETED" && deletionState(mutation.value) !== "DELETED")) {
          if (current) conflicts.push(current);
          else throw new ApplicationError("同期先のProjectを確認できません。", "SYNC_DATA_INVALID");
        }
      }
      this.assert();
      if (conflicts.length) return { committed: false, conflicts };
      // Encode the entire atomic group before staging any write. Replays need no encoding.
      const payloads = await Promise.all(mutations.map((mutation, index) =>
        snapshots[index]!.data()?.version === mutation.value.version ? undefined
          : encodeSyncPayload(JSON.stringify(mutation.value.record))));
      this.assert();
      for (let index = 0; index < mutations.length; index++) {
        const { value, expectedVersion } = mutations[index]!;
        if (snapshots[index]!.data()?.version === value.version) continue;
        transaction.set(refs[index]!, { schema: 1, id: value.id, version: value.version, revision: value.revision,
          baseVersion: expectedVersion, latestDeviceId: value.latestDeviceId,
          deletion: deletionState(value), undoUntil: value.undoUntil, payload: payloads[index]! });
      }
      return { committed: true };
    }, { maxAttempts: 1 }); // The durable controller owns retry/backoff.
  }
  subscribe(changed: () => void, failed: (error: unknown) => void) {
    this.assert();
    // Snapshot is an invalidation signal only. Never treat SDK cache/optimistic
    // pending writes as remotely committed data.
    return onSnapshot(this.projects, { includeMetadataChanges: true }, snapshot => {
      if (this.active && !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) changed();
    }, failed);
  }
  dispose() { this.active = false; }
}
