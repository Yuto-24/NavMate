import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, truncateSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inventory, checkArtifact, limits, sha256, sourceDirty } from "./static-artifact.mjs";
const msmFile = `weather/msm/${sha256("msm")}.npz`;
const gsmFile = `weather/gsm/${sha256("gsm")}.npz`;
function fixture(t, { version = "1.0.0", commit } = {}) {
  const root = mkdtempSync(join(tmpdir(), "static-artifact-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["local", "weather/msm", "reference/aip"]) mkdirSync(join(root, name), { recursive: true });
  const put = (name, value) => writeFileSync(join(root, name), typeof value === "string" ? value : JSON.stringify(value));
  for (const name of ["index.html", "_headers", "404.html", "local/core.whl", "local/data.zip"]) put(name, name);
  const source = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../data/reference/aip/20261029/source_manifest.json")));
  const aipAsset = (name, value) => {
    const content = JSON.stringify(value), hash = sha256(content);
    const file = `${name}-${hash}.json`;
    put(`reference/aip/${file}`, content);
    return { file, sha256: hash, bytes: Buffer.byteLength(content) };
  };
  const layers = source.layers.map(layer => ({ ...layer,
    kml_count: source.kml_shapefile_count_differences.find(row => row.layer_id === layer.id)?.kml_placemark_count ?? layer.feature_count,
    ...aipAsset(layer.id, { type: "FeatureCollection", features: Array.from({ length: layer.feature_count },
      (_, index) => ({ type: "Feature", id: `${layer.id}:${index}`, properties: {},
        geometry: { type: "Point", coordinates: [index % 180, 0] } })) }) }));
  const aip = aipAsset("manifest", { schema_version: 1, app_version: version, feature_count: 5276,
    kml_placemark_count: 5271, layers, reconciliation: aipAsset("reconciliation", []) });
  put("local/manifest.json", { version, pyodideVersion: "0.27.7", wheels: ["core.whl"], data: "data.zip",
    mapReference: { ...aip, file: `reference/aip/${aip.file}` },
    sha256: { "core.whl": sha256("local/core.whl"), "data.zip": sha256("local/data.zip") } });
  put(msmFile, "msm");
  put("weather/msm/catalog.json", {
    schema_version: 1, generated_at: new Date(Date.now() - 1000).toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString(), listings: {},
    assets: [{ run: "20260915000000", file: `${sha256("msm")}.npz`, bytes: 3, sha256: sha256("msm") }],
  });
  const seal = () => {
    const files = inventory(root); delete files["release.json"];
    put("release.json", { version, commit, pyodideVersion: "0.27.7", dirty: false, files });
  };
  seal(); return { root, put, seal };
}
test("portable artifact inventory includes all files, validates hashes and weather", t => {
  const { root } = fixture(t); const report = checkArtifact(root);
  assert.equal(report.version, "1.0.0"); assert.ok(report.totalBytes > 0); assert.equal(report.fileCount, 36);
});
test("post-seal CLI accepts appended freshness with WX but still rejects inventory changes", t => {
  const { root, put, seal } = fixture(t);
  const wx = "weather/msm/wx/20260915000000/0/catalog.json";
  mkdirSync(join(root, "weather/msm/wx/20260915000000/0"), { recursive: true });
  put(wx, {});
  seal();
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  const freshness = "weather/msm/freshness.json";
  const hint = "{}\n";
  put(freshness, hint);
  // The host freshness writer appends the inventory entry after the WX files.
  release.files[freshness] = { bytes: Buffer.byteLength(hint), sha256: sha256(hint) };
  put("release.json", release);
  const cli = join(import.meta.dirname, "check-static.mjs");
  const check = () => spawnSync(process.execPath, [cli, root], { encoding: "utf8" });
  const accepted = check();
  assert.equal(accepted.status, 0, accepted.stderr);
  for (const record of [undefined, { ...release.files[freshness], bytes: 0 },
    { ...release.files[freshness], sha256: sha256("other") }]) {
    release.files[freshness] = record;
    put("release.json", release);
    const rejected = check();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Artifact inventory mismatch/);
  }
});
test("tampering or an unrecorded asset rejects deployment", t => {
  const { root, put } = fixture(t); put("index.html", "changed");
  assert.throws(() => checkArtifact(root), /inventory mismatch/);
});
test("oversize files fail before upload, including sparse files", t => {
  const { root, put } = fixture(t); put("oversize", "");
  truncateSync(join(root, "oversize"), limits.assetBytes + 1);
  assert.throws(() => checkArtifact(root), /exceeds 25 MiB/);
});
test("expired feed blocks deployment; historical inspection is explicitly labelled", t => {
  const { root, put, seal } = fixture(t);
  const catalog = JSON.parse(readFileSync(join(root, "weather/msm/catalog.json")));
  catalog.generated_at = "1999-12-31T23:00:00Z";
  catalog.expires_at = "2000-01-01T00:00:00Z"; put("weather/msm/catalog.json", catalog); seal();
  assert.throws(() => checkArtifact(root), /expired/);
  assert.equal(checkArtifact(root, { freshWeather: false }).freshWeather, false);
});
test("a sealed but mismatched Local package is rejected", t => {
  const { root, put, seal } = fixture(t); put("local/core.whl", "other build"); seal();
  assert.throws(() => checkArtifact(root), /Local asset hash mismatch/);
});
test("provider runtime is rejected even with a fresh inventory", t => {
  const { root, put, seal } = fixture(t); put("_worker.js", "export default {}"); seal();
  assert.throws(() => checkArtifact(root), /Runtime or private/);
});

test("untracked source is dirty while unrelated Codex state is excluded", t => {
  const root = mkdtempSync(join(tmpdir(), "static-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet", root]);
  mkdirSync(join(root, ".codex")); writeFileSync(join(root, ".codex", "state"), "unrelated");
  assert.equal(sourceDirty(root), false);
  mkdirSync(join(root, "src")); writeFileSync(join(root, "src", "untracked.py"), "source");
  assert.equal(sourceDirty(root), true);
});

test("dirty artifacts fail production checks unless explicitly allowed for development", t => {
  const { root, put } = fixture(t);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  put("release.json", { ...release, dirty: true });
  assert.throws(() => checkArtifact(root), /Dirty source artifact/);
  const report = checkArtifact(root, { allowDirty: true });
  assert.equal(report.dirty, true);
  assert.equal(report.allowDirty, true);
  const cli = join(import.meta.dirname, "check-static.mjs");
  assert.throws(() => execFileSync(process.execPath, [cli, root], { stdio: "pipe" }));
  const accepted = JSON.parse(execFileSync(process.execPath, [cli, root, "--allow-dirty"], { encoding: "utf8" }));
  assert.equal(accepted.dirty, true);
});
test("a missing dirty flag is not proof of a clean source even with a development opt-out", t => {
  const { root, put } = fixture(t);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  delete release.dirty; put("release.json", release);
  assert.throws(() => checkArtifact(root), /Missing or invalid/);
  assert.throws(() => checkArtifact(root, { allowDirty: true }), /Missing or invalid/);
});

test("optional GSM publication validates integrity and expiry without making it a scheduled feed", t => {
  const { root, put, seal } = fixture(t);
  assert.equal(checkArtifact(root).gsmWeatherExpiresAt, null);
  mkdirSync(join(root, "weather/gsm"));
  put(gsmFile, "gsm"); seal();
  assert.throws(() => checkArtifact(root), /GSM payloads require a catalog/);
  const catalog = {
    schema_version: 1, generated_at: new Date(Date.now() - 1000).toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString(), listings: {},
    assets: [{ run: "20260915060000", file: `${sha256("gsm")}.npz`, bytes: 3, sha256: sha256("gsm") }],
  };
  put("weather/gsm/catalog.json", catalog); seal();
  assert.equal(checkArtifact(root).gsmWeatherExpiresAt, catalog.expires_at);
  put(gsmFile, "bad"); seal();
  assert.throws(() => checkArtifact(root), /GSM asset mismatch/);
  put(gsmFile, "gsm");
  put("weather/gsm/catalog.json", { ...catalog, generated_at: "1999-12-31T23:00:00Z", expires_at: "2000-01-01T00:00:00Z" }); seal();
  assert.throws(() => checkArtifact(root), /GSM catalog expired/);
});

for (const model of ["msm", "gsm"]) {
  for (const field of ["schema_version", "generated_at", "listings"]) {
    test(`${model} publication rejects a catalog missing ${field}`, t => {
      const { root, put, seal } = fixture(t);
      const catalog = JSON.parse(readFileSync(join(root, "weather/msm/catalog.json")));
      if (model === "gsm") {
        mkdirSync(join(root, "weather/gsm")); put(gsmFile, "gsm");
        catalog.assets = [{ run: "20260915060000", file: `${sha256("gsm")}.npz`, bytes: 3, sha256: sha256("gsm") }];
      }
      delete catalog[field]; put(`weather/${model}/catalog.json`, catalog); seal();
      assert.throws(() => checkArtifact(root), new RegExp(`${model.toUpperCase()} catalog format invalid`));
    });
  }
}

for (const model of ["msm", "gsm"]) {
  for (const malformed of ["numeric-run", "duplicate-run", "bad-listing"]) {
    test(`${model} publication rejects ${malformed} catalog metadata`, t => {
      const { root, put, seal } = fixture(t);
      const catalog = JSON.parse(readFileSync(join(root, "weather/msm/catalog.json")));
      if (model === "gsm") {
        mkdirSync(join(root, "weather/gsm")); put(gsmFile, "gsm");
        catalog.assets = [{ run: "20260915060000", file: `${sha256("gsm")}.npz`, bytes: 3, sha256: sha256("gsm") }];
      }
      if (malformed === "numeric-run") catalog.assets[0].run = Number(catalog.assets[0].run);
      if (malformed === "duplicate-run") catalog.assets.push({ ...catalog.assets[0] });
      if (malformed === "bad-listing") catalog.listings = { source: 42 };
      put(`weather/${model}/catalog.json`, catalog); seal();
      assert.throws(() => checkArtifact(root), /format invalid/);
    });
  }
}


test("local artifacts exclude accounts and cannot pass production validation", t => {
  const { root, put } = fixture(t);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  put("release.json", { ...release, localRuntime: true, configuration: {} });
  assert.throws(() => checkArtifact(root), /cannot pass a production check/);
  assert.equal(checkArtifact(root, { localRuntime: true }).version, "1.0.0");
  for (const key of ["VITE_FIREBASE_PROJECT_ID", "VITE_LEGACY_MIGRATION_URL"]) {
    put("release.json", { ...release, localRuntime: true, configuration: { [key]: "production" } });
    assert.throws(() => checkArtifact(root, { localRuntime: true }), /exclude production account configuration/);
  }
});

test("local build clears shell and dotenv account settings before invoking Vite", t => {
  const { root, put } = fixture(t);
  const accountKeys = ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_AUTH_DOMAIN",
    "VITE_FIREBASE_PROJECT_ID", "VITE_FIREBASE_APP_ID", "VITE_LEGACY_MIGRATION_URL"];
  put(".env.production", accountKeys.map(key => `${key}=dotenv-production`).join("\n"));
  // Stop before costly build work, observing the real child environment sent to npm.
  put("npm", `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync("observed.json", JSON.stringify(Object.fromEntries(${JSON.stringify(accountKeys)}.map(key => [key, process.env[key]]))));
process.exit(9);
`);
  put("package.json", { type: "module" });
  chmodSync(join(root, "npm"), 0o700);
  const env = { ...process.env, PATH: root + ":" + process.env.PATH,
    AUTONAVLOG_TEST_FIXTURES: "0", AUTONAVLOG_MSM_FEED: root,
    VITE_TAF_PROXY_URL: "https://weather.example/taf" };
  // Each case supplies its own development settings, including missing-key cases.
  for (const key of Object.keys(env)) {
    if (key === "VITE_DEV_SHARED_PROJECTS" || key.startsWith("VITE_DEV_FIREBASE_")) delete env[key];
  }
  for (const key of accountKeys) env[key] = "shell-production";
  const build = resolve("scripts/build-static.mjs");
  const local = spawnSync(process.execPath, [build, "--local-runtime"], { cwd: root, env });
  assert.notEqual(local.status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "observed.json"))),
    Object.fromEntries(accountKeys.map(key => [key, ""])));
  const sharedEnv = { ...env, VITE_DEV_SHARED_PROJECTS: "1", VITE_DEV_FIREBASE_PROJECT_ID: "navmate-prod" };
  const wrongProject = spawnSync(process.execPath, [build, "--local-runtime"], { cwd: root, env: sharedEnv, encoding: "utf8" });
  assert.match(wrongProject.stderr, /requires a local build and the NavMate-dev/);
  sharedEnv.VITE_DEV_FIREBASE_PROJECT_ID = "navmate-6b281";
  const missingDevKeys = spawnSync(process.execPath, [build, "--local-runtime"], { cwd: root, env: sharedEnv, encoding: "utf8" });
  assert.match(missingDevKeys.stderr, /VITE_DEV_FIREBASE_API_KEY is required/);
  for (const key of accountKeys.filter(key => key !== "VITE_LEGACY_MIGRATION_URL")) {
    sharedEnv[key.replace("VITE_FIREBASE_", "VITE_DEV_FIREBASE_")] = key === "VITE_FIREBASE_PROJECT_ID" ? "navmate-6b281" : "dev-config";
  }
  const shared = spawnSync(process.execPath, [build, "--local-runtime"], { cwd: root, env: sharedEnv });
  assert.notEqual(shared.status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "observed.json"))),
    Object.fromEntries(accountKeys.map(key => [key, ""])));
  const forbiddenProduction = spawnSync(process.execPath, [build], { cwd: root, env: sharedEnv, encoding: "utf8" });
  assert.match(forbiddenProduction.stderr, /requires a local build/);
  for (const key of accountKeys) env[key] = "";
  const production = spawnSync(process.execPath, [build], { cwd: root, env, encoding: "utf8" });
  assert.notEqual(production.status, 0);
  assert.match(production.stderr, /VITE_FIREBASE_API_KEY is required for production/);
});


test("only the development Firebase project is accepted for shared local artifacts", t => {
  const { root, put } = fixture(t);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  for (const projectId of ["navmate-prod", "other", undefined]) {
    put("release.json", { ...release, localRuntime: true, configuration: {
      VITE_DEV_SHARED_PROJECTS: "1", VITE_DEV_FIREBASE_PROJECT_ID: projectId } });
    assert.throws(() => checkArtifact(root, { localRuntime: true }), /exclude production account/);
  }
  put("release.json", { ...release, localRuntime: true, configuration: {
    VITE_DEV_SHARED_PROJECTS: "1", VITE_DEV_FIREBASE_PROJECT_ID: "navmate-6b281" } });
  assert.equal(checkArtifact(root, { localRuntime: true }).version, "1.0.0");
  assert.throws(() => checkArtifact(root), /cannot pass a production check/);
});

test("AIP reference is required and its files are checked beyond the release inventory", t => {
  const { root, put, seal } = fixture(t);
  const local = JSON.parse(readFileSync(join(root, "local/manifest.json")));
  const aip = JSON.parse(readFileSync(join(root, local.mapReference.file)));
  const file = `reference/aip/${aip.layers[0].file}`;
  put(file, "changed"); seal();
  assert.throws(() => checkArtifact(root), /AIP reference asset mismatch/);
  delete local.mapReference; put("local/manifest.json", local); seal();
  assert.throws(() => checkArtifact(root), /AIP reference manifest/);
});

const approvedPreAipCommit = "ab26080419f1a375db786b045c43aca828b02d7c";
function preAipFixture(t, options = {}) {
  const scenario = fixture(t, { version: "2.5.2", commit: approvedPreAipCommit, ...options });
  const manifest = JSON.parse(readFileSync(join(scenario.root, "local/manifest.json")));
  delete manifest.mapReference;
  scenario.put("local/manifest.json", manifest);
  rmSync(join(scenario.root, "reference"), { recursive: true });
  scenario.seal();
  return scenario;
}

test("trusted weather renewal accepts the approved pre-AIP app through the real CLI", t => {
  const { root } = preAipFixture(t);
  assert.throws(() => checkArtifact(root), /AIP reference manifest/);
  assert.equal(checkArtifact(root, { expectedCommit: approvedPreAipCommit }).version, "2.5.2");
  const cli = join(import.meta.dirname, "check-static.mjs");
  const report = JSON.parse(execFileSync(process.execPath,
    [cli, root, `--expected-commit=${approvedPreAipCommit}`], { encoding: "utf8" }));
  assert.equal(report.version, "2.5.2");
  assert.equal(report.fileCount, 9);
  assert.equal(report.freshWeather, true);
  for (const options of [["--expected-commit=ab260804"],
    [`--expected-commit=${approvedPreAipCommit}`, `--expected-commit=${approvedPreAipCommit}`]]) {
    assert.throws(() => execFileSync(process.execPath, [cli, root, ...options], { stdio: "pipe" }));
  }
});

test("legacy compatibility cannot be selected by artifact metadata or a new same-version commit", t => {
  const newCommit = "1".repeat(40);
  const legacy = preAipFixture(t);
  assert.throws(() => checkArtifact(legacy.root), /AIP reference manifest/);
  assert.throws(() => checkArtifact(legacy.root, { expectedCommit: newCommit }), /commit/i);
  const newer = preAipFixture(t, { commit: newCommit });
  assert.throws(() => checkArtifact(newer.root, { expectedCommit: approvedPreAipCommit }), /commit/i);
  assert.throws(() => checkArtifact(newer.root, { expectedCommit: newCommit }), /AIP reference manifest/);
  const wrongVersion = preAipFixture(t, { version: "2.5.3" });
  assert.throws(() => checkArtifact(wrongVersion.root, { expectedCommit: approvedPreAipCommit }), /AIP reference manifest/);
});

test("legacy compatibility rejects malformed or orphaned AIP data", t => {
  const options = { expectedCommit: approvedPreAipCommit };
  for (const mapReference of [null, {}, { file: "missing.json" }]) {
    const { root, put, seal } = preAipFixture(t);
    const manifest = JSON.parse(readFileSync(join(root, "local/manifest.json")));
    put("local/manifest.json", { ...manifest, mapReference }); seal();
    assert.throws(() => checkArtifact(root, options), /AIP reference manifest/);
  }
  const { root, put, seal } = preAipFixture(t);
  mkdirSync(join(root, "reference/aip"), { recursive: true });
  put("reference/aip/orphan.json", {}); seal();
  assert.throws(() => checkArtifact(root, options), /AIP reference manifest/);
});

test("legacy compatibility retains local integrity and weather expiry checks", t => {
  const options = { expectedCommit: approvedPreAipCommit };
  const local = preAipFixture(t);
  local.put("local/core.whl", "corrupt"); local.seal();
  assert.throws(() => checkArtifact(local.root, options), /Local asset hash mismatch/);
  const weather = preAipFixture(t);
  const catalog = JSON.parse(readFileSync(join(weather.root, "weather/msm/catalog.json")));
  weather.put("weather/msm/catalog.json", { ...catalog,
    generated_at: "1999-12-31T23:00:00Z", expires_at: "2000-01-01T00:00:00Z" }); weather.seal();
  assert.throws(() => checkArtifact(weather.root, options), /catalog expired/);
});

test("AIP metadata must match the application version and complete source counts", t => {
  const { root, put, seal } = fixture(t);
  const local = JSON.parse(readFileSync(join(root, "local/manifest.json")));
  const aip = JSON.parse(readFileSync(join(root, local.mapReference.file)));
  for (const change of [{ app_version: "0.9.0" }, { layers: aip.layers.slice(1) }, { feature_count: 5271 }]) {
    const content = JSON.stringify({ ...aip, ...change });
    const file = `reference/aip/manifest-${sha256(content)}.json`;
    put(file, content);
    put("local/manifest.json", { ...local, mapReference: {
      file, sha256: sha256(content), bytes: Buffer.byteLength(content) } });
    seal();
    assert.throws(() => checkArtifact(root), /AIP reference version or layer inventory mismatch/);
  }
});

function repackageAip(fixture, change) {
  const { root, put, seal } = fixture;
  const local = JSON.parse(readFileSync(join(root, "local/manifest.json")));
  const aip = JSON.parse(readFileSync(join(root, local.mapReference.file)));
  change(aip);
  const content = JSON.stringify(aip);
  const file = `reference/aip/manifest-${sha256(content)}.json`;
  put(file, content);
  put("local/manifest.json", { ...local, mapReference: {
    file, sha256: sha256(content), bytes: Buffer.byteLength(content) } });
  seal();
}

for (const kind of ["layer", "reconciliation"]) {
  test(`AIP ${kind} missing from inventory cannot hide behind absent integrity fields`, t => {
    const scenario = fixture(t);
    repackageAip(scenario, aip => {
      const asset = kind === "layer" ? aip.layers[0] : aip.reconciliation;
      asset.file = `absent-${"0".repeat(64)}.json`;
      delete asset.sha256; delete asset.bytes;
    });
    assert.throws(() => checkArtifact(scenario.root), /AIP reference asset mismatch/);
  });
}

test("AIP integrity attributes must be a SHA-256 string and positive integer size", t => {
  for (const change of [{ sha256: null }, { sha256: 123 }, { sha256: "bad" },
    { bytes: null }, { bytes: "10" }, { bytes: -1 }, { bytes: 1.5 }, { bytes: 0 }]) {
    const scenario = fixture(t);
    repackageAip(scenario, aip => Object.assign(aip.layers[0], change));
    assert.throws(() => checkArtifact(scenario.root), /AIP reference asset mismatch/);
  }
});

test("AIP GeoJSON feature count must match declarations even after rehashing", t => {
  const scenario = fixture(t);
  repackageAip(scenario, aip => {
    const asset = aip.layers[0];
    const collection = JSON.parse(readFileSync(join(scenario.root, "reference/aip", asset.file)));
    collection.features.pop();
    const content = JSON.stringify(collection);
    Object.assign(asset, { file: `${asset.id}-${sha256(content)}.geojson`,
      sha256: sha256(content), bytes: Buffer.byteLength(content) });
    scenario.put(`reference/aip/${asset.file}`, content);
  });
  assert.throws(() => checkArtifact(scenario.root), /AIP reference feature count mismatch/);
});

test("NOTAM configuration is optional and the artifact accepts only explicit 1 flags", t => {
  const { root, put } = fixture(t);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  const keys = ["VITE_NOTAM_AIRPORTS", "VITE_NOTAM_FIR"];
  for (const localRuntime of [false, true]) {
    const options = { localRuntime };
    for (const configuration of [{}, { [keys[0]]: "1" }, { [keys[1]]: "1" },
      Object.fromEntries(keys.map(key => [key, "1"]))]) {
      put("release.json", { ...release, localRuntime, configuration });
      checkArtifact(root, options);
    }
    for (const key of keys) for (const value of ["", "0", "true", " 1 ", "anything", 1, null]) {
      put("release.json", { ...release, localRuntime, configuration: { [key]: value } });
      assert.throws(() => checkArtifact(root, options), new RegExp(`Invalid ${key}`));
    }
  }
});

test("build validates NOTAM inputs and omits inactive keys from release.json", t => {
  const { root, put } = fixture(t);
  const keys = ["VITE_NOTAM_AIRPORTS", "VITE_NOTAM_FIR"];
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, AUTONAVLOG_TEST_FIXTURES: "0",
    AUTONAVLOG_MSM_FEED: root, VITE_TAF_PROXY_URL: "https://weather.example/taf",
    VITE_DEV_SHARED_PROJECTS: "", VITE_FIREBASE_API_KEY: "fake-key", VITE_FIREBASE_APP_ID: "fake-app",
    VITE_FIREBASE_PROJECT_ID: "fake", VITE_FIREBASE_AUTH_DOMAIN: "example.invalid" };
  delete env.LOCAL_NOTAM_ENABLED;
  for (const key of keys) delete env[key];
  // Stub only the build tools. The script still writes and validates a real manifest inventory.
  mkdirSync(join(root, "dist-static"));
  for (const name of ["index.html", "local", "reference", "weather"]) {
    cpSync(join(root, name), join(root, "dist-static", name), { recursive: true });
  }
  mkdirSync(join(root, "static"));
  put("static/_headers", "_headers");
  put("static/404.html", "404.html");
  put("npm", "#!/bin/sh\ncase \" $* \" in *\" vite build \"*) rm -f dist-static/release.json;; esac\n");
  put("git", `#!/bin/sh\n[ "$1" != rev-parse ] || echo ${"a".repeat(40)}\n`);
  for (const command of ["npm", "git"]) chmodSync(join(root, command), 0o755);
  const build = (extra, options = []) => spawnSync(process.execPath,
    [resolve("scripts/build-static.mjs"), ...options], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" });
  const verify = (extra, expected, options = []) => {
    const result = build(extra, options);
    assert.equal(result.status, 0, result.stderr);
    const { configuration } = JSON.parse(readFileSync(join(root, "dist-static/release.json")));
    assert.deepEqual(Object.fromEntries(keys.filter(key => Object.hasOwn(configuration, key))
      .map(key => [key, configuration[key]])), expected);
  };
  verify({}, {});
  verify({ [keys[0]]: "1", [keys[1]]: "" }, { [keys[0]]: "1" });
  put(".env.production", keys.map(key => `${key}=1`).join("\n"));
  verify({}, {}, ["--local-runtime"]);
  verify({ LOCAL_NOTAM_ENABLED: "1" }, Object.fromEntries(keys.map(key => [key, "1"])), ["--local-runtime"]);
  for (const key of keys) for (const value of ["0", "true", " 1 ", "anything"]) {
    for (const options of [[], ["--local-runtime"]]) {
      const result = build({ LOCAL_NOTAM_ENABLED: "1", [key]: value }, options);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`${key} must be empty or 1`));
    }
  }
});

test("MSM renewal binds AIP reuse to the checked release and keeps weather gates", t => {
  const expectedCommit = "a".repeat(40);
  const scenario = fixture(t, { commit: expectedCommit });
  const { root, put, seal } = scenario;
  repackageAip(scenario, aip => { aip.feature_count += 1; });
  const checksum = () => sha256(readFileSync(join(root, "release.json")));
  const options = { expectedCommit, verifiedRelease: checksum() };
  assert.throws(() => checkArtifact(root, { expectedCommit }), /AIP reference/);
  assert.throws(() => checkArtifact(root, { verifiedRelease: checksum() }), /AIP reference/);
  assert.equal(checkArtifact(root, options).dirty, false);
  put("index.html", "changed");
  assert.throws(() => checkArtifact(root, options), /inventory mismatch/);
  seal();
  assert.throws(() => checkArtifact(root, options), /AIP reference/);
  const catalog = JSON.parse(readFileSync(join(root, "weather/msm/catalog.json")));
  put("weather/msm/catalog.json", { ...catalog, schema_version: 9 });
  seal();
  assert.throws(() => checkArtifact(root, { expectedCommit, verifiedRelease: checksum() }),
    /MSM catalog format invalid/);
});
