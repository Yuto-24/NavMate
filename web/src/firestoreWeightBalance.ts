import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction,
  type DocumentData, type SnapshotMetadata } from "firebase/firestore";
import { accountBoundaryClosed } from "./auth";
import type { firestoreAccount } from "./firestoreSyncRepository";
import { nextWbRow, validWbValue, type WbKind, type WbRepository, type WbRow } from "./weightBalance";

function decode<K extends WbKind>(kind: K, id: string, data: DocumentData): WbRow<K> {
  if (Object.keys(data).length !== 2 || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
      !validWbValue(kind, id, data.value)) throw new Error("WB_INVALID");
  return { id, revision: data.revision, value: data.value };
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
  return {
    async list<K extends WbKind>(kind: K) {
      assert();
      const owner = await getDocFromServer(account);
      confirmed(owner.metadata);
      const data = active(owner.data());
      if (kind === "profile") return data.wbProfile === undefined ? [] : [decode(kind, kind, data.wbProfile)];
      const snapshot = await getDocsFromServer(records(kind));
      confirmed(snapshot.metadata);
      return snapshot.docs.map(row => decode(kind, row.id, row.data()));
    },
    async save<K extends WbKind>(kind: K, row: WbRow<K>) {
      assert();
      if (!validWbValue(kind, row.id, row.value)) throw new Error("WB_INVALID");
      const result = await runTransaction(db, async transaction => {
        assert();
        const owner = active((await transaction.get(account)).data());
        const ref = kind === "profile" ? null : doc(records(kind), row.id);
        const raw = ref ? (await transaction.get(ref)).data() : owner.wbProfile;
        assert();
        const next = nextWbRow(kind, row, raw === undefined ? undefined : decode(kind, row.id, raw));
        if (!next) return null;
        const record = { revision: next.revision, value: next.value };
        if (ref) transaction.set(ref, record);
        else transaction.update(account, { wbProfile: record });
        return next;
      });
      assert();
      return result;
    },
  };
}
