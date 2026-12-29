import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";
import { initializeApp, deleteApp } from "firebase/app";
import { collection, connectFirestoreEmulator, deleteDoc, deleteField, disableNetwork, doc, getDoc, getDocFromServer, getDocsFromServer,
  getFirestore, serverTimestamp, setDoc, terminate, updateDoc, writeBatch, type DocumentReference } from "firebase/firestore";
import { MAX_DECODED_BYTES, SYNC_PAYLOAD_PREFIX } from "../src/syncPayload";
import { FirestoreSyncRepository } from "../src/firestoreSyncRepository";
import { beginAccountDeletion } from "../src/accountLifecycle";
import { validWbValue } from "../src/weightBalance";
import { firestoreWeightBalance } from "../src/firestoreWeightBalance";
import { IDBFactory } from "fake-indexeddb";
import { AccountProjectRepository } from "../src/accountProjectRepository";
import { AccountSyncController } from "../src/accountSyncController";
import type { LocalProjectRecord } from "../src/localProjectRepository";
import type { Project } from "../src/types";
import type { SyncProject } from "../src/accountSync";

test("Firestore Rules enforce Google ownership, CAS, atomic batches and irreversible expiry", async () => {
  const subject = `rules-${crypto.randomUUID()}`;
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "firebase-owner", firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const repository = new FirestoreSyncRepository(db, subject, () => {});
  const value = { revision: 1, id: crypto.randomUUID(), version: crypto.randomUUID(), latestDeviceId: null, deletion: "ACTIVE", undoUntil: null,
    record: { id: "test-payload", nested: [[1, 2]], provenance: "retained" } } as unknown as SyncProject;
  value.record.id = value.id;
  try {
    expect(await repository.commit([{ expectedVersion: null, value }])).toEqual({ committed: true });
    expect((await repository.list())[0]?.record).toEqual(value.record);
    expect(await repository.get(value.id)).toEqual(value);
    expect(await repository.get(crypto.randomUUID())).toBeNull();
    const ref = doc(db, "googleAccounts", subject, "projects", value.id);
    const raw = (await getDoc(ref)).data()!;
    await expect(setDoc(ref, { ...raw, version: "stale", baseVersion: null })).rejects.toMatchObject({ code: "permission-denied" });
    await expect(getDoc(doc(db, "googleAccounts", "someone-else", "projects", value.id))).rejects.toMatchObject({ code: "permission-denied" });
    await expect(setDoc(doc(db, "googleAccounts", "someone-else", "projects", value.id), raw)).rejects.toMatchObject({ code: "permission-denied" });
    const pending = { ...value, revision: 2, version: crypto.randomUUID(), deletion: "PENDING_DELETE" as const, undoUntil: Date.now() - 1000 };
    await repository.commit([{ expectedVersion: value.version, value: pending }]);
    const copy = { ...value, id: crypto.randomUUID(), version: crypto.randomUUID() };
    copy.record = { ...value.record, id: copy.id };
    const result = await repository.commit([{ expectedVersion: pending.version, value: { ...value, version: crypto.randomUUID() } }, { expectedVersion: null, value: copy }]);
    expect(result.committed).toBe(false);
    expect((await getDoc(doc(db, "googleAccounts", subject, "projects", copy.id))).exists()).toBe(false);
    await expect(setDoc(ref, { ...raw, revision: 3, baseVersion: pending.version, version: crypto.randomUUID() })).rejects.toMatchObject({ code: "permission-denied" });
    const tombstone = { ...pending, revision: 3, deletion: "DELETED" as const, version: crypto.randomUUID() };
    expect(await repository.commit([{ expectedVersion: pending.version, value: tombstone }])).toEqual({ committed: true });
  } finally { repository.dispose(); await terminate(db); await deleteApp(app); }
});

function lifecycleAccount() {
  const subject = `lifecycle-${crypto.randomUUID()}`;
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: `firebase-${subject}`,
    firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const account = doc(db, "googleAccounts", subject);
  const identity = JSON.stringify(["autonavlog.account.v1", "https://accounts.google.com", subject]);
  return {
    db, account,
    v1: `account_v1_${createHash("sha256").update(identity).digest("hex")}`,
    transition: (accountId: string, state: "ACTIVE" | "DELETING" | "DELETED") =>
      setDoc(account, { schema: 1, accountId, state }),
    close: async () => { await terminate(db); await deleteApp(app); },
  };
}

const projectData = (id: string) => ({ schema: 1, id, version: crypto.randomUUID(), revision: 1, baseVersion: null,
  latestDeviceId: null, deletion: "ACTIVE", undoUntil: null, payload: JSON.stringify({ id }) });
const denied = (request: Promise<unknown>) => expect(request).rejects.toMatchObject({ code: "permission-denied" });

test("#262 account deletion allows owner cleanup, blocks writes and isolates re-registration", async () => {
  const { account, v1, transition, close } = lifecycleAccount();
  const other = lifecycleAccount();
  const v2 = `account_v2_${crypto.randomUUID()}`;
  const legacy = doc(account, "projects", crypto.randomUUID());
  const successor = doc(account, "generations", v2, "projects", crypto.randomUUID());
  const original = projectData(legacy.id);
  try {
    await setDoc(legacy, original);
    await transition(v1, "ACTIVE");
    expect((await getDocFromServer(legacy)).data()).toEqual(original);
    await setDoc(legacy, { ...original, baseVersion: original.version, version: crypto.randomUUID(), revision: 2 });
    await denied(transition(v2, "ACTIVE"));
    for (const [id, project] of [[v1, legacy], [v2, successor]] as const) {
      const initial = id === v1 ? original : projectData(project.id);
      if (id === v2) {
        await transition(v2, "ACTIVE");
        await denied(getDocFromServer(legacy));
        await denied(setDoc(legacy, original));
        await setDoc(successor, initial);
      }
      const data = (await getDocFromServer(project)).data()!;
      expect(data.id).toBe(project.id);
      const foreign = doc(other.db, project.path);
      await denied(getDocFromServer(foreign));
      await denied(deleteDoc(project));
      const update = { ...data, revision: data.revision + 1, version: crypto.randomUUID(), baseVersion: data.version };
      await denied(setDoc(foreign, update));
      await transition(id, "DELETING");
      expect((await getDocsFromServer(project.parent)).docs.map(row => row.id)).toEqual([project.id]);
      expect((await getDocFromServer(project)).data()).toEqual(data);
      await denied(getDocFromServer(foreign));
      await denied(deleteDoc(foreign));
      await denied(setDoc(project, update));
      await deleteDoc(project);
      await denied(setDoc(project, initial));
      expect((await getDocsFromServer(project.parent)).empty).toBe(true);
      await transition(id, "DELETED");
      await denied(getDocFromServer(project));
      await denied(setDoc(project, initial));
    }
  } finally { await Promise.all([close(), other.close()]); }
});

test("Rules bound the Undo window at create/update and reject extending a pending deletion", async () => {
  const subject = "deadline-" + crypto.randomUUID();
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "owner", firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const id = crypto.randomUUID(), ref = doc(db, "googleAccounts", subject, "projects", id);
  const raw = { schema: 1, id, version: crypto.randomUUID(), revision: 1, baseVersion: null,
    latestDeviceId: null, deletion: "ACTIVE", undoUntil: null, payload: JSON.stringify({ id }) };
  try {
    await expect(setDoc(ref, { ...raw, deletion: "PENDING_DELETE", undoUntil: Date.now() + 60_000 })).rejects.toMatchObject({ code: "permission-denied" });
    await setDoc(ref, raw);
    const pending = { ...raw, baseVersion: raw.version, revision: 2, version: crypto.randomUUID(), deletion: "PENDING_DELETE", undoUntil: Date.now() + 8_000 };
    await expect(setDoc(ref, { ...pending, undoUntil: Date.now() + 60_000 })).rejects.toMatchObject({ code: "permission-denied" });
    await setDoc(ref, pending);
    const next = { ...pending, baseVersion: pending.version, revision: 3, version: crypto.randomUUID() };
    await expect(setDoc(ref, { ...next, undoUntil: pending.undoUntil + 1_000 })).rejects.toMatchObject({ code: "permission-denied" });
    await setDoc(ref, next);
    await setDoc(ref, { ...next, baseVersion: next.version, revision: 4, version: crypto.randomUUID(), deletion: "ACTIVE", undoUntil: null });
  } finally { await terminate(db); await deleteApp(app); }
});

test("Firestore adapter rejects missing/mismatched payload identities and malformed JSON before domain hydration", async () => {
  const subject = "payload-" + crypto.randomUUID();
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "owner", firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const repository = new FirestoreSyncRepository(db, subject, () => {});
  const id = crypto.randomUUID(), ref = doc(db, "googleAccounts", subject, "projects", id);
  let version: string | null = null, revision = 0;
  try {
    for (const payload of [JSON.stringify({ id: "different" }), "{}", "null", "{broken", SYNC_PAYLOAD_PREFIX + "invalid"]) {
      const next = crypto.randomUUID();
      await setDoc(ref, { schema: 1, id, version: next, baseVersion: version, revision: ++revision,
        latestDeviceId: null, deletion: "ACTIVE", undoUntil: null, payload });
      version = next;
      const unreadable = new Set<string>();
      expect(await repository.list(unreadable)).toEqual([]);
      expect([...unreadable]).toEqual([id]);
      await expect(repository.get(id)).rejects.toMatchObject({ code: "SYNC_DATA_INVALID" });
      await expect(repository.list()).rejects.toMatchObject({ code: "SYNC_DATA_INVALID" });
      await expect(repository.commit([{ expectedVersion: next, value: { id } as SyncProject }])).rejects.toMatchObject({ code: "SYNC_DATA_INVALID" });
    }
  } finally { repository.dispose(); await terminate(db); await deleteApp(app); }
});


test("#650 isolates an unreadable active document and resumes after a confirmed repair", async () => {
  const subject = "partial-" + crypto.randomUUID();
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "owner",
    firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const remote = new FirestoreSyncRepository(db, subject, () => {});
  const ref = (id: string) => doc(db, "googleAccounts", subject, "projects", id);
  const context = { account_id: subject, assertActive() {}, onClose() { return () => {}; } };
  const factory = new IDBFactory();
  const local = new AccountProjectRepository(async raw => raw as LocalProjectRecord, context,
    "device", async record => record, () => factory);
  const record = (name: string, saved = true): LocalProjectRecord => {
    const id = crypto.randomUUID(), updatedAt = new Date().toISOString();
    const draft = { id, name, revision: 0, status: "DRAFT", updated_at: updatedAt } as Project;
    return { schemaVersion: 2, id, token: crypto.randomUUID(), draft, checkpoint: saved ? draft : null,
      lastCalculation: null, updatedAt };
  };
  const upload = record("unrelated upload"), download = record("healthy download");
  const previous = record("previous Latest", false), edit = record("pending save"), anonymous = record("anonymous Latest", false);
  const envelope = (id: string, payload: string) => ({ schema: 1, id, version: crypto.randomUUID(),
    revision: 1, baseVersion: null, latestDeviceId: null, deletion: "ACTIVE", undoUntil: null, payload });
  const broken = envelope(edit.id, "{broken");
  let controller: AccountSyncController | undefined;
  try {
    await local.write(previous, null, false);
    await local.write(edit, null, true); // Saving also retires the previous Latest in the same commit.
    await local.write(upload, null, false);
    await setDoc(ref(download.id), envelope(download.id, JSON.stringify(download)));
    await setDoc(ref(edit.id), broken);
    controller = new AccountSyncController(local, context, async () => remote, async () => [anonymous]);
    await controller.run();
    expect(controller.getState()).toMatchObject({ initialProjectList: "received", unreadableCloud: [edit.id] });
    expect(await local.read(download.id)).toEqual(download);
    expect((await remote.get(upload.id))?.record).toEqual(upload);
    expect(await local.read(edit.id)).toEqual(edit);
    expect((await local.pending()).map(group => group.map(m => m.value.id).sort()))
      .toEqual([[previous.id, edit.id].sort()]);
    expect((await getDoc(ref(edit.id))).data()).toEqual(broken);
    expect(await remote.get(previous.id)).toBeNull();
    expect(await remote.get(anonymous.id)).toBeNull();

    const namedDraft = { ...anonymous.draft, name: "saved during quarantine" };
    const named = { ...anonymous, token: crypto.randomUUID(), draft: namedDraft, checkpoint: namedDraft };
    await local.write(named, anonymous.token, false);
    await expect.poll(async () => (await remote.get(named.id))?.record).toEqual(named);
    expect(controller.getState().unreadableCloud).toEqual([edit.id]);

    const repaired = { ...edit, draft: { ...edit.draft, name: "repaired cloud version" } };
    await setDoc(ref(edit.id), { ...broken, revision: 2, version: crypto.randomUUID(),
      baseVersion: broken.version, payload: JSON.stringify(repaired) });
    await expect.poll(() => controller!.getState().unreadableCloud).toEqual([]);
    expect(controller.getState().conflicts.map(item => item.id)).toEqual([edit.id]);
    expect(await local.read(edit.id)).toEqual(edit);
    expect((await remote.get(edit.id))?.record).toEqual(repaired);
  } finally { controller?.dispose(); remote.dispose(); await terminate(db); await deleteApp(app); }
});

test("#650 an untrusted envelope or unreadable deletion rejects the whole list", async () => {
  const subject = "envelope-" + crypto.randomUUID();
  const projectId = "demo-autonavlog-sync";
  const app = initializeApp({ projectId, apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "owner",
    firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const remote = new FirestoreSyncRepository(db, subject, () => {});
  const id = crypto.randomUUID();
  // Seed malformed historical metadata through the emulator admin endpoint; normal writes enforce Rules.
  const url = `http://127.0.0.1:8088/v1/projects/${projectId}/databases/(default)/documents/googleAccounts/${subject}/projects/${id}`;
  try {
    for (const [documentId, deletion] of [[id, "UNKNOWN"], ["wrong-id", "ACTIVE"], [id, "PENDING_DELETE"], [id, "DELETED"]]) {
      const response = await fetch(url, { method: "PATCH", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
        body: JSON.stringify({ fields: { schema: { integerValue: "1" }, revision: { integerValue: "1" },
          version: { stringValue: "one" }, id: { stringValue: documentId }, deletion: { stringValue: deletion },
          undoUntil: { integerValue: "1" }, payload: { stringValue: "{broken" } } }) });
      expect(response.status).toBe(200);
      const unreadable = new Set<string>();
      await expect(remote.list(unreadable)).rejects.toMatchObject({ code: "SYNC_DATA_INVALID" });
      expect(unreadable.size).toBe(0);
    }
  } finally { remote.dispose(); await terminate(db); await deleteApp(app); }
});

test("large compressed records retain CAS, lost-ACK replay and atomic failures", async () => {
  const subject = `compressed-${crypto.randomUUID()}`;
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: "owner",
    firebase: { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const repository = new FirestoreSyncRepository(db, subject, () => {});
  const id = crypto.randomUUID(), ref = doc(db, "googleAccounts", subject, "projects", id);
  const value = { id, version: crypto.randomUUID(), revision: 1, latestDeviceId: null,
    deletion: "ACTIVE", undoUntil: null, record: { id, calculation: "完全な結果 🌤️".repeat(100_000) } } as unknown as SyncProject;
  try {
    expect(await repository.commit([{ expectedVersion: null, value }])).toEqual({ committed: true });
    const stored = (await getDoc(ref)).data()!;
    expect(stored.payload.startsWith(SYNC_PAYLOAD_PREFIX)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(value.record)).length).toBeGreaterThan(1_048_576);
    expect((await repository.list())[0]?.record).toEqual(value.record);
    expect(await repository.commit([{ expectedVersion: null, value }])).toEqual({ committed: true });
    expect((await getDoc(ref)).data()).toEqual(stored); // Lost acknowledgement never rewrites.
    const next = { ...value, version: crypto.randomUUID(), revision: 2 };
    expect((await getDoc(ref)).data()).toEqual(stored);
    expect((await repository.commit([{ expectedVersion: null, value: next }])).committed).toBe(false);
    const tooBigId = crypto.randomUUID();
    const tooBig = { ...value, id: tooBigId, record: { id: tooBigId, data: "x".repeat(MAX_DECODED_BYTES + 1) } } as unknown as SyncProject;
    await expect(repository.commit([{ expectedVersion: value.version, value: next }, { expectedVersion: null, value: tooBig }])).rejects.toMatchObject({ code: "invalid-argument" });
    expect((await getDoc(ref)).data()).toEqual(stored);
    expect((await getDoc(doc(db, "googleAccounts", subject, "projects", tooBigId))).exists()).toBe(false);
    expect(await repository.commit([{ expectedVersion: value.version, value: next }])).toEqual({ committed: true });
    expect((await repository.list())[0]?.record).toEqual(value.record);
  } finally { repository.dispose(); await terminate(db); await deleteApp(app); }
});

function writeShared(ref: DocumentReference, before: { value: object; archived?: number; revision?: number } | null,
  after: { revision?: number; archived?: number; value: object }, version = String(after.revision ?? after.archived), at: unknown = serverTimestamp(), extra = {}) {
  const batch = writeBatch(ref.firestore);
  batch.set(ref, after);
  batch.set(doc(ref, "history", version), { ...before?.value, ...(before?.archived && { archived: true }), at, ...extra });
  return batch.commit();
}

function wbClient(anonymous = false) {
  const subject = crypto.randomUUID(), accountId = `account_v2_${crypto.randomUUID()}`;
  const app = initializeApp({ projectId: "demo-autonavlog-sync", apiKey: "test" }, subject);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8088, { mockUserToken: { sub: subject, firebase: anonymous
    ? { sign_in_provider: "anonymous", identities: {} }
    : { sign_in_provider: "google.com", identities: { "google.com": [subject] } } } });
  const identity = { db, subject, accountId, assert: () => {} };
  const account = doc(db, "googleAccounts", subject);
  return { ...identity, account, repo: firestoreWeightBalance(identity),
    register: () => setDoc(account, { schema: 1, accountId, state: "ACTIVE" }),
    close: async () => { await terminate(db); await deleteApp(app); } };
}

test("allows a verified Google account to read and update SR22 G6 shared masters with a matching generation", async () => {
  const a = wbClient(), b = wbClient(), guest = wbClient(true);
  const id = `TEST-${a.subject.toUpperCase()}`;
  const value = { registration: id, emptyWeightLb: 2000.5, momentIndex: 280.27005 };
  const ref = doc(a.db, "wb", "aircraft", "records", id);
  const denied = { code: "permission-denied" };
  try {
    await a.register();
    await expect(getDocFromServer(doc(b.db, ref.path))).rejects.toMatchObject(denied);
    await b.register();
    const first = await a.repo.save("aircraft", { id, value, revision: 0 });
    expect(first?.revision).toBe(1);
    expect(await b.repo.list("aircraft")).toContainEqual(first);
    const changed = await b.repo.save("aircraft", { ...first!, value: { ...value, momentIndex: 281 } });
    expect(changed?.revision).toBe(2);
    expect(changed?.value).toEqual({ ...value, momentIndex: 281 });
    expect(await a.repo.save("aircraft", first!)).toBeNull();
    expect(await a.repo.list("aircraft")).toContainEqual(changed);
    await expect(setDoc(ref, { value, revision: 2 })).rejects.toMatchObject(denied);
    await expect(deleteDoc(ref)).rejects.toMatchObject(denied);
    for (const invalid of [{ ...value, registration: "TEST" }, { ...value, extra: "TEST" },
      { registration: id, momentIndex: 280 }, { registration: id, emptyWeightLb: 2000 },
      { emptyWeightLb: 2000, momentIndex: 280 }, { ...value, momentIndex: 0 },
      { ...value, momentIndex: Infinity }, { ...value, momentIndex: NaN }, { ...value, emptyWeightLb: -1 }]) {
      expect(validWbValue("aircraft", id, invalid)).toBe(false);
      await expect(writeShared(ref, { value: changed!.value, revision: 2 }, { value: invalid, revision: 3 })).rejects.toMatchObject(denied);
    }
    const instructorRef = doc(a.db, "wb", "instructor", "records", a.subject);
    for (const name of ["\u00a0", "\ufeff", "\u000b", "\u2002\u2028\u2029\u205f", " \r\n\t\n"]) {
      await expect(writeShared(instructorRef, null, { revision: 1, value: { name, weightLb: 150 } })).rejects.toMatchObject(denied);
    }
    const instructor = await a.repo.save("instructor", { id: a.subject, revision: 0, value: { name: "TEST\nA", weightLb: 150 } });
    expect(instructor?.value.name).toBe("TEST\nA");
    expect(await b.repo.list("instructor")).toContainEqual(instructor);
    await expect(deleteDoc(instructorRef)).rejects.toMatchObject(denied);
    const baggage = (await a.repo.list("baggage"))[0] ?? { id: "baggage", revision: 0 };
    const saved = await a.repo.save("baggage", { ...baggage, value: { fixedLb: 0, perPersonLb: 3.25 } });
    expect(await b.repo.list("baggage")).toEqual([saved]);
    const latest = { revision: saved!.revision, value: saved!.value };
    expect((await b.repo.history("baggage", "baggage"))[0].after).toEqual(saved);
    await expect(writeShared(doc(a.db, "wb/baggage/records/baggage"), latest,
      { value: latest.value, archived: latest.revision + 1 })).rejects.toMatchObject(denied);
    await expect(deleteDoc(doc(a.db, "wb/baggage/records/baggage"))).rejects.toMatchObject(denied);
    await expect(b.repo.save("baggage", { ...saved!, value: { fixedLb: -1, perPersonLb: 0 } })).rejects.toThrow("WB_INVALID");
    await expect(writeShared(doc(a.db, "wb/baggage/records/other"), null, { revision: 1, value: saved!.value })).rejects.toMatchObject(denied);
    await expect(getDocFromServer(doc(guest.db, ref.path))).rejects.toMatchObject(denied);
    await expect(writeShared(doc(guest.db, ref.path), { value: changed!.value, revision: 2 },
      { value, revision: 3 })).rejects.toMatchObject(denied);
    await expect(firestoreWeightBalance({ ...a, accountId: "old" }).save("aircraft", changed!)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
    await beginAccountDeletion(a.account, a.accountId);
    await updateDoc(a.account, { state: "DELETED" });
    expect(await b.repo.list("aircraft")).toContainEqual(changed);
    expect(await b.repo.list("instructor")).toContainEqual(instructor);
    expect(await b.repo.list("baggage")).toEqual([saved]);
    await disableNetwork(b.db);
    await expect(b.repo.list("aircraft")).rejects.toMatchObject({ code: "unavailable" });
  } finally { await Promise.all([a.close(), b.close(), guest.close()]); }
});

test("restores private students with the same ID and content and erases active and deleted students on account withdrawal", async () => {
  const a = wbClient(), b = wbClient(), guest = wbClient(true);
  const value = { name: "TEST\nA", weightLb: 140.5 };
  const row = { id: "self", revision: 0, value };
  try {
    await a.register();
    await b.register();
    const sharedHistory = () => Promise.all((["aircraft", "instructor", "baggage"] as const).map(kind => b.repo.history(kind)));
    const before = await sharedHistory();
    const first = (await a.repo.save("student", row))!;
    await denied(updateDoc(a.account, { wbStudents: deleteField() }));
    const peer = (await a.repo.save("student", { id: "peer", revision: 0, value: { name: "TEST-B", weightLb: 150 } }))!;
    expect(await a.repo.list("student")).toEqual(expect.arrayContaining([first, peer]));
    expect(await b.repo.list("student")).toEqual([]);
    const stored = (await getDocFromServer(a.account)).data()!.wbStudents;
    for (const client of [b, guest]) {
      const other = doc(client.db, a.account.path);
      await denied(getDocFromServer(other));
      await denied(updateDoc(other, { wbStudents: { changedId: "peer", rows: { ...stored.rows, peer: { archived: 2, value: peer.value } } } }));
    }
    await denied(guest.repo.list("student"));
    await denied(guest.repo.history("instructor"));
    await denied(guest.repo.save("student", row));
    const shared = doc(a.db, "wb/student/records/self");
    await denied(getDocFromServer(shared));
    await denied(writeShared(shared, null, stored.rows.self));
    await denied(getDocsFromServer(collection(shared, "history")));
    const update = (rows: object) => updateDoc(a.account, { wbStudents: { changedId: "self", rows } });
    for (const invalid of [{ ...value, weightLb: 0 }, { ...value, name: "　\r\n" }, { ...value, extra: true }]) {
      await denied(update({ ...stored.rows, self: { revision: 2, value: invalid } }));
    }
    await denied(update({ self: { revision: 2, value } }));
    await denied(update({ ...stored.rows, self: { revision: 3, value } }));
    const edited = { ...first, value: { ...value, weightLb: 145 } };
    const race = await Promise.all([a.repo.save("student", edited), a.repo.save("student", edited)]);
    const next = { ...edited, revision: 2 };
    expect(race.filter(Boolean)).toEqual([next]);
    expect(await a.repo.save("student", first, "withdraw")).toBeNull();
    await denied(update({ peer: stored.rows.peer }));
    await denied(update({ ...stored.rows, self: { archived: 3, value } }));
    const archived = (await a.repo.save("student", next, "withdraw"))!;
    expect(archived).toEqual({ ...next, revision: 3, withdrawn: true });
    expect(await a.repo.save("student", next)).toBeNull();
    expect(await a.repo.save("student", row)).toBeNull();
    expect(await a.repo.list("student")).toEqual([peer]);
    expect(await a.repo.list("student", true)).toEqual(expect.arrayContaining([archived, peer]));
    expect(await b.repo.list("student", true)).toEqual([]);
    await denied(guest.repo.list("student", true));
    const restore = { changedId: "self", rows: { ...stored.rows, self: { revision: 4, value: next.value } } };
    await denied(update({ ...restore.rows, self: { revision: 4, value } }));
    await denied(update({ ...restore.rows, self: { archived: 4, value: next.value } }));
    for (const client of [b, guest]) {
      const other = doc(client.db, a.account.path);
      await denied(getDocFromServer(other));
      await denied(updateDoc(other, { wbStudents: restore }));
    }
    const results = await Promise.all([a.repo.save("student", archived, "restore"), a.repo.save("student", archived, "restore")]);
    const restored = { ...next, revision: 4 };
    expect(results.filter(Boolean)).toEqual([restored]);
    expect(await a.repo.list("student")).toEqual(expect.arrayContaining([restored, peer]));
    expect(await a.repo.save("student", archived, "restore")).toBeNull();
    await a.repo.save("student", peer, "withdraw");
    expect(await sharedHistory()).toEqual(before);
    const retained = (await getDocFromServer(a.account)).data()!.wbStudents;
    expect(retained.rows).toEqual({ self: restore.rows.self, peer: { archived: 2, value: peer.value } });
    const project = doc(a.account, "generations", a.accountId, "projects", crypto.randomUUID());
    const original = projectData(project.id);
    await setDoc(project, original);
    await updateDoc(b.account, { state: "DELETING" });
    await denied(updateDoc(a.account, { state: "DELETING" }));
    expect((await getDocFromServer(a.account)).data()).toMatchObject({ state: "ACTIVE", wbStudents: retained });
    expect((await getDocFromServer(project)).data()).toEqual(original);
    await beginAccountDeletion(a.account, a.accountId);
    expect((await getDocFromServer(a.account)).data()).toEqual({ schema: 1, accountId: a.accountId, state: "DELETING" });
    await denied(getDocFromServer(doc(a.db, "wb/baggage/records/baggage")));
    await denied(updateDoc(a.account, { wbStudents: stored }));
    await deleteDoc(project);
    await updateDoc(a.account, { state: "DELETED" });
    const accountId = `account_v2_${crypto.randomUUID()}`;
    await updateDoc(a.account, { state: "ACTIVE", accountId });
    await expect(a.repo.list("student")).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
    expect(await firestoreWeightBalance({ ...a, accountId }).list("student", true)).toEqual([]);
  } finally { await Promise.all([a.close(), b.close(), guest.close()]); }
});

test("atomically records immutable previous snapshot and server timestamp in change history on shared writes", async () => {
  const a = wbClient(), b = wbClient(), guest = wbClient(true);
  const id = a.subject, value = { name: "TEST", weightLb: 151 };
  const ref = doc(a.db, "wb", "instructor", "records", id);
  const first = { revision: 1, value };
  const log = doc(ref, "history", "1");
  try {
    await a.register();
    await b.register();
    await denied(setDoc(ref, first));
    await denied(setDoc(log, { at: serverTimestamp() }));
    await denied(writeShared(ref, null, first, "1", serverTimestamp(), { after: first }));
    const row = (await a.repo.save("instructor", { id, value, revision: 0 }))!;
    await denied(setDoc(doc(ref, "history", "2"), { ...first.value, at: serverTimestamp() }));
    await denied(updateDoc(log, { at: serverTimestamp() }));
    await denied(deleteDoc(log));
    await denied(getDocFromServer(doc(guest.db, log.path)));
    await denied(getDocsFromServer(collection(guest.db, ref.path, "history")));
    const second = { ...first, revision: 2 };
    await denied(setDoc(ref, second));
    await denied(writeShared(ref, null, second));
    await denied(writeShared(ref, { ...first, value: { ...value, weightLb: 180 } }, second));
    const exiting = writeBatch(a.db);
    exiting.set(ref, second);
    exiting.set(doc(ref, "history", "2"), { ...first.value, at: serverTimestamp() });
    exiting.update(a.account, { state: "DELETING" });
    await denied(exiting.commit());
    await denied(writeShared(ref, first, second, "2", serverTimestamp(), { archived: true }));
    await denied(writeShared(ref, first, second, "2", serverTimestamp(), { wbStudents: first }));
    await denied(writeShared(ref, first, { ...second, archived: 2 }));
    await denied(writeShared(ref, first, second, "3"));
    await denied(writeShared(ref, first, second, "2", new Date(0)));
    await denied(writeShared(ref, first, { archived: 2, value: { ...value, weightLb: 155 } }));
    const edits = await Promise.all([
      a.repo.save("instructor", { ...row, value: { ...value, weightLb: 152 } }),
      b.repo.save("instructor", row, "withdraw"),
    ]);
    expect(edits.filter(Boolean)).toHaveLength(1);
    const winner = edits.find(Boolean)!;
    expect(winner.revision).toBe(2);
    const entries = await b.repo.history("instructor", id);
    expect(entries.map(({ before, after }) => ({ before, after }))).toEqual([
      { before: row, after: winner }, { before: null, after: row },
    ]);
    await beginAccountDeletion(a.account, a.accountId);
    await denied(getDocFromServer(log));
    expect(await b.repo.history("instructor", id)).toEqual(entries);
  } finally { await Promise.all([a.close(), b.close(), guest.close()]); }
});

test("restores archived aircraft and instructor back to active selection and records restore history", async () => {
  const a = wbClient(), b = wbClient();
  try {
    await a.register();
    await b.register();
    for (const kind of ["aircraft", "instructor"] as const) {
      const id = a.subject.toUpperCase();
      const value = kind === "aircraft"
        ? { registration: id, emptyWeightLb: 2000, momentIndex: 240 }
        : { name: "TEST", weightLb: 150 };
      const row = (await a.repo.save(kind, { id, value, revision: 0 }))!;
      const archived = (await b.repo.save(kind, row, "withdraw"))!;
      expect(archived).toEqual({ id, value, revision: 2, withdrawn: true });
      expect(await a.repo.list(kind)).not.toContainEqual(archived);
      expect(await a.repo.list(kind, true)).toContainEqual(archived);
      expect(await a.repo.save(kind, { id, value, revision: 0 })).toBeNull();
      expect(await a.repo.save(kind, row)).toBeNull();
      await expect(a.repo.save(kind, archived)).rejects.toThrow("WB_INVALID");
      const ref = doc(a.db, "wb", kind, "records", id);
      const before = { value, archived: 2 };
      await denied(writeShared(ref, before, { ...before, archived: 3 }));
      const changed = "registration" in value ? { ...value, momentIndex: 260 } : { ...value, weightLb: 155 };
      await denied(writeShared(ref, before, { value: changed, revision: 3 }));
      const restored = await Promise.all([a.repo.save(kind, archived, "restore"), b.repo.save(kind, archived, "restore")]);
      expect(restored.filter(Boolean)).toEqual([{ id, value, revision: 3 }]);
      expect(await b.repo.list(kind)).toContainEqual({ id, value, revision: 3 });
      expect((await a.repo.history(kind, id)).map(row => row.after.revision)).toEqual([3, 2, 1]);
    }
  } finally { await Promise.all([a.close(), b.close()]); }
});

test("preserves aircraft and near-limit instructor values through update, withdrawal and restoration", async () => {
  const a = wbClient();
  const id = a.subject.toUpperCase();
  const value = { registration: id, emptyWeightLb: 2010, momentIndex: 250 };
  try {
    await a.register();
    const first = (await a.repo.save("aircraft", { id, revision: 0, value }))!;
    const update = await a.repo.save("aircraft", { ...first, value: { ...value, momentIndex: 260 } });
    const withdrawn = await a.repo.save("aircraft", update!, "withdraw");
    const restored = await a.repo.save("aircraft", withdrawn!, "restore");
    expect(restored?.value).toEqual({ ...value, momentIndex: 260 });
    const changes = await a.repo.history("aircraft", id);
    expect(changes.map(change => change.before)).toEqual([withdrawn, update, first, null]);
    expect(changes.map(change => change.after)).toEqual([restored, withdrawn, update, first]);
    expect(changes.every(change => change.at instanceof Date)).toBe(true);
    const other = id + "-B";
    const additional = await a.repo.save("aircraft", { id: other, revision: 0, value: { ...value, registration: other } });
    const removed = await a.repo.save("aircraft", additional!, "withdraw");
    const all = await a.repo.history("aircraft");
    expect(all.filter(entry => entry.after.id === id)).toEqual(changes);
    expect(all.filter(entry => entry.after.id === other).map(entry => entry.after)).toEqual([removed, additional]);
    expect(all.every(({ after }, i) => "registration" in after.value && (!i || all[i - 1].at >= all[i].at))).toBe(true);

    const name = "X".repeat(1024 * 1024 - 200);
    const instructor = await a.repo.save("instructor", { id, revision: 0, value: { name, weightLb: 140 } });
    const edited = await a.repo.save("instructor", { ...instructor!, value: { name, weightLb: 145 } });
    const hidden = await a.repo.save("instructor", edited!, "withdraw");
    const active = await a.repo.save("instructor", hidden!, "restore");
    const history = await a.repo.history("instructor", id);
    expect(history.map(change => change.before)).toEqual([hidden, edited, instructor, null]);
    expect(history.map(change => change.after)).toEqual([active, hidden, edited, instructor]);
  } finally { await a.close(); }
});
