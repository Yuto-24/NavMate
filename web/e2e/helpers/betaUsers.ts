import { expect } from "@playwright/test";
import { deleteApp, initializeApp } from "firebase/app";
import { collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer,
  getFirestore, setDoc, terminate, updateDoc } from "firebase/firestore";

export async function setBetaUser(email: string, enabled: boolean | string | null, port = 8088) {
  const project = port === 8088 ? "demo-autonavlog-sync" : "navmate-6b281";
  const url = `http://127.0.0.1:${port}/v1/projects/${project}/databases/(default)/documents/betaUsers/${encodeURIComponent(email)}`;
  const response = await fetch(url, {
    method: enabled === null ? "DELETE" : "PATCH",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: enabled === null ? undefined : JSON.stringify({ fields: {
      enabled: typeof enabled === "string" ? { stringValue: enabled } : { booleanValue: enabled },
    } }),
  });
  expect(response.ok).toBe(true);
}

export async function checkBetaRules(port: 8088 | 8089) {
  const email = `Beta-${crypto.randomUUID()}@example.test`;
  const id = email.toLowerCase();
  const denied = { code: "permission-denied" };
  for (const provider of ["google.com", "unverified", "password", "anonymous", null]) {
    const app = initializeApp({ projectId: port === 8088 ? "demo-autonavlog-sync" : "navmate-6b281" }, crypto.randomUUID());
    const db = getFirestore(app);
    connectFirestoreEmulator(db, "127.0.0.1", port, provider ? { mockUserToken: {
      sub: crypto.randomUUID(), email, email_verified: provider !== "unverified",
      firebase: { sign_in_provider: provider === "unverified" ? "google.com" : provider,
        identities: { "google.com": ["synthetic"] } },
    } } : undefined);
    try {
      const users = collection(db, "betaUsers");
      const ref = doc(users, id);
      if (provider !== "google.com") {
        await expect(getDocFromServer(ref)).rejects.toMatchObject(denied);
        continue;
      }
      expect((await getDocFromServer(ref)).exists()).toBe(false);
      await expect(setDoc(ref, { enabled: true })).rejects.toMatchObject(denied);
      await setBetaUser(id, true, port);
      expect((await getDocFromServer(ref)).data()).toEqual({ enabled: true });
      await expect(getDocFromServer(doc(users, email))).rejects.toMatchObject(denied);
      await expect(getDocFromServer(doc(users, "other@example.test"))).rejects.toMatchObject(denied);
      await expect(getDocsFromServer(users)).rejects.toMatchObject(denied);
      await expect(updateDoc(ref, { enabled: false })).rejects.toMatchObject(denied);
      await expect(deleteDoc(ref)).rejects.toMatchObject(denied);
    } finally { await terminate(db); await deleteApp(app); }
  }
}
