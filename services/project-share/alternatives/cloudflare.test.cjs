const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { test } = require("node:test");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const runtime = {
  host: "127.0.0.1", port: 0, compatibilityDate: "2026-09-16", modules: true,
  outboundService: () => Response.error(),
  d1Databases: ["DB"],
  durableObjects: { STORE: { className: "Store", useSQLite: true } },
  script: `
    import { DurableObject } from "cloudflare:workers";
    export class Store extends DurableObject {
      batch(statements) {
        const { storage } = this.ctx;
        return storage.transactionSync(() => JSON.stringify(statements.map(([sql, ...args]) => {
          const cursor = storage.sql.exec(sql, ...args);
          const results = cursor.toArray();
          return { results, meta: { rows_read: cursor.rowsRead, rows_written: cursor.rowsWritten,
            size_after: storage.sql.databaseSize } };
        })));
      }
    }
    export default { fetch() { return new Response(null, {status: 404}); } };
  `,
};

const idle = 60 * 86_400_000;
const source = {
  owner: "synthetic-publisher-1", account: "account_v2_00000000-0000-4000-8000-000000000001",
  project: "00000000-0000-4000-8000-000000000002",
};
const active = { ...source, accountState: "ACTIVE", deletion: "ACTIVE" };
const snapshot = bytes => JSON.stringify({ data: "x".repeat(bytes - 11) });

async function createStore(batch, source) {
  let reads = 0, writes = 0, size = 0;
  async function run(...statements) {
    const response = await batch(statements);
    for (const { meta } of response) {
      reads += meta.rows_read;
      writes += meta.rows_written;
      size = meta.size_after;
    }
    return response.at(-1).results;
  }

  const measurements = {};
  async function measure(name, operation) {
    const before = { reads, writes, size };
    const result = await operation();
    measurements[name] = {
      reads: reads - before.reads, writes: writes - before.writes, bytes: size - before.size,
    };
    return result;
  }

  await run(
    [`CREATE TABLE links (id TEXT PRIMARY KEY, owner TEXT, account TEXT, project TEXT,
      linked INTEGER, issued INTEGER, fixed INTEGER, due INTEGER, viewed INTEGER, name TEXT, guard TEXT)`],
    ["CREATE INDEX expiry ON links(due)"],
    ["CREATE INDEX management ON links(owner, account, issued DESC, id)"],
    ["CREATE INDEX deletion ON links(owner, account, project, linked)"],
    ["CREATE TABLE bodies (id TEXT PRIMARY KEY REFERENCES links(id) ON DELETE CASCADE, body TEXT NOT NULL)"],
  );
  const issue = async (now, linked = 1, fixed = null, body = snapshot(42065), guard = null) => {
    const id = randomBytes(32).toString("base64url");
    await run(
      ["INSERT INTO links VALUES (?,?,?,?,?,?,?,?,NULL,'Synthetic',?)", id, source.owner, source.account,
        source.project, linked, now, fixed, Math.min(fixed ?? Infinity, now + idle), guard],
      ["INSERT INTO bodies VALUES (?,?)", id, body],
    );
    return id;
  };
  const end = (id, verified) => run(["DELETE FROM links WHERE id=? AND owner=? AND account=?",
    id, verified.owner, verified.account]);
  const sweep = now => run([`DELETE FROM links WHERE id IN
    (SELECT id FROM links WHERE due<=? ORDER BY due LIMIT 16)`, now]);
  const totals = async () => (await run([`SELECT (SELECT count(*) FROM links) AS links,
    (SELECT count(*) FROM bodies) AS bodies`]))[0];

  async function access(id, now, authority, check = false, finished = now) {
    const [link] = await run(["SELECT owner,account,project,linked FROM links WHERE id=? AND due>?", id, now]);
    if (!link) return 404;
    if (!authority) return 503;
    if (authority.owner !== link.owner || authority.account !== link.account ||
        authority.accountState !== "ACTIVE") return 404;
    if (link.linked && (authority.project !== link.project ||
        !(authority.deletion === "ACTIVE" ||
          (authority.deletion === "PENDING_DELETE" && authority.undoUntil > now)))) return 404;
    if (check) return 204;
    const [row] = await run(["SELECT body FROM bodies WHERE id=?", id]);
    if (!row || (link.linked && authority.deletion === "PENDING_DELETE" &&
        finished >= authority.undoUntil)) return 404;
    const [updated] = await run([
      `UPDATE links SET viewed=max(coalesce(viewed,?),?), due=max(due,min(coalesce(fixed,?),?))
       WHERE id=? AND due>? RETURNING id`,
      finished, finished, finished + idle, finished + idle, id, finished,
    ]);
    return updated ? row.body : 404;
  }

  return { run, issue, end, sweep, totals, access, measure, measurements, getSize: () => size };
}

async function probe(batch) {
  const { run, issue, end, sweep, totals, access, measure, measurements, getSize } =
    await createStore(batch, source);
  await assert.rejects(issue(0, 1, null, null));
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });
  const id = await measure("issue", () => issue(0));
  await end(id, { ...source, owner: "bob" });
  await end(id, { ...source, account: "generation2" });
  await measure("views420", async () => {
    for (let i = 1; i <= 420; i++) assert.equal(await access(id, i, active), snapshot(42065));
  });
  assert.equal(await measure("check", () => access(id, idle, active, true)), 204);
  assert.equal(await access(id, idle + 420, active), 404);
  await measure("end", () => end(id, source));
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });

  const manual = await issue(0);
  await end(manual, source);
  assert.equal(await access(manual, 1, active), 404);
  const reissued = await issue(0);
  assert.notEqual(manual, reissued);
  assert.equal(await access(manual, 2, active), 404);
  const fixed = await issue(0, 1, 10);
  assert.equal(await access(fixed, 9, active), snapshot(42065));
  assert.equal(await access(fixed, 9, active, false, 10), 404);
  assert.equal(await access(fixed, 10, active), 404);
  assert.equal(await access(reissued, idle - 1, active, false, idle), 404);
  assert.equal(await access(reissued, idle - 1, null), 503);
  assert.equal(await access(reissued, idle, active), 404);
  await sweep(idle);
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });

  const linked = await issue(0);
  const detached = await issue(0, 0);
  const pending = { ...active, deletion: "PENDING_DELETE", undoUntil: 10 };
  assert.equal(await access(linked, 8, pending), snapshot(42065));
  assert.equal(await access(linked, 9, pending, false, 10), 404);
  assert.deepEqual(await run(["SELECT viewed,due FROM links WHERE id=?", linked]),
    [{ viewed: 8, due: idle + 8 }]);
  assert.equal(await access(linked, 10, pending), 404);
  const deleted = { ...active, deletion: "DELETED" };
  for (const check of [true, false]) {
    assert.equal(await access(linked, 11, deleted, check), 404);
    assert.equal(await access(linked, 11, null, check), 503);
    assert.equal(await access(detached, 11, { ...active, accountState: "DELETING" }, check), 404);
    assert.equal(await access(detached, 11, { ...active, account: "generation2" }, check), 404);
  }
  // Negative control: the last known state still permits access if deletion goes unobserved.
  assert.equal(await access(linked, 11, active), snapshot(42065));
  assert.equal(await access(linked, 11, active, true), 204);
  await run(["DELETE FROM links WHERE owner=? AND account=? AND project=? AND linked=1",
    source.owner, source.account, source.project]);
  assert.equal(await access(linked, 12, active), 404);
  assert.equal(await access(detached, 12, deleted), snapshot(42065));
  await run(["DELETE FROM links WHERE owner=? AND account=?", source.owner, source.account]);
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });

  await measure("emptySweep", () => sweep(1));
  await measure("large", async () => {
    const body = snapshot(991328);
    assert.equal(await access(await issue(0, 1, null, body), 1, active), body);
  });
  await sweep(idle + 1);
  measurements.initialBytes = getSize();
  await measure("store1000", () => run(
    [`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1000)
      INSERT INTO links SELECT substr(hex(randomblob(22)),1,43),?,?,?,1,i,NULL,?+i,NULL,'Synthetic',NULL
      FROM seq`,
    source.owner, source.account, source.project, idle],
    ["INSERT INTO bodies SELECT id,? FROM links", snapshot(42065)],
  ));
  assert.deepEqual(await totals(), { links: 1000, bodies: 1000 });
  const page = await measure("page", () => run([
    "SELECT id,issued,fixed,viewed,name,linked FROM links WHERE owner=? AND account=? ORDER BY issued DESC,id LIMIT 16",
    source.owner, source.account,
  ]));
  assert.deepEqual(page.map(row => row.issued), Array.from({ length: 16 }, (_, i) => 1000 - i));
  await measure("notDue1000", () => sweep(idle));
  assert.deepEqual(await totals(), { links: 1000, bodies: 1000 });
  await measure("sweep16", () => sweep(idle + 20));
  assert.deepEqual(await totals(), { links: 984, bodies: 984 });
  await sweep(idle + 20);
  assert.deepEqual(await totals(), { links: 980, bodies: 980 });
  await measure("delete980", () => run(
    ["DELETE FROM links WHERE owner=? AND account=? AND project=? AND linked=1",
      source.owner, source.account, source.project],
  ));
  assert.deepEqual(await totals(), { links: 0, bodies: 0 });
  return measurements;
}

function d1Batch(db) {
  return statements => db.batch(statements.map(([sql, ...args]) => db.prepare(sql).bind(...args)));
}

module.exports = { createStore, d1Batch, idle, runtime, snapshot };

if (require.main === module) test("D1 / SQLite DO", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions(runtime));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const ns = await mf.getDurableObjectNamespace("STORE");
  const obj = ns.get(ns.idFromName("synthetic"));
  for (const [name, batch] of Object.entries({
    D1: d1Batch(db),
    DO: async statements => JSON.parse(await obj.batch(statements)),
  })) {
    await t.test(name, async () => console.log(name, JSON.stringify(await probe(batch))));
  }
});
