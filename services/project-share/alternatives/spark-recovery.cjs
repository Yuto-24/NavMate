const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { ok } = require("./emulator.cjs");

module.exports = async function recover({
  recoveryOps, reopen, at, capacity, overhead, budget, subject, account, id, owner, stranger, main, put, client, state, save,
  call, read, end, list, getBody, check, control, snapshot, key, locator, seal, idle, retire, denied,
}) {
  const path = "/shareStorage/current";
  const commit = writes => call(false, ":commit", { writes });
  const current = () => ok(call(false, path));
  const used = row => Number(row.fields.used.integerValue);
  const change = (row, k, delta) => ({
    ...put(main.root + path, { used: used(row) + delta, key: locator(k) }),
    currentDocument: { updateTime: row.updateTime },
  });
  const guard = budget("stops");
  const principal = locator(subject + "/" + account);
  const newDoc = write => ({ ...write, currentDocument: { exists: false } });
  const size = n => n + 28 + overhead;
  const normal = 42065;
  const large = 1000000;
  const day = 86400000;
  // Measure the existing codec separately. Reuse the worst-case result for the load test.
  const { encodeSyncPayload, decodeSyncPayload } = await import("../../../web/src/syncPayload.ts");
  const rows = Array.from({ length: 10000 }, (_, i) => ({
    id: i, distance: i % 1000, course: i % 360, plannedAltitude: 500 + 100 * (i % 65), description: "synthetic",
  }));
  const unpadded = JSON.stringify({ rows, padding: "" });
  const structured = JSON.stringify({ rows, padding: "x".repeat(large - unpadded.length) });
  const opaque = JSON.stringify({ data: randomBytes(750000).toString("base64").slice(0, large - 11) });
  const packed = await encodeSyncPayload(structured);
  assert.equal(structured.length, large);
  assert.equal(await decodeSyncPayload(packed), structured);
  assert.equal(opaque.length, large);
  assert.equal(await encodeSyncPayload(opaque), opaque);
  assert.ok(size(packed.length) * 42 <= 10000000);
  assert.ok(size(packed.length) * 888 <= capacity);
  assert.ok(size(large) * 888 > capacity);
  assert.ok(size(normal) * 444 * 12 > capacity);
  async function prepare(n, age = 0, request = locator(key())) {
    const row = await current();
    if (used(row) + size(n) > capacity) return null;
    const k = key();
    const encrypted = await seal(k, n === large ? opaque : JSON.stringify({ data: "x".repeat(n - 11) }));
    const body = put(snapshot(k), { expires: null });
    body.update.fields.payload = { bytesValue: encrypted };
    const issuedAt = Date.now() - age - 100;
    const meta = put(control(k), {
      owner: subject, account, project: id, deleteWithProject: 1, sourceVersion: "v1",
      issuedAt, lastViewed: null, expires: null, nextCheck: issuedAt + idle, ended: false,
      listOrder: account + ":" + request + ":" + k, bytes: size(n),
    });
    return { k, request, writes: [newDoc(meta), newDoc(body), change(row, k, size(n))] };
  }
  async function publish(plan) {
    const result = await commit(plan.writes);
    assert.equal(result.status, 200);
    await guard.bind(locator(plan.k), principal);
    return result.bytes;
  }
  const batchDelete = async (k, bytes) => [
    { delete: snapshot(k), currentDocument: { exists: true } },
    { delete: control(k), currentDocument: { exists: true } },
    change(await current(), k, -bytes),
  ];
  const due = async () => (await ok(list("nextCheck", 1)))[0].document;
  const rejected = async writes => assert.ok([400, 403, 409, 412].includes((await commit(writes)).status));
  await ok(commit([newDoc(put(main.root + path, { used: 0 }))]));
  await denied(main.call(path, owner));
  await denied(main.call(path, stranger));

  // Two requests with the same observed balance. One loses its response.
  const lost = await prepare(normal);
  const late = await prepare(large);
  await rejected([lost.writes[1]]);
  await rejected(lost.writes.slice(0, 2));
  const receipt = await commit(lost.writes);
  assert.equal(receipt.status, 200);
  await rejected(late.writes);
  await rejected(lost.writes);
  assert.equal((await getBody(late.k)).status, 404);
  assert.equal(used(await current()), size(normal));
  // No client receipt. Recover from the owner's listing without creating another URL.
  async function recoverRequest(request) {
    const prefix = account + ":" + request + ":";
    const matches = (await ok(list("listOrder", 2, prefix))).filter(r =>
      r.document?.fields.owner.stringValue === subject && r.document.fields.account.stringValue === account);
    if (matches.length !== 1) return null;
    const k = matches[0].document.fields.listOrder.stringValue.slice(prefix.length);
    await ok(check(k));
    await guard.bind(locator(k), principal);
    return k;
  }
  assert.equal(await guard.stop(locator(lost.k), principal), false);
  assert.equal(await guard.permits(locator(lost.k)), false);
  assert.equal(await recoverRequest(late.request), null);
  const recovered = await recoverRequest(lost.request);
  assert.equal(recovered, lost.k);
  await ok(check(recovered));
  await denied(call(false, "/projectSharePayloads/" + locator(recovered)));
  await denied(call(true, "/projectShares/" + locator(recovered)));
  await denied(end(recovered, stranger));
  await rejected(await batchDelete(recovered, size(normal)));
  await ok(end(recovered));
  const cleanup = await batchDelete(recovered, size(normal));
  await rejected(cleanup.slice(0, 2));
  await ok(commit(cleanup));
  await rejected(cleanup);
  await rejected(lost.writes);
  assert.equal(used(await current()), 0);
  assert.equal((await getBody(recovered)).status, 404);

  // Neither the caller nor a subsequent viewer discovers this committed issuance.
  const unseen = await prepare(large, idle + 1);
  await ok(commit(unseen.writes));
  await denied(check(unseen.k));
  const orphan = await due();
  assert.equal(orphan.name, control(unseen.k));
  await ok(commit([retire(unseen.k)]));
  await ok(commit(await batchDelete(unseen.k, Number(orphan.fields.bytes.integerValue))));
  assert.equal(used(await current()), 0);

  const active = await prepare(large, 59 * day);
  await publish(active);
  assert.equal((await read(active.k)).status, 200);
  const renewed = (await ok(check(active.k))).fields;
  assert.equal(+renewed.nextCheck.integerValue, +renewed.lastViewed.integerValue + idle);
  assert.ok(+renewed.nextCheck.integerValue > +renewed.issuedAt.integerValue + 118 * day);
  assert.equal(await due(), undefined);
  const expires = +renewed.nextCheck.integerValue;
  await at(expires - 1);
  await ok(check(active.k));
  await at(expires);
  await denied(check(active.k));
  assert.equal((await read(active.k)).status, 403);
  await at(null);
  assert.equal((await ok(check(active.k))).fields.lastViewed.integerValue, renewed.lastViewed.integerValue);

  // Keep stop and reclamation reservations separate from normal operations.
  const normalOps = budget("normal");
  assert.equal(await normalOps.reserve(3342, 546, 0, 42 * size(normal)), true);
  assert.equal(await normalOps.reserve(258, 1454, 0, 10000000 - 42 * size(normal)), true);
  assert.equal(await normalOps.reserve(1, 0, 0, 0), false);
  assert.equal(await normalOps.reserve(0, 0, 0, 1), false);
  assert.equal(await recoveryOps.reserve(42 * 8, 42 * 2, 42 * 2, 0), true);
  assert.equal(await recoveryOps.reserve(65, 0, 0, 0), false);
  assert.equal(await recoveryOps.reserve(8, 2, 2, 0), true);

  // Simulate a Firestore outage after the owner has authenticated. The local
  // decision survives a second handle. No deletion or release is acknowledged yet.
  const hash = locator(active.k);
  assert.equal(await guard.stop(hash, locator("other")), false);
  assert.equal(await guard.permits(hash), true);
  const reconnected = reopen("stops");
  const gate = async (k, operation, store = reconnected) => {
    if (!store || !await store.permits(locator(k))) return { status: 503 };
    const result = await operation(k);
    return await store.permits(locator(k)) ? result : { status: 503 };
  };
  const stop = async (persist, store = guard) => {
    if (!store || !await store.stop(hash, principal)) return "failed";
    return (await persist()).status === 200 ? "ended" : "pending";
  };
  assert.equal(await stop(() => end(active.k), null), "failed");
  assert.deepEqual(await gate(active.k, async k => {
    const pending = await check(k);
    assert.equal(await stop(async () => ({ status: 429 })), "pending");
    return pending;
  }), { status: 503 });
  assert.deepEqual(await gate(active.k, read), { status: 503 });
  assert.deepEqual(await gate(active.k, check), { status: 503 });
  assert.deepEqual(await gate(active.k, read, null), { status: 503 });
  assert.equal(used(await current()), size(large));
  assert.equal(await stop(() => end(active.k), reconnected), "ended");
  await denied(check(active.k));
  await ok(commit(await batchDelete(active.k, size(large))));
  await guard.clear(hash);
  assert.equal(await reconnected.permits(hash), false);
  assert.equal(used(await current()), 0);

  // Simulate the last free slot by using real large documents up to the boundary.
  const count = Math.floor(capacity / size(large));
  const keys = [];
  for (let i = 0; i < count; i++) {
    if (i < count - 1) {
      const next = await prepare(large);
      await publish(next);
      keys.push(next.k);
      continue;
    }
    // A separately retained request ID sorts beyond the first page.
    const last = await prepare(large, 0, "z" + locator(key()));
    await ok(commit(last.writes));
    const page = await ok(list("listOrder", 17));
    assert.equal(page.length, 17);
    assert.ok(page.every(r => r.document.name !== control(last.k)));
    assert.equal(await recoverRequest(last.request), last.k);
    keys.push(last.k);
  }
  assert.equal(await prepare(large), null);
  const over = await current();
  await rejected([late.writes[0], late.writes[1], change(over, late.k, size(large))]);
  assert.equal((await getBody(late.k)).status, 404);
  assert.equal(used(await current()), count * size(large));
  const [first, second] = keys;
  assert.equal((await gate(first, read)).status, 200);
  await ok(end(first));
  await denied(check(first));
  assert.equal(await prepare(large), null);
  const stale = await batchDelete(first, size(large));
  await ok(commit(stale));
  const again = await prepare(large);
  assert.notEqual(again.k, first);
  await publish(again);
  await rejected(stale);
  assert.equal(await prepare(large), null);
  const interrupted = await prepare(normal);
  assert.ok(interrupted);
  await ok(client(owner, save(2, "DELETED")));
  await rejected(interrupted.writes);
  assert.equal((await getBody(interrupted.k)).status, 404);
  await denied(check(second));
  await ok(commit([retire(second)]));
  await ok(commit(await batchDelete(second, size(large))));
  assert.equal(used(await current()), (count - 1) * size(large));
  await ok(client(owner, state("DELETING")));
  await denied(check(again.k));
  await ok(commit([retire(again.k)]));
  await ok(commit(await batchDelete(again.k, size(large))));
  assert.equal((await getBody(again.k)).status, 404);
  assert.equal(used(await current()), (count - 2) * size(large));
  console.log(JSON.stringify({ count, packed: packed.length, normal: Math.floor(capacity / size(normal)), receipt: receipt.bytes,
    balance: (await call(false, path)).bytes, remaining: used(await current()) }));
};
