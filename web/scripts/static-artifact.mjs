import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";

// Release-time snapshot; recheck the linked official limits before every release.
export const limits = { checked: "2026-09-19", files: 20_000, assetBytes: 25 * 1024 * 1024,
  source: "https://developers.cloudflare.com/pages/platform/limits/" };
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
export function inventory(root) {
  const files = {};
  function walk(directory) {
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry);
      const name = relative(root, path).replaceAll("\\", "/");
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error("Symlink in artifact: " + name);
      if (stat.isDirectory()) walk(path);
      else {
        if (stat.size > limits.assetBytes) throw new Error("Pages asset exceeds 25 MiB: " + name);
        files[name] = { bytes: stat.size, sha256: sha256(readFileSync(path)) };
      }
    }
  }
  walk(root);
  if (Object.keys(files).length > limits.files) throw new Error("Pages file count exceeds 20000");
  return files;
}
export function checkArtifact(root, { freshWeather = true, allowDirty = false, localRuntime = false, expectedCommit, verifiedRelease } = {}) {
  const files = inventory(root);
  const release = JSON.parse(readFileSync(join(root, "release.json")));
  if (expectedCommit !== undefined && (!/^[a-f0-9]{40}$/.test(expectedCommit) || release.commit !== expectedCommit)) {
    throw new Error("Artifact commit differs from expected application commit");
  }
  if (release.localRuntime === true && !localRuntime) throw new Error("Local runtime artifact cannot pass a production check");
  const config = release.configuration ?? {};
  for (const key of ["VITE_NOTAM_AIRPORTS", "VITE_NOTAM_FIR"]) {
    if (Object.hasOwn(config, key) && config[key] !== "1") throw new Error(`Invalid ${key} configuration`);
  }
  if (localRuntime) {
    const shared = config.VITE_DEV_SHARED_PROJECTS === "1";
    if (release.localRuntime !== true || config.VITE_LEGACY_MIGRATION_URL
      || Object.keys(config).some(key => key.startsWith("VITE_FIREBASE_"))
      || (shared ? config.VITE_DEV_FIREBASE_PROJECT_ID !== "navmate-6b281"
        : Object.keys(config).some(key => key.startsWith("VITE_DEV_FIREBASE_")))) {
      throw new Error("Local runtime artifact must exclude production account configuration");
    }
  }
  if (typeof release.dirty !== "boolean") throw new Error("Missing or invalid source dirty flag");
  if (release.dirty && !allowDirty) throw new Error("Dirty source artifact cannot pass a production check");
  const recorded = { ...files };
  delete recorded["release.json"];
  // The host adds freshness.json after the build; JSON object order is not part of the inventory.
  if (!isDeepStrictEqual(recorded, release.files)) throw new Error("Artifact inventory mismatch");
  for (const required of ["index.html", "_headers", "404.html", "local/manifest.json", "weather/msm/catalog.json"]) {
    if (!files[required]) throw new Error("Missing static asset: " + required);
  }
  if (Object.keys(files).some(name => /(^|\/)(_worker\.js|functions|node_modules|\.env[^/]*)(\/|$)/.test(name))) {
    throw new Error("Runtime or private configuration in static artifact");
  }
  const manifest = JSON.parse(readFileSync(join(root, "local/manifest.json")));
  if (manifest.version !== release.version || manifest.pyodideVersion !== release.pyodideVersion) {
    throw new Error("Release / Local runtime version mismatch");
  }
  for (const name of [...manifest.wheels, manifest.data]) {
    if (files["local/" + name]?.sha256 !== manifest.sha256[name]) throw new Error("Local asset hash mismatch: " + name);
  }
  const reference = manifest.mapReference;
  // PR #480 added AIP after this production release. Only a trusted caller may
  // select its old format; candidate metadata and version alone are insufficient.
  const preAipRelease = expectedCommit === "ab26080419f1a375db786b045c43aca828b02d7c"
    && release.version === "2.5.2" && release.dirty === false && release.localRuntime !== true
    && !Object.hasOwn(manifest, "mapReference")
    && !Object.keys(files).some(name => name.startsWith("reference/aip/"));
  const reuseAip = expectedCommit !== undefined && !allowDirty && !localRuntime && freshWeather
    && files["release.json"].sha256 === verifiedRelease;
  if (!preAipRelease && !reuseAip) {
    if (!reference || !/^reference\/aip\/manifest-[a-f0-9]{64}\.json$/.test(reference.file)
      || !files[reference.file] || typeof reference.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(reference.sha256)
      || !Number.isSafeInteger(reference.bytes) || reference.bytes <= 0
      || files[reference.file].sha256 !== reference.sha256 || files[reference.file].bytes !== reference.bytes) {
      throw new Error("Missing or mismatched AIP reference manifest");
    }
    const aip = JSON.parse(readFileSync(join(root, reference.file)));
    if (aip.schema_version !== 1 || aip.app_version !== release.version || !Array.isArray(aip.layers)
      || aip.layers.length !== 25 || new Set(aip.layers.map(layer => layer.id)).size !== 25
      || aip.feature_count !== 5276 || aip.kml_placemark_count !== 5271
      || aip.layers.reduce((sum, layer) => sum + layer.feature_count, 0) !== aip.feature_count
      || aip.layers.reduce((sum, layer) => sum + layer.kml_count, 0) !== aip.kml_placemark_count) {
      throw new Error("AIP reference version or layer inventory mismatch");
    }
    for (const asset of [...aip.layers, aip.reconciliation]) {
      const file = asset && files["reference/aip/" + asset.file];
      if (!asset || !/^[A-Za-z0-9_-]+-[a-f0-9]{64}\.(geojson|json)$/.test(asset.file)
        || !file || typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(asset.sha256)
        || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0
        || file.sha256 !== asset.sha256 || file.bytes !== asset.bytes) {
        throw new Error("AIP reference asset mismatch");
      }
    }
    for (const layer of aip.layers) {
      const collection = JSON.parse(readFileSync(join(root, "reference/aip", layer.file)));
      if (collection?.type !== "FeatureCollection" || !Array.isArray(collection.features)
        || collection.features.length !== layer.feature_count) {
        throw new Error("AIP reference feature count mismatch");
      }
    }
  }
  const weatherExpiry = {};
  for (const model of ["MSM", "GSM"]) {
    const prefix = `weather/${model.toLowerCase()}/`;
    // MSM keeps the existing scheduled feed. GSM is an optional, explicit
    // publication; whenever present it must pass the same integrity/expiry gates.
    if (model === "GSM" && !files[prefix + "catalog.json"]) {
      if (Object.keys(files).some(name => name.startsWith(prefix) && name.endsWith(".npz"))) {
        throw new Error("GSM payloads require a catalog");
      }
      continue;
    }
    const catalog = JSON.parse(readFileSync(join(root, prefix + "catalog.json")));
    const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const timestamp = value => typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      ? Date.parse(value) : NaN;
    const generated = timestamp(catalog.generated_at), expiry = timestamp(catalog.expires_at);
    if (catalog.schema_version !== 1 || !Number.isFinite(generated) || !Number.isFinite(expiry)
      || generated >= expiry || !object(catalog.listings)
      || Object.values(catalog.listings).some(value => typeof value !== "string")
      || Object.keys(catalog).some(key => !["schema_version", "generated_at", "expires_at", "listings", "assets"].includes(key))) {
      throw new Error(`${model} catalog format invalid`);
    }
    if (freshWeather && (expiry <= Date.now() || generated > Date.now() + 5 * 60_000)) {
      throw new Error(`${model} catalog expired; regenerate the feed before deployment`);
    }
    if (!Array.isArray(catalog.assets) || !catalog.assets.length) throw new Error(`Empty ${model} feed`);
    const runs = new Map();
    for (const asset of catalog.assets) {
      if (!object(asset) || typeof asset.run !== "string" || !/^\d{14}$/.test(asset.run)
        || typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(asset.sha256) || asset.file !== `${asset.sha256}.npz`
        || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || asset.bytes > 32 * 1024 * 1024
        || Object.keys(asset).some(key => !["run", "file", "sha256", "bytes"].includes(key)
          && !(model === "MSM" && key === "region" && Number.isInteger(asset.region)
            && asset.region >= 0 && asset.region < 49))) {
        throw new Error(`${model} asset format invalid`);
      }
      const regions = runs.get(asset.run) ?? new Set();
      if (regions.has(asset.region) || (regions.size && (asset.region === undefined || regions.has(undefined)))) {
        throw new Error(`${model} asset format invalid`);
      }
      regions.add(asset.region);
      runs.set(asset.run, regions);
      const file = files[prefix + asset.file];
      if (file?.bytes !== asset.bytes || file?.sha256 !== asset.sha256) throw new Error(`${model} asset mismatch: ` + asset.file);
    }
    for (const regions of runs.values()) {
      if (!regions.has(undefined) && regions.size !== 49) throw new Error("Incomplete MSM regions");
    }
    weatherExpiry[model] = catalog.expires_at;
  }
  const entries = Object.entries(files);
  return { version: release.version, dirty: release.dirty, allowDirty, fileCount: entries.length,
    totalBytes: entries.reduce((sum, [, file]) => sum + file.bytes, 0),
    largest: entries.sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 5),
    limits, weatherExpiresAt: weatherExpiry.MSM, gsmWeatherExpiresAt: weatherExpiry.GSM ?? null, freshWeather };
}

export function sourceDirty(root) {
  return !!execFileSync("git", ["status", "--porcelain", "--untracked-files=normal", "--", ".", ":!.codex"],
    { cwd: root, encoding: "utf8" }).trim();
}
