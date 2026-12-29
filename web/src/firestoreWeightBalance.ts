import { collection, deleteField, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp, Timestamp,
  type DocumentData, type SnapshotMetadata } from "firebase/firestore";
import { accountBoundaryClosed } from "./auth";
import type { firestoreAccount } from "./firestoreSyncRepository";
import { nextWbRow, validWbValue, type WbAction, type WbChange, type WbKind, type WbRepository, type WbRow, type WbShared } from "./weightBalance";

function decode<K extends WbKind>(kind: K, id: string, data: DocumentData): WbRow<K> {
  const withdrawn = "archived" in data && (kind === "aircraft" || kind === "instructor");
  const revision = withdrawn ? data.archived : data.revision;
  if (Object.keys(data).length !== 2 || !Number.isSafeInteger(revision) || revision < 1 ||
      !validWbValue(kind, id, data.value)) throw new Error("WB_INVALID");
  return { id, revision, value: data.value, ...(withdrawn && { withdrawn: true }) };
}

export function firestoreWeightBalance({ db, subject, accountId, assert }: ReturnType<typeof firestoreAccount>): WbRepository {
  const account = doc(db, "googleAccounts", subject);
  const records = (kind: WbKind) => collection(db, "wb", kind, "records");
  function active(data: DocumentData | undefined) {
    assert();
    if (data?.accountId !== accountId || data.state !== "ACTIVE") throw accountBoundaryClosed();
    return data;
  }
  function confirmed(metadata: SnapshotMetadata) {
    assert();
    if (metadata.fromCache || metadata.hasPendingWrites) throw new Error("WB_UNCONFIRMED");
  }
  async function readOwner() {
    assert();
    const owner = await getDocFromServer(account);
    confirmed(owner.metadata);
    return active(owner.data());
  }
  async function recordHistory(kind: WbShared, head: WbRow) {
    const { id } = head;
    const ref = doc(records(kind), id);
    const snapshot = await getDocsFromServer(collection(ref, "history"));
    confirmed(snapshot.metadata);
    const changes: (Omit<WbChange, "at"> & { at: Timestamp })[] = [];
    let after = head;
    for (const entry of snapshot.docs.sort((a, b) => Number(b.id) - Number(a.id))) {
      if (Number(entry.id) > head.revision) continue;
      const { at, archived, ...value } = entry.data();
      if (!(at instanceof Timestamp) || entry.id !== String(after.revision)) throw new Error("WB_INVALID");
      const previous = after.revision === 1 ? null : decode(kind, id, {
        [archived ? "archived" : "revision"]: after.revision - 1, value,
      });
      changes.push({ before: previous, after, at });
      if (!previous) break;
      after = previous;
    }
    return changes;
  }
  return {
    async list<K extends WbKind>(kind: K, includeWithdrawn = false) {
      const data = await readOwner();
      if (kind === "student") {
        const rows: Record<string, DocumentData> = data.wbStudents?.rows ?? {};
        return Object.entries(rows).map(([id, row]) => decode(kind, id, row));
      }
      const snapshot = await getDocsFromServer(records(kind));
      confirmed(snapshot.metadata);
      return snapshot.docs.map(row => decode(kind, row.id, row.data())).filter(row => includeWithdrawn || !row.withdrawn);
    },
    async history(kind, id) {
      await readOwner();
      // Pin the parent revisions first to exclude subsequent concurrent updates.
      const current = id === undefined ? await getDocsFromServer(records(kind))
        : await getDocFromServer(doc(records(kind), id));
      confirmed(current.metadata);
      const parents = "docs" in current ? current.docs : current.exists() ? [current] : [];
      const groups = await Promise.all(parents.map(row => recordHistory(kind, decode(kind, row.id, row.data()))));
      return groups.flat()
        .sort((a, b) => b.at.seconds - a.at.seconds || b.at.nanoseconds - a.at.nanoseconds)
        .map(change => ({ ...change, at: change.at.toDate() }));
    },
    async save<K extends WbKind>(kind: K, row: WbRow<K>, action?: WbAction) {
      assert();
      if (!validWbValue(kind, row.id, row.value)) throw new Error("WB_INVALID");
      const ref = kind === "student" ? null : doc(records(kind), row.id);
      const result = await runTransaction(db, async transaction => {
        assert();
        const owner = active((await transaction.get(account)).data());
        const raw = ref ? (await transaction.get(ref)).data() : owner.wbStudents?.rows[row.id];
        assert();
        const next = nextWbRow(kind, row, raw === undefined ? undefined : decode(kind, row.id, raw), action);
        if (!next) return null;
        // Keep within Firestore document limits by replacing revision with the equal-length archived
        // field on withdrawal and storing flattened prior values in version-keyed history paths.
        const record = { [next.withdrawn ? "archived" : "revision"]: next.revision, value: next.value };
        if (ref) {
          transaction.set(ref, record);
          transaction.set(doc(ref, "history", String(next.revision)), {
            ...raw?.value, ...(raw?.archived && { archived: true }), at: serverTimestamp(),
          });
        } else {
          const rows = { ...owner.wbStudents?.rows };
          if (next.withdrawn) delete rows[row.id];
          else rows[row.id] = record;
          transaction.update(account, {
            wbStudents: Object.keys(rows).length ? { changedId: row.id, rows } : deleteField(),
          });
        }
        return next;
      }).catch(async (error: unknown) => {
        // Rules may reject a competing write before the SDK retries. Confirm the newer revision on the server.
        if ((error as { code?: string })?.code !== "permission-denied") throw error;
        const owner = await readOwner();
        const snapshot = ref && await getDocFromServer(ref);
        if (snapshot) confirmed(snapshot.metadata);
        const raw = snapshot ? snapshot.data() : owner.wbStudents?.rows[row.id];
        if ((raw ? decode(kind, row.id, raw).revision : 0) !== row.revision) return null;
        throw error;
      });
      assert();
      return result;
    },
  };
}
