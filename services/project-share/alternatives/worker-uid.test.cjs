const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const project = "demo-share-uid";
const auth = "http://127.0.0.1:19099";
const store = "http://127.0.0.1:17832";
const root = `projects/${project}/databases/(default)/documents`;

async function send(url, method, body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(url, {
    method, body: JSON.stringify(body), headers, redirect: "error",
  });
  const text = await response.text();
  return { status: response.status, bytes: Buffer.byteLength(text), data: text && JSON.parse(text) };
}
const direct = (path, token, body) =>
  send(store + "/v1/" + root + path, body ? "POST" : "GET", body, token);

async function ok(promise) {
  const r = await promise;
  assert.equal(r.status, 200);
  return r.data;
}

async function login() {
  const credentials = {
    email: randomUUID() + "@example.invalid", password: randomBytes(32).toString("hex"),
    returnSecureToken: true,
  };
  const sign = action => send(auth + "/identitytoolkit.googleapis.com/v1/accounts:" +
    action + "?key=demo", "POST", credentials);
  const created = await ok(sign("signUp"));
  const session = await ok(sign("signInWithPassword"));
  const refreshed = await ok(send(auth + "/securetoken.googleapis.com/v1/token?key=demo", "POST", {
    grant_type: "refresh_token", refresh_token: session.refreshToken,
  }));
  assert.equal(created.localId, session.localId);
  assert.equal(refreshed.user_id, created.localId);
  assert.ok(refreshed.id_token);
  return { uid: created.localId, token: refreshed.id_token };
}

test("Firebase Auth UID + Firestore Rules", async t => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:17832");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:19099");
  const { uid, token } = await login();
  assert.match(uid, /^[A-Za-z0-9_-]+$/);
  const rules = readFileSync("firebase/firestore.rules", "utf8");
  const pattern = "match /databases/{database}/documents {";
  const extra = readFileSync(__dirname + "/worker-uid.rules.inc", "utf8").replace("__DEMO_UID__", uid);
  const content = rules.replace(pattern, pattern + "\n" + extra);
  await ok(send(store + "/emulator/v1/projects/" + project + ":securityRules", "PUT",
    { rules: { files: [{ name: "demo.rules", content }] } }));
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, compatibilityDate: "2026-09-16", modules: true,
    bindings: {
      ID_TOKEN: token, ROOT: store + "/v1/" + root,
      SHARE_BUDGET: { reads: 4000, writes: 2500, deletes: 500, issuedBytes: 10000000, maxReservedBytes: 100000000 },
    },
    durableObjects: { QUOTA: { className: "ShareQuota", useSQLite: true } },
    serviceBindings: { FIRESTORE: { external: { address: "127.0.0.1:17832", http: {} } } },
    script: `
      ${readFileSync(__dirname + "/../quota.mjs", "utf8")}
      import { WorkerEntrypoint } from "cloudflare:workers";
      export default class extends WorkerEntrypoint {
        fetch() { return new Response(null, {status: 404}); }
        async firestore(path, body) {
          const response = await this.env.FIRESTORE.fetch(this.env.ROOT + path, {
            method: body ? "POST" : "GET", body, redirect: "manual",
            headers: { "Authorization": "Bearer " + this.env.ID_TOKEN, "Content-Type": "application/json" }
          });
          return JSON.stringify([response.status, await response.text()]);
        }
      }
    `,
  }));
  t.after(() => mf.dispose());
  const worker = await mf.getWorker();
  const quota = await mf.getDurableObjectNamespace("QUOTA");
  const budget = quota.get(quota.idFromName("synthetic"));
  assert.equal(await budget.reserve(1440, 0, 0, 0), true);
  assert.equal(await budget.reserve(7 * 365, 365, 0, 0), true);
  assert.equal(await budget.reserve(7, 1, 0, 0), false);
  assert.equal(await budget.reserve(2, 0, 2, 0), true);
  async function db(path, actor, body) {
    if (actor !== token) return direct(path, actor, body);
    const [status, text] = JSON.parse(await worker.firestore(path, JSON.stringify(body)));
    return { status, bytes: Buffer.byteLength(text), data: text && JSON.parse(text) };
  }
  const stranger = (await login()).token;
  const subject = randomUUID();
  const user = await ok(send(auth + "/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo",
    "POST", { postBody: new URLSearchParams({ providerId: "google.com",
      id_token: JSON.stringify({ sub: subject, email: subject + "@example.invalid", email_verified: true }),
    }).toString(), requestUri: "http://localhost", returnSecureToken: true }));
  const owner = user.idToken;
  const profile = "googleAccounts/" + subject;
  const account = "account_v2_" + randomUUID();
  const id = randomUUID();
  const projects = profile + "/generations/" + account + "/projects/";
  const source = projects + id;
  const commit = (actor, writes, transaction) => db(":commit", actor, { writes, transaction });
  const put = (path, data) => {
    const fields = {};
    for (const [key, value] of Object.entries(data)) {
      const type = value === null ? "null" : typeof value === "number" ? "integer" : typeof value;
      fields[key] = { [type + "Value"]: value };
    }
    return { update: { name: root + "/" + path, fields } };
  };
  const change = (path, data) => ({ ...put(path, data), updateMask: { fieldPaths: Object.keys(data) } });
  const remove = path => ({ delete: root + "/" + path });
  const accountState = state => put(profile, { schema: 1, accountId: account, state });
  const original = (revision, deletion = "ACTIVE", undoUntil = null, projectId = id) => put(projects + projectId, {
    schema: 1, id: projectId, revision, version: "v" + revision, latestDeviceId: null,
    baseVersion: revision === 1 ? null : "v" + (revision - 1),
    deletion, undoUntil, payload: "PRIVATE",
  });
  await ok(commit(owner, [accountState("ACTIVE")]));
  await ok(commit(owner, [original(1)]));
  assert.equal(await budget.reserve(7, 1, 0, 0), false);
  const denied = async promise => assert.equal((await promise).status, 403);
  const get = (path, actor = token) => db("/" + path, actor);
  await ok(get(source, owner));
  for (const actor of [null, stranger, token]) {
    await denied(get(profile, actor));
    await denied(get(source, actor));
    await denied(commit(actor, [original(2)]));
    await denied(commit(actor, [accountState("DELETING")]));
  }
  const meta = key => "projectShares/" + key;
  const body = key => "projectSharePayloads/" + key;
  const idle = 60 * 86400 * 1000;
  const fresh = () => randomBytes(32).toString("base64url");
  const pair = (key, { linked = 1, start = Date.now() - 100, last = null, expires = null,
    version = "v1", size = 42065, projectId = id } = {}) => [
    put(meta(key), {
      owner: subject, account, project: projectId, sourceVersion: version, deleteWithProject: linked,
      issuedAt: start, lastViewed: last, expires, nextCheck: Math.min((last ?? start) + idle, expires ?? Infinity),
      listOrder: account + ":" + key,
    }),
    put(body(key), { payload: JSON.stringify({ data: "x".repeat(size - 11) }) }),
  ];
  const purge = key => [remove(body(key)), remove(meta(key))];
  const patch = (key, now, expires = Infinity) =>
    change(meta(key), { lastViewed: now, nextCheck: Math.min(now + idle, expires) });
  const query = (limit, cursor, actor = token) => db(":runQuery", actor, { structuredQuery: {
    from: [{ collectionId: "projectShares" }], limit,
    orderBy: [{ field: { fieldPath: "listOrder" }, direction: "DESCENDING" }],
    startAt: { values: [{ stringValue: account + ":" + (cursor ?? "~") }], before: false },
    endAt: { values: [{ stringValue: account + ":" }], before: false },
  } });
  const key = fresh();
  const metrics = {};
  const create = await commit(token, pair(key));
  assert.equal(create.status, 200);
  metrics.create = create.bytes;
  await denied(commit(token, [remove(body(key))]));
  await denied(commit(token, [remove(meta(key))]));
  await denied(commit(token, [pair(fresh())[0]]));
  await denied(commit(token, [change(body(key), { payload: "{}" })]));
  await denied(commit(token, [change(meta(key), { owner: randomUUID() })]));
  await denied(commit(token, [patch(key, Date.now() + idle)]));
  await denied(commit(token, pair(fresh(), { version: "wrong" })));
  await denied(db(":batchGet", token, { documents: [root + "/" + source],
    mask: { fieldPaths: ["id", "schema", "deletion", "undoUntil"] } }));
  await denied(query(18));
  const unfiltered = await ok(db(":runQuery", token, { structuredQuery: {
    from: [{ collectionId: "projectShares" }], limit: 1,
  } }));
  assert.equal(unfiltered[0].document.fields.owner.stringValue, subject);
  await denied(db("/googleAccounts?pageSize=1", token));
  await denied(db("/" + projects.slice(0, -1) + "?pageSize=1", token));
  await denied(db("/projectSharePayloads?pageSize=1", token));
  for (const actor of [null, stranger, owner]) {
    await denied(get(meta(key), actor));
    await denied(get(body(key), actor));
    await denied(query(1, null, actor));
    await denied(commit(actor, pair(fresh())));
    await denied(commit(actor, [patch(key, Date.now())]));
    await denied(commit(actor, purge(key)));
  }

  async function read(k, size, beforeCommit) {
    const begin = await db(":beginTransaction", token, { options: { readWrite: {} } });
    assert.equal(begin.status, 200);
    const { transaction } = begin.data;
    const result = await db(":batchGet", token, {
      transaction, documents: [meta(k), body(k)].map(p => root + "/" + p),
    });
    assert.equal(result.status, 200);
    const doc = result.data.find(row => row.found?.name === root + "/" + body(k));
    const now = Date.now();
    if (beforeCommit) await beforeCommit();
    const row = result.data.find(r => r.found?.name === root + "/" + meta(k));
    const expires = row.found.fields.expires.integerValue;
    const saved = await commit(token, [patch(k, now, expires)], transaction);
    if (saved.status !== 200) return { status: saved.status };
    const payload = doc.found.fields.payload.stringValue;
    assert.equal(Buffer.byteLength(payload), size);
    return { status: 200, bytes: begin.bytes + result.bytes + saved.bytes, value: JSON.parse(payload) };
  }

  const view = await read(key, 42065);
  assert.equal(view.status, 200);
  assert.deepEqual(Object.keys(view.value), ["data"]);
  metrics.view = view.bytes;
  const checkBody = k => db(":batchGet", token, {
    documents: [root + "/" + body(k)], mask: { fieldPaths: ["probe"] },
  });
  const check = await checkBody(key);
  assert.equal(check.status, 200);
  assert.ok(check.data[0].found && !check.data[0].found.fields?.payload);
  metrics.check = check.bytes;
  await ok(commit(token, purge(key)));
  await denied(get(body(key)));
  await denied(checkBody(key));
  async function crossDeadline(k, until) {
    const outcome = await read(k, 42065, async () => {
      assert.ok(Date.now() < until);
      await new Promise(resolve => setTimeout(resolve, until - Date.now() + 50));
    });
    assert.equal(outcome.status, 403);
    await denied(checkBody(k));
    return outcome.status;
  }
  const fixed = fresh();
  const deadline = Date.now() + 2500;
  await ok(commit(token, pair(fixed, { expires: deadline })));
  assert.equal((await read(fixed, 42065)).status, 200);
  const before = (await ok(get(meta(fixed)))).fields;
  assert.equal(Number(before.nextCheck.integerValue), deadline);
  metrics.fixed = await crossDeadline(fixed, deadline);
  assert.deepEqual((await ok(get(meta(fixed)))).fields.lastViewed, before.lastViewed);
  await ok(commit(token, purge(fixed)));
  const large = fresh();
  assert.notEqual(large, key);
  await ok(commit(token, pair(large, { size: 1000000 })));
  const big = await read(large, 1000000);
  assert.equal(big.status, 200);
  metrics.large = big.bytes;
  await ok(commit(token, purge(large)));
  for (const spec of [
    { start: Date.now() - idle - 1000 },
    { expires: Date.now() - 1 },
  ]) {
    const expired = fresh();
    await ok(commit(token, pair(expired, spec)));
    await denied(get(body(expired)));
    await denied(commit(token, [patch(expired, Date.now())]));
    await ok(commit(token, purge(expired)));
  }
  await denied(commit(token, pair(fresh(), { last: Date.now() - 1 })));
  const keys = Array.from({ length: 1000 }, fresh);
  const originals = new Map(keys.map(k => [k, randomUUID()]));
  for (let i = 0; i < keys.length; i += 100) {
    await ok(commit(owner, keys.slice(i, i + 100).map(k => original(1, "ACTIVE", null, originals.get(k)))));
  }
  const slice = (i, f) => keys.slice(i, i + 5).flatMap(f);
  for (let i = 0; i < keys.length; i += 5) {
    await ok(commit(token, slice(i, k => pair(k, { size: 32, projectId: originals.get(k) }))));
  }
  const seen = [];
  let cursor;
  metrics.pageBytes = 0;
  metrics.pages = 0;
  metrics.listRows = 0;
  metrics.ownerBytes = 0;
  do {
    const profileRead = await get(profile, owner);
    assert.equal(profileRead.status, 200);
    const profileBytes = profileRead.bytes;
    const response = await query(17, cursor);
    assert.equal(response.status, 200);
    const rows = response.data.filter(r => r.document).map(r => r.document.name.split("/").at(-1));
    metrics.pageBytes += response.bytes;
    metrics.listRows += rows.length;
    const documents = rows.slice(0, 16).map(k => root + "/" + projects + originals.get(k));
    const states = await db(":batchGet", owner, {
      documents, mask: { fieldPaths: ["id", "schema", "deletion", "undoUntil"] },
    });
    assert.equal(states.status, 200);
    assert.equal(states.data.filter(r => r.found?.fields.deletion.stringValue === "ACTIVE").length, documents.length);
    metrics.ownerBytes += states.bytes + profileBytes;
    if (metrics.pages++ === 0) metrics.firstPage = response.bytes + states.bytes + profileBytes;
    seen.push(...rows.slice(0, 16));
    cursor = rows.length === 17 ? rows[15] : null;
    assert.ok(metrics.pages <= 63);
  } while (cursor);
  assert.deepEqual(seen, keys.slice().sort().reverse());
  assert.equal(metrics.pages, 63);
  assert.equal(metrics.listRows, 1062);
  for (let i = 0; i < keys.length; i += 5) {
    await ok(commit(token, slice(i, purge)));
  }
  assert.ok((await ok(query(17))).every(r => !r.document));

  const linked = fresh(), detached = fresh();
  await ok(commit(token, [...pair(linked), ...pair(detached, { linked: 0 })]));
  await ok(commit(owner, [original(2, "PENDING_DELETE", Date.now() + 8000)]));
  await ok(get(body(linked)));
  await ok(commit(owner, [original(3)]));
  await ok(get(body(linked)));
  const renewed = fresh();
  const until = Date.now() + 2500;
  await ok(commit(token, pair(renewed, { linked: 0, start: until - idle, version: "v3" })));
  assert.equal((await read(renewed, 42065)).status, 200);
  await ok(commit(owner, [original(4, "PENDING_DELETE", until)]));
  metrics.crossing = await crossDeadline(linked, until);
  assert.equal((await ok(get(meta(linked)))).fields.lastViewed.nullValue, null);
  await ok(get(body(renewed)));
  await ok(commit(token, purge(renewed)));
  await denied(get(body(linked)));
  await ok(commit(owner, [original(5, "DELETED")]));
  await denied(get(body(linked)));
  await ok(get(body(detached)));
  await denied(checkBody(linked));
  await ok(checkBody(detached));
  const deleting = () => commit(owner, [accountState("DELETING")]);
  const accountRace = await read(detached, 42065, async () => {
    metrics.deleting = (await deleting()).status;
    assert.ok([200, 409].includes(metrics.deleting));
  });
  metrics.accountRace = accountRace.status;
  if (metrics.deleting === 409) {
    assert.equal(accountRace.status, 200);
    await ok(deleting());
  } else assert.notEqual(accountRace.status, 200);
  await denied(get(body(detached)));
  await denied(checkBody(detached));
  await ok(commit(token, [...purge(linked), ...purge(detached)]));
  const empty = await db(":runQuery", token, { structuredQuery: {
    from: [{ collectionId: "projectShares" }], limit: 1, where: { fieldFilter: {
      field: { fieldPath: "nextCheck" }, op: "LESS_THAN_OR_EQUAL", value: { integerValue: Date.now() },
    } },
  } });
  assert.equal(empty.status, 200);
  assert.ok(empty.data.every(r => !r.document));
  metrics.sweep = empty.bytes;
  console.log(JSON.stringify(metrics));
});
