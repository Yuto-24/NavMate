const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { test } = require("node:test");

const demo = "demo-navmate-share-guard";
const root = `projects/${demo}/databases/(default)/documents`;
const subject = randomUUID();
const account = "account_v2_" + randomUUID();
const project = randomUUID();
const profile = "googleAccounts/" + subject;
const original = `${profile}/generations/${account}/projects/${project}`;

function syntheticToken(who) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return encode({ alg: "none" }) + "." + encode({
    sub: who, user_id: who, aud: demo, iss: "https://securetoken.google.com/" + demo,
    iat: now, exp: now + 3600, auth_time: now,
    firebase: { identities: { "google.com": [who] }, sign_in_provider: "google.com" },
  }) + ".";
}

async function request(path, method = "GET", who, data) {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:17832");
  const headers = { "Content-Type": "application/json" };
  if (who) headers.Authorization = "Bearer " + syntheticToken(who);
  const response = await fetch("http://127.0.0.1:17832/v1/" + root + path, {
    redirect: "error", method, headers, body: JSON.stringify(data),
  });
  const text = await response.text();
  return { status: response.status, bytes: Buffer.byteLength(text), result: JSON.parse(text) };
}

function put(path, data, who = subject) {
  const fields = {};
  for (const [key, value] of Object.entries(data)) {
    const type = value === null ? "null" : typeof value === "number" ? "integer" : typeof value;
    fields[key] = { [type + "Value"]: value };
  }
  return request("/" + path, "PATCH", who, { fields });
}

const guard = id => "shareGuards/" + id;
const probe = (id, mode = "live") => request(":batchGet", "POST", null, {
  documents: [root + "/" + guard(id) + "/checks/" + mode],
});

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const { createStore, d1Batch, idle, runtime, snapshot } = require("./cloudflare.test.cjs");

const secret = () => randomBytes(32).toString("hex");
const source = { owner: subject, account, project };
const binding = (linked = true) => ({ subject, account, project, linked });
const setAccount = (state, accountId = account) => put(profile, { schema: 1, accountId, state });
const setProject = (revision, deletion, undoUntil = null, bytes = 32) => put(original, {
  schema: 1, id: project, revision, version: "v" + revision, latestDeviceId: null,
  baseVersion: revision === 1 ? null : "v" + (revision - 1),
  deletion, undoUntil, payload: "x".repeat(bytes),
});

function permitted(response, id, mode) {
  const rows = response.result;
  return response.status === 200 && Array.isArray(rows) && rows.length === 1 &&
    rows[0]?.missing === root + "/" + guard(id) + "/checks/" + mode &&
    Number.isFinite(Date.parse(rows[0].readTime)) && Object.keys(rows[0]).length === 2;
}

test("shareGuards + D1", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions(runtime));
  t.after(() => mf.dispose());
  const { issue, run, end, totals, sweep, measure, measurements } =
    await createStore(d1Batch(await mf.getD1Database("DB")), source);
  const bytes = {};
  const ok = async response => {
    const r = await response;
    assert.equal(r.status, 200);
    return r.bytes;
  };
  const denied = async response => assert.equal((await response).status, 403);
  const publish = async (linked = true, fixed = null, size = 42065) => {
    const id = secret();
    bytes.create = await ok(put(guard(id), binding(linked)));
    const key = await issue(0, Number(linked), fixed, snapshot(size), id);
    return { id, key };
  };
  async function access(key, { now = 1, check = false, lookup = probe, finish = now } = {}) {
    const [link] = await run(["SELECT guard FROM links WHERE id=? AND due>?", key, now]);
    if (!link) return 404;
    const [row] = check ? [] : await run(["SELECT body FROM bodies WHERE id=?", key]);
    const id = link.guard;
    let result;
    try {
      const response = await lookup(id, "live");
      if (permitted(response, id, "live")) {
        result = "live";
      } else if (response.status === 403 && permitted(await lookup(id, "ended"), id, "ended")) {
        result = "ended";
      } else return 503;
    } catch {
      return 503;
    }
    if (result === "ended") {
      await run(["DELETE FROM links WHERE id=? AND guard=?", key, id]);
      return 404;
    }
    if (check) {
      const [found] = await run(["SELECT id FROM links WHERE id=? AND guard=? AND due>?", key, id, finish]);
      return found ? 204 : 404;
    }
    if (!row) return 503;
    const [updated] = await run([
      `UPDATE links SET viewed=max(coalesce(viewed,?),?), due=max(due,min(coalesce(fixed,?),?))
       WHERE id=? AND guard=? AND due>? RETURNING id`,
      finish, finish, finish + idle, finish + idle, key, id, finish,
    ]);
    return updated ? row.body : 404;
  }

  await ok(setAccount("ACTIVE"));
  await ok(setProject(1, "ACTIVE", null, 1000000));
  bytes.largeSource = await ok(request("/" + original, "GET", subject));
  bytes.account = await ok(request("/" + profile, "GET", subject));
  const other = randomUUID();
  for (const who of [undefined, other]) {
    await denied(request("/" + profile, "GET", who));
    await denied(request("/" + original, "GET", who));
    await denied(put(guard(secret()), binding(), who ?? null));
  }
  await denied(put(guard(secret()), { ...binding(false), project: randomUUID() }));
  await denied(put(guard(secret()), { ...binding(), account: randomUUID() }));
  const orphan = secret();
  bytes.create = await ok(put(guard(orphan), binding()));
  await denied(put(guard(orphan), binding()));
  await assert.rejects(issue(0, 1, null, null, orphan));
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });
  assert.ok(permitted(await probe(orphan), orphan, "live"));

  const first = await measure("issue", () => publish());
  const { id, key } = first;
  for (const who of [undefined, other, subject]) {
    await denied(request("/" + guard(id), "GET", who));
    await denied(request("/shareGuards", "GET", who));
    await denied(request("/" + guard(id), "DELETE", who));
    await denied(put(guard(id), binding(false), who ?? null));
    await denied(put(guard(id) + "/checks/live", {}, who ?? null));
  }
  const live = await probe(id);
  assert.ok(permitted(live, id, "live"));
  bytes.live = live.bytes;
  await denied(probe(id, "ended"));
  await denied(probe(secret()));
  await denied(probe(id, "other"));
  await denied(probe(key));
  await denied(request("/" + guard(id) + "/checks"));
  for (const value of [subject, account, project, key, "payload", "linked"]) {
    assert.ok(!JSON.stringify(live.result).includes(value));
  }
  assert.equal(await access(id), 404);
  const expected = snapshot(42065);
  await measure("views420", async () => {
    for (let i = 1; i <= 420; i++) assert.equal(await access(key, { now: i }), expected);
  });
  assert.equal(await measure("check", () => access(key, { check: true, now: idle })), 204);
  assert.equal(await access(key, { now: idle + 420 }), 404);
  await sweep(idle + 420);
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });
  assert.ok(permitted(await probe(id), id, "live"));

  const retained = await publish();
  const never = await publish();
  for (let month = 1; month <= 24; month++) {
    const now = month * idle / 2;
    assert.equal(await access(retained.key, { now }), expected);
    await sweep(now);
  }
  assert.equal(await access(never.key, { now: idle * 12 }), 404);
  assert.deepEqual(await totals(), { links: 1, bodies: 1 });
  assert.equal(await access(retained.key, { now: idle * 13 }), 404);
  await sweep(idle * 13);

  const fixed = await publish(true, 10);
  assert.equal(await access(fixed.key, { now: 9, finish: 10 }), 404);
  assert.equal(await access(fixed.key, { now: 10, check: true }), 404);
  await sweep(10);
  const manual = await publish();
  assert.notEqual(manual.key, key);
  await end(manual.key, { ...source, owner: other });
  for (const lookup of [
    async () => { throw Error(); }, async () => ({ status: 429 }), async () => ({ status: 503 }),
    async () => ({ status: 403 }), async () => ({ status: 200, result: [] }), async () => live,
  ]) {
    for (const check of [false, true]) assert.equal(await access(manual.key, { lookup, check }), 503);
  }
  assert.deepEqual(await run(["SELECT viewed FROM links"]), [{ viewed: null }]);
  assert.equal(await access(manual.key), snapshot(42065));
  assert.equal(await access(manual.key, { lookup: async (...args) => {
    const response = await probe(...args);
    await end(manual.key, source);
    return response;
  } }), 404);
  await end(manual.key, source);
  const linked = await publish();
  const detached = await publish(false, null, 1000000);
  assert.notEqual(linked.key, manual.key);
  assert.notEqual(linked.id, manual.id);
  assert.equal(await access(manual.key), 404);
  await ok(setProject(2, "PENDING_DELETE", Date.now() + 9000));
  assert.equal(await access(linked.key), snapshot(42065));
  await denied(put(guard(secret()), binding()));
  await ok(setProject(3, "ACTIVE"));
  assert.equal(await access(linked.key, { check: true }), 204);
  const pending = await publish();
  const unused = await publish();
  const missed = await publish(false);
  const until = Date.now() + 2500;
  await ok(setProject(4, "PENDING_DELETE", until));
  // Negative control: the probe gives no deadline the D1 write can compare.
  const duringUndo = await access(pending.key, { now: 2, finish: 3000, lookup: async (...args) => {
    const response = await probe(...args);
    assert.ok(Date.now() < until);
    await new Promise(resolve => setTimeout(resolve, until - Date.now() + 30));
    return response;
  } });
  assert.equal(duringUndo, expected);
  assert.deepEqual(await run(["SELECT due FROM links WHERE id=?", pending.key]), [{ due: idle + 3000 }]);
  const deniedResponse = await probe(linked.id);
  assert.equal(deniedResponse.status, 403);
  bytes.denied = deniedResponse.bytes;
  bytes.ended = await ok(probe(linked.id, "ended"));
  assert.equal(await access(pending.key, { lookup: async (token, mode) =>
    mode === "ended" ? { status: 503 } : probe(token, mode) }), 503);
  assert.equal(await access(pending.key, { check: true }), 404);
  await ok(setProject(5, "DELETED"));
  assert.equal(await access(linked.key), 404);
  assert.equal(await access(detached.key), snapshot(1000000));
  assert.deepEqual(await totals(), { links: 3, bodies: 3 });
  await sweep(1000);
  assert.deepEqual(await totals(), { links: 3, bodies: 3 });
  assert.equal(await access(unused.key, { check: true }), 404);
  assert.deepEqual(await totals(), { links: 2, bodies: 2 });

  const newGeneration = "account_v2_" + randomUUID();
  // Commit after the last strong read, before D1 commits the view.
  const crossing = await access(detached.key, { now: 5, lookup: async (...args) => {
    const response = await probe(...args);
    await ok(setAccount("DELETING"));
    return response;
  } });
  assert.equal(crossing, snapshot(1000000));
  assert.deepEqual(await run(["SELECT due FROM links WHERE id=?", detached.key]), [{ due: idle + 5 }]);
  assert.equal(await access(detached.key, { check: true }), 404);
  await ok(setAccount("DELETED"));
  await ok(setAccount("ACTIVE", newGeneration));
  await denied(probe(detached.id));
  assert.equal(await access(detached.key), 404);
  assert.deepEqual(await totals(), { links: 1, bodies: 1 });
  // Negative control: the existing rules only compare a new generation to its predecessor.
  await ok(setAccount("DELETING", newGeneration));
  await ok(setAccount("DELETED", newGeneration));
  await ok(setAccount("ACTIVE"));
  assert.ok(permitted(await probe(detached.id), detached.id, "live"));
  assert.equal(await access(detached.key), 404);
  assert.equal(await access(missed.key), expected);
  await end(missed.key, source);
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });
  const legacy = "account_v1_" + secret();
  await ok(setAccount("DELETING"));
  await ok(setAccount("DELETED"));
  await ok(setAccount("ACTIVE", legacy));
  const legacyDoc = { schema: 1, id: project, revision: 1, version: "v1", latestDeviceId: null,
    baseVersion: null, deletion: "ACTIVE", undoUntil: null, payload: "synthetic" };
  await ok(put(profile + "/projects/" + project, legacyDoc));
  const token = secret();
  await ok(put(guard(token), { ...binding(), account: legacy }));
  assert.ok(permitted(await probe(token), token, "live"));
  await ok(put(profile + "/projects/" + project, {
    ...legacyDoc, deletion: "DELETED", version: "v2", baseVersion: "v1", revision: 2,
  }));
  await denied(probe(token));
  assert.ok(permitted(await probe(token, "ended"), token, "ended"));
  console.log(JSON.stringify({ bytes, measurements }));
});
