import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import worker from "./worker.mjs";

test("relay forwards only allowed paths and replaces browser headers with the origin credential", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const env = { NOTAM_ORIGIN: "https://origin.example.invalid", NOTAM_ORIGIN_TOKEN: "fixture" };
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    const query = calls === 1 ? "" : "?from=2026120223&to=2026120303";
    assert.equal(String(url), "https://origin.example.invalid/api/notam/airports/RJFM.json" + query);
    assert.deepEqual(options.headers, { Authorization: "Bearer fixture" });
    assert.equal(options.redirect, "error");
    return new Response('{"status":"loading"}', { status: 202, headers: { "Set-Cookie": "hidden" } });
  };
  const path = "https://example.invalid/api/notam/airports/RJFM.json";
  assert.equal((await worker.fetch(new Request(path + "?route=secret"), env)).status, 404);
  assert.equal((await worker.fetch(new Request(path), {})).status, 503);
  const result = await worker.fetch(new Request(path, { headers: { Cookie: "browser" } }), env);
  assert.equal(calls, 1);
  assert.equal(result.status, 202);
  assert.equal(result.headers.get("Retry-After"), "3");
  assert.equal(result.headers.get("Set-Cookie"), null);
  assert.equal((await worker.fetch(new Request(path + "?from=2026120223&to=2026120303"), env)).status, 202);
  assert.equal((await worker.fetch(new Request(path + "?from=2026120223&to=2026120303&route=hidden"), env)).status, 404);
  assert.equal(calls, 2);
});

test("Worker configuration binds no public route, real origin or secret", () => {
  const config = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8"));
  assert.deepEqual(config, {
    name: "autonavlog-notam", main: "worker.mjs", compatibility_date: "2026-09-19",
    workers_dev: false, preview_urls: false, vars: { NOTAM_ORIGIN: "" },
  });
});
