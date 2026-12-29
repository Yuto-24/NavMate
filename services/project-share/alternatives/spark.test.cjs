const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const { send, ok, login } = require("./emulator.cjs");

const fragment = name => readFileSync(__dirname + "/" + name + ".rules.inc", "utf8");
const local = (name, port) => {
  const host = "127.0.0.1:" + port;
  assert.equal(process.env[name], host);
  return "http://" + host;
};

function database(host, name) {
  const project = "demo-share-" + name;
  const root = "projects/" + project + "/databases/(default)/documents";
  const base = host + "/v1/" + root;
  return {
    project, root, base,
    call: (path, token, data) => send(base + path, data ? "POST" : "GET", data, token),
    rules: content => ok(send(host + "/emulator/v1/projects/" + project + ":securityRules",
      "PUT", { rules: { files: [{ name: "demo.rules", content }] } })),
  };
}

const demoRules = extra => "rules_version = '2'; service cloud.firestore { " +
  "match /databases/{database}/documents {\n" + extra + "\n}}";

// The body credential alone must not reveal an uncollected snapshot or its URL.
const locator = k => createHash("sha256").update(k).digest("hex");

async function contentKey(k) {
  return crypto.subtle.importKey("raw", Buffer.from(k, "base64url"), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(k, payload) {
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await contentKey(k), Buffer.from(payload));
  return Buffer.concat([iv, Buffer.from(data)]).toString("base64");
}

async function open(k, encoded) {
  const packed = Buffer.from(encoded, "base64");
  const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: packed.subarray(0, 12) },
    await contentKey(k), packed.subarray(12));
  return JSON.parse(Buffer.from(raw).toString());
}

// Scenario inputs only. The deployment and trial bindings are unchanged.
const overhead = 16 * 1024;
const capacity = 256 * 1024 ** 2;

async function trial(t, split, ledger = false) {
  const auth = local("FIREBASE_AUTH_EMULATOR_HOST", 19099);
  const main = database(local("FIRESTORE_EMULATOR_HOST", 17832), "uid");
  const vault = split ? database(local("SHARE_STORE_EMULATOR_HOST", 17932), "vault") : main;
  const service = await login(auth);
  const storage = await login(split ? local("SHARE_AUTH_EMULATOR_HOST", 19199) : auth);
  assert.notEqual(service.uid, storage.uid);
  for (const uid of [service.uid, storage.uid]) assert.match(uid, /^[\w-]+$/);
  const payloadRules = fragment(ledger ? "spark-ledger" : "spark-body")
    .replace("__CAP__", capacity).replace("__OVERHEAD__", overhead)
    .replace("__BODY_UID__", storage.uid)
    .replace("__BODY_PROJECT__", vault.project);
  const common = fragment("share-state").replace("__DEMO_UID__", service.uid);
  const marker = "match /databases/{database}/documents {";
  const rules = readFileSync("firebase/firestore.rules", "utf8");
  const assembled = rules.replace(marker, marker + "\n" + common + fragment("spark-control")
    + (ledger ? "" : fragment("spark-pair")) + (split ? "" : payloadRules));
  await main.rules(assembled);
  if (split) await vault.rules(demoRules(payloadRules));

  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, compatibilityDate: "2026-09-16", modules: true,
    bindings: {
      MAIN: main.base, BODY: vault.base, MAIN_ID: service.token, BODY_ID: storage.token,
      SHARE_BUDGET: ledger ? { reads: 3600, writes: 2000, deletes: 0, issuedBytes: 10000000 }
        : { reads: 4000, writes: 2500, deletes: 500, issuedBytes: 10000000, maxReservedBytes: 100000000 },
    },
    durableObjects: {
      QUOTA: { className: ledger ? "TrialQuota" : "ShareQuota", useSQLite: true },
      RECOVERY: { className: "RecoveryPool", useSQLite: true },
    },
    serviceBindings: {
      CONTROL: { external: { address: "127.0.0.1:17832", http: {} } },
      SNAPSHOT: { external: { address: split ? "127.0.0.1:17932" : "127.0.0.1:17832", http: {} } },
    },
    script: `
      ${readFileSync(__dirname + "/../quota.mjs", "utf8")}
      export class RecoveryPool extends ShareQuota {
        constructor(ctx, env) {
          super(ctx, { ...env, SHARE_BUDGET: { reads: 400, writes: 500, deletes: 500, issuedBytes: 0 } });
        }
      }
      export class TrialQuota extends ShareQuota {
        bind(hash, subject) {
          const kv = this.ctx.storage.kv;
          if (!kv.get(hash)) kv.put(hash, { subject, stopped: false });
        }
        stop(hash, authenticated) {
          const kv = this.ctx.storage.kv;
          const entry = kv.get(hash);
          if (!entry || entry.subject !== authenticated) return false;
          kv.put(hash, { ...entry, stopped: true });
          return true;
        }
        clear(hash) {
          if (this.ctx.storage.kv.get(hash)?.stopped) this.ctx.storage.kv.delete(hash);
        }
        permits(hash) { return this.ctx.storage.kv.get(hash)?.stopped === false; }
      }
      import { WorkerEntrypoint } from "cloudflare:workers";
      export default class extends WorkerEntrypoint {
        fetch() { return new Response(null, { status: 404 }); }
        async call(snapshot, path, body) {
          const binding = snapshot ? this.env.SNAPSHOT : this.env.CONTROL;
          const url = (snapshot ? this.env.BODY : this.env.MAIN) + path;
          const token = snapshot ? this.env.BODY_ID : this.env.MAIN_ID;
          const response = await binding.fetch(url, {
            method: body ? "POST" : "GET", body, redirect: "manual",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          });
          return JSON.stringify([response.status, await response.text()]);
        }
      }
    `,
  }));
  t.after(() => mf.dispose());
  const worker = await mf.getWorker();
  const call = async (snapshot, path, data) => {
    const [status, text] = JSON.parse(await worker.call(snapshot, path, JSON.stringify(data)));
    return { status, bytes: Buffer.byteLength(text), data: JSON.parse(text) };
  };
  const subject = randomUUID();
  const google = async sub => (await ok(send(auth +
    "/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo", "POST", {
    postBody: new URLSearchParams({ providerId: "google.com",
      id_token: JSON.stringify({ sub, email: sub + "@example.invalid", email_verified: true }),
    }).toString(), requestUri: "http://localhost", returnSecureToken: true,
  }))).idToken;
  const owner = await google(subject);
  const secondDevice = await google(subject);
  const stranger = await google(randomUUID());
  const profile = "googleAccounts/" + subject;
  const account = "account_v2_" + randomUUID();
  const id = randomUUID();
  const source = profile + "/generations/" + account + "/projects/" + id;
  const put = (name, data) => {
    const fields = {};
    for (const [key, value] of Object.entries(data)) {
      const type = value === null ? "null" : typeof value === "number" ? "integer" : typeof value;
      fields[key] = { [type + "Value"]: value };
    }
    return { update: { name, fields } };
  };
  const client = (actor, ...writes) => main.call(":commit", actor, { writes });
  const state = state => put(main.root + "/" + profile, { schema: 1, accountId: account, state });
  const save = (revision, deletion = "ACTIVE", undoUntil = null) => put(main.root + "/" + source, {
    schema: 1, id, revision, deletion, undoUntil, latestDeviceId: null, payload: "PRIVATE",
    version: "v" + revision, baseVersion: revision === 1 ? null : "v" + (revision - 1),
  });
  await ok(client(owner, state("ACTIVE")));
  await ok(client(owner, save(1)));
  await ok(main.call("/" + source, owner));
  const getBody = k => call(true, "/projectSharePayloads/" + locator(k));
  const docId = k => ledger ? locator(k) : k;
  const check = k => call(false, "/projectShares/" + docId(k));
  const control = k => main.root + "/projectShares/" + docId(k);
  const snapshot = k => vault.root + "/projectSharePayloads/" + locator(k);
  const commit = (body, write) => call(body, ":commit", { writes: [write] });
  const idle = 60 * 86400 * 1000;
  const key = () => randomBytes(32).toString("base64url");
  const metrics = {};
  async function issue({ linked = 1, expires = null, start = Date.now() - 50,
    size = 42065, version = "v1", beforePublish } = {}) {
    const k = key();
    const payload = JSON.stringify({ data: "x".repeat(size - 11) });
    const copy = put(snapshot(k), { expires });
    copy.update.fields.payload = { bytesValue: await seal(k, payload) };
    copy.currentDocument = { exists: false };
    const body = await commit(true, copy);
    assert.equal(body.status, 200);
    if (beforePublish) await beforePublish();
    const guard = await commit(false, put(control(k), {
      owner: subject, account, project: id, deleteWithProject: linked, sourceVersion: version,
      issuedAt: start, lastViewed: null, nextCheck: Math.min(start + idle, expires ?? Infinity),
      listOrder: account + ":" + k, expires, ended: false,
    }));
    // Only a definitive refusal permits compensation. A timeout needs reconciliation.
    if (guard.status === 403) {
      await ok(commit(true, { delete: snapshot(k) }));
      assert.equal((await getBody(k)).status, 404);
      return null;
    }
    assert.equal(guard.status, 200);
    metrics.create = [guard.bytes, body.bytes];
    return k;
  }
  const patch = (k, data) => ({ ...put(control(k), data), currentDocument: { exists: true },
    updateMask: { fieldPaths: Object.keys(data) } });
  const retire = k => patch(k, { ended: true, nextCheck: 0 });
  const end = (k, actor = owner) => client(actor, retire(k));
  const denied = async response => assert.ok([401, 403].includes((await response).status));
  async function clean(k, interrupt = false) {
    await ok(commit(false, retire(k)));
    if (interrupt) return;
    const deleted = await commit(true, { delete: snapshot(k) });
    assert.equal(deleted.status, 200);
    const done = await commit(false, { delete: control(k) });
    assert.equal(done.status, 200);
    metrics.cleanup = [done.bytes, deleted.bytes];
  }
  async function read(k, hook, outage = 0) {
    const copy = await getBody(k);
    if (copy.status !== 200) return { status: copy.status };
    const { expires, payload } = copy.data.fields;
    const data = await open(k, payload.bytesValue);
    if (hook) await hook();
    const now = Date.now();
    const final = outage ? { status: outage } : await commit(false, patch(k, {
      lastViewed: now, nextCheck: Math.min(now + idle, expires.integerValue ?? Infinity),
    }));
    if (final.status !== 200) return { status: final.status };
    return { status: 200, value: data, bytes: [final.bytes, copy.bytes] };
  }
  const list = async (field, limit, prefix = account + ":") => call(false, ":runQuery", { structuredQuery: {
    from: [{ collectionId: "projectShares" }], limit,
    orderBy: [{ field: { fieldPath: field }, direction: "ASCENDING" }],
    ...(field === "listOrder" ? {
      startAt: { values: [{ stringValue: prefix }], before: true },
      endAt: { values: [{ stringValue: prefix + "~" }], before: false },
    } : { where: { fieldFilter: {
      field: { fieldPath: "nextCheck" }, op: "LESS_THAN_OR_EQUAL",
      value: { integerValue: Date.now() },
    } } }),
  } });
  const quotas = await mf.getDurableObjectNamespace("QUOTA");
  const handles = new Map();
  const budget = tag => {
    if (!handles.has(tag)) handles.set(tag, quotas.get(quotas.idFromName(tag)));
    return handles.get(tag);
  };
  if (ledger) {
    const pool = await mf.getDurableObjectNamespace("RECOVERY");
    const recoveryOps = pool.get(pool.idFromName("recovery"));
    return require("./spark-recovery.cjs")({
      recoveryOps, reopen: tag => quotas.get(quotas.idFromName(tag)),
      // Move only the expiry predicate in the isolated Rules fixture.
      at: instant => main.rules(instant === null ? assembled : assembled.replace(
        "let now = request.time.toMillis();", "let now = " + instant + ";")),
      capacity, overhead, budget, subject, account, id, owner, stranger, main, put, client, state, save,
      call, read, end, list, getBody, check, control, snapshot, key, locator, seal, idle, retire, denied,
    });
  }
  const writes = split ? 462 : 504;
  const peak = 420 * (split ? 2 : 3) + 42 * (5 + 35 + 3);
  assert.equal(await budget("minute").reserve(peak + 1440, writes, 0, 0), false);
  assert.equal(await budget("indexed").reserve(peak + 24, writes, 0, 0), true);
  assert.equal(await budget("indexed").reserve(4000 - peak - 24, 0, 0, 0, 2), false);
  assert.equal(await budget("indexed").reserve(2, 1, 2, 0), true);

  if (split) assert.equal(await budget("body").reserve(420, 42, 0, 0), true);
  // Exercise trial headroom independently from the unmetered synthetic fixtures.
  const limited = budget("limited");
  assert.equal(await limited.reserve(3998, 2498, 498, 0), true);
  assert.equal(await limited.reserve(3, 1, 0, 0), false);
  assert.equal(await limited.reserve(0, 0, 0, 42 * 1000028), false);

  const first = await issue();
  assert.ok(first);
  const detail = await ok(check(first));
  await denied(list("listOrder", 18));
  await denied(commit(false, patch(first, { owner: "changed" })));
  assert.ok((await ok(list("nextCheck", 1))).every(row => !row.document));
  assert.equal(detail.fields.owner.stringValue, subject);
  for (const actor of [null, stranger, owner, service.token]) {
    await denied(vault.call("/projectSharePayloads/" + locator(first), actor));
    await denied(vault.call(":commit", actor, { writes: [{ delete: snapshot(first) }] }));
  }
  for (const actor of [null, stranger, owner, storage.token]) {
    await denied(main.call("/projectShares/" + first, actor));
  }
  await denied(main.call("/" + source, service.token));
  await denied(vault.call("/projectSharePayloads?pageSize=1", storage.token));
  await denied(commit(true, put(snapshot(first), { payload: "replace" })));
  await denied(end(first, stranger));
  await denied(commit(false, retire(first)));
  await denied(commit(false, { delete: control(first) }));
  const view = await read(first);
  assert.equal(view.status, 200);
  assert.deepEqual(Object.keys(view.value), ["data"]);
  assert.equal(JSON.stringify(view.value).length, 42065);
  metrics.view = view.bytes;
  const verify = await check(first);
  metrics.check = verify.bytes;
  assert.equal(verify.status, 200);
  for (const status of [429, 503]) assert.deepEqual(await read(first, null, status), { status });
  assert.deepEqual((await ok(check(first))).fields.lastViewed, verify.data.fields.lastViewed);
  assert.equal(await limited.reserve(1, 1, 0, 0), true);
  const interrupted = await read(first, () => ok(end(first)));
  assert.equal(interrupted.status, 403);
  await denied(check(first));
  await clean(first, true);
  await denied(check(first));
  const encrypted = await ok(getBody(first));
  assert.ok(!JSON.stringify(encrypted).includes(first));
  await assert.rejects(open(key(), encrypted.fields.payload.bytesValue), { name: "OperationError" });
  const pending = await list("nextCheck", 1);
  assert.equal(pending.data[0].document.fields.ended.booleanValue, true);
  metrics.pending = pending.bytes;
  assert.equal(await limited.reserve(1, 1, 2, 0), true);
  await clean(first);
  assert.equal((await getBody(first)).status, 404);
  const reissued = await issue({ size: 1000000 });
  assert.notEqual(first, reissued);
  assert.equal((await read(first)).status, 404);
  const big = await read(reissued);
  assert.equal(big.status, 200);
  assert.equal(JSON.stringify(big.value).length, 1000000);
  metrics.large = big.bytes;
  await ok(end(reissued));
  await clean(reissued);

  const clock = Date.now();
  const expired = await issue({ start: clock - idle - 1 });
  assert.equal((await read(expired)).status, 403);
  await denied(check(expired));
  await clean(expired);
  const until = Date.now() + 2300;
  const fixed = await issue({ expires: until });
  const renewed = await issue({ start: until - idle });
  assert.equal((await read(renewed)).status, 200);
  const late = await read(fixed, async () => {
    assert.ok(Date.now() < until);
    await new Promise(resolve => setTimeout(resolve, until - Date.now() + 40));
  });
  assert.equal(late.status, 403);
  await ok(check(renewed));
  await clean(fixed);
  await ok(end(renewed));
  await clean(renewed);

  const batch = [];
  for (let i = 0; i < 18; i++) batch.push(await issue());
  const page = await list("listOrder", 17);
  assert.equal(page.status, 200);
  assert.equal(page.data.length, 17);
  assert.ok(page.data.every(row => !row.document.fields.payload));
  metrics.page = page.bytes;
  assert.ok(page.data.every(row => row.document.fields.owner.stringValue === subject));
  const [linked, unused, ...rest] = batch;
  const detached = await issue({ linked: 0 });
  await ok(client(secondDevice, save(2, "PENDING_DELETE", Date.now() + 8000)));
  assert.equal((await read(linked)).status, 200);
  await ok(client(owner, save(3)));
  await ok(check(linked));

  // The old client queues an offline delete and never calls the share API.
  const offline = save(4, "DELETED");
  assert.equal((await read(linked)).status, 200);
  const accepted = await issue({ version: "v3" });
  assert.ok(accepted);
  const raced = await read(linked, async () => {
    const publication = await issue({ version: "v3", beforePublish: () => ok(client(secondDevice, offline)) });
    assert.equal(publication, null);
  });
  assert.equal(raced.status, 403);
  await denied(check(linked));
  await denied(client(owner, save(5)));
  await denied(check(unused));
  assert.equal((await read(detached)).status, 200);
  assert.equal((await getBody(linked)).status, 200);
  await clean(linked);
  for (const k of [accepted, unused, ...rest]) await clean(k);

  const accountRace = await read(detached, () => ok(client(secondDevice, state("DELETING"))));
  assert.equal(accountRace.status, 403);
  await denied(check(detached));
  await ok(client(owner, state("DELETED")));
  await clean(detached);
  const empty = await list("nextCheck", 1);
  assert.equal(empty.status, 200);
  assert.ok(empty.data.every(row => !row.document));
  metrics.empty = empty.bytes;
  console.log(JSON.stringify({ split, ...metrics }));
}

test("split", async t => trial(t, true));
test("single", async t => trial(t, false));
test("single: atomic storage and recovery", async t => trial(t, false, true));
