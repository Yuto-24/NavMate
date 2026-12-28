import { expose } from "comlink";
import { loadPyodide } from "pyodide";
import { acquireMoisture } from "./wxMoisture";
import { LocalWeatherTransport, runWxWeather, WeatherError } from "./localWeather";
import type { WeatherRequest } from "./localWeather";
import { readStartupAsset } from "./localStartupAsset";
import type { StartupStage } from "./startupProgress";

const weatherProcessingFailed = "気象データの処理に失敗しました。ページを再読み込みしてから、もう一度お試しください。";

let lastStartupPercent = -1;
function startup(stage: StartupStage, percent: number) {
  const rounded = Math.floor(percent);
  if (rounded <= lastStartupPercent) return;
  lastStartupPercent = rounded;
  self.postMessage({ type: "startup-progress", stage, percent: rounded });
}

async function initialize() {
  startup("runtime", 5);
  const pyodide = await loadPyodide({
    indexURL: import.meta.env.TEST_PYODIDE ? `${self.location.origin}/test-pyodide/`
      : `https://cdn.jsdelivr.net/pyodide/v${__PYODIDE_VERSION__}/full/`,
    // Pyodide overlaps these downloads with its own WASM/bootstrap work.
    packages: ["pydantic", "micropip", "tzdata", "numpy"],
  });
  startup("dependencies", 45);
  await pyodide.runPythonAsync(`
import micropip
await micropip.install(["defusedxml==0.7.1", "geographiclib==2.1"])
`);
  startup("assets", 55);
  const assetUrl = (name: string) => new URL(`${import.meta.env.BASE_URL}local/${name}`, self.location.origin);
  const manifestResponse = await fetch(assetUrl("manifest.json"), { cache: "no-cache" });
  if (!manifestResponse.ok) throw new Error(`Local asset: manifest (${manifestResponse.status})`);
  const manifestBytes = new Uint8Array(await manifestResponse.arrayBuffer());
  pyodide.globals.set("manifest_bytes", manifestBytes);
  pyodide.globals.set("manifest_hash", __LOCAL_MANIFEST_SHA256__);
  pyodide.runPython(`
import hashlib
if hashlib.sha256(bytes(manifest_bytes.to_py())).hexdigest() != manifest_hash:
    raise ValueError("Local build changed; reload to use matching application and data")
del manifest_bytes, manifest_hash
`);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as { wheels: string[]; data: string; sha256: Record<string, string> };
  const filenames = [...manifest.wheels, manifest.data];
  for (const [index, filename] of filenames.entries()) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(filename)) throw new Error("Invalid Local asset name");
    const response = await fetch(assetUrl(filename), { cache: "no-cache" });
    if (!response.ok) throw new Error(`Local asset: ${filename} (${response.status})`);
    const bytes = await readStartupAsset(response, fraction => {
      startup("assets", 55 + 9 * (index + fraction) / filenames.length);
    });
    // hashlib works on plain HTTP localhost as well as HTTPS (Safari acceptance uses HTTPS).
    pyodide.globals.set("asset_bytes", bytes);
    pyodide.globals.set("asset_hash", manifest.sha256[filename]);
    pyodide.runPython(`
import hashlib
if hashlib.sha256(bytes(asset_bytes.to_py())).hexdigest() != asset_hash:
    raise ValueError("Local asset SHA-256 mismatch")
del asset_bytes, asset_hash
`);
    if (filename.endsWith(".whl")) {
      pyodide.FS.writeFile(`/tmp/${filename}`, bytes);
      pyodide.globals.set("wheel_path", `/tmp/${filename}`);
      await pyodide.runPythonAsync(`await micropip.install("emfs:" + wheel_path, deps=False)`);
      pyodide.FS.unlink(`/tmp/${filename}`);
    } else {
      pyodide.unpackArchive(bytes, "zip", { extractDir: "/home/pyodide" });
    }
    startup("assets", 55 + 9 * (index + 1) / filenames.length);
  }
  startup("application", 65);
  pyodide.globals.set("taf_configured", Boolean(import.meta.env.VITE_TAF_PROXY_URL));
  pyodide.runPython(`
from pathlib import Path
from autonavlog.local import LocalApplication
local_application = LocalApplication(Path("/home/pyodide/data"))
if taf_configured:
    from autonavlog.weather.destination_taf import DecodedTafProvider
    local_application.app.destination_wind_provider = DecodedTafProvider([], "TAF_PENDING")
`);
  startup("application", 89);
  return pyodide;
}

let ready: ReturnType<typeof initialize> | undefined;
const weather = {
  MSM: new LocalWeatherTransport(),
  GSM: new LocalWeatherTransport(
    self.location.origin === "https://navmate.yuto24.com"
      ? new URL("https://navmate-gsm.yuto24.com/")
      : new URL(`${import.meta.env.BASE_URL}weather/gsm/`, self.location.origin),
    "autonavlog.weather.gsm.v1",
  ),
};
export type LocalCalculationPhase = "weather" | "calculation";

function weatherResult<T>(json: string): T {
  const value = JSON.parse(json);
  if (value.error) throw new WeatherError(value.error.code, value.error.message);
  return value as T;
}

async function acquireWeather(
  pyodide: Awaited<ReturnType<typeof initialize>>, request: WeatherRequest,
  target: "local_application" | "wx_application" = "local_application",
  signal?: AbortSignal,
) {
  const transport = weather[request.model];
  if (!transport) throw new WeatherError("WEATHER_PROCESSING_FAILED", weatherProcessingFailed);
  const run = <T>(code: string): T => {
    // Only touch shared Pyodide globals inside synchronous callbacks. WX
    // acquisition and NAV LOG can await independently on the existing worker.
    pyodide.globals.set("weather_model", request.model);
    try { return weatherResult(pyodide.runPython(code) as string); }
    finally { pyodide.globals.delete("weather_model"); }
  };
  if (request.kind === "catalog") {
    await transport.catalog((catalog, isCurrentCatalog) => {
      pyodide.globals.set("weather_catalog", catalog);
      pyodide.globals.set("weather_current", isCurrentCatalog);
      try {
        return run(`${target}.weather_catalog(weather_model, weather_catalog, current=weather_current)`);
      } finally {
        pyodide.globals.delete("weather_catalog");
        pyodide.globals.delete("weather_current");
      }
    }, signal);
  } else if (request.kind === "prepared" && request.asset) {
    const asset = request.asset;
    await transport.prepared(asset, bytes => {
      pyodide.globals.set("weather_bytes", bytes);
      pyodide.globals.set("weather_sha256", asset.sha256);
      try {
        run(`${target}.accept_weather(weather_model, bytes(weather_bytes.to_py()), weather_sha256)`);
      } finally {
        pyodide.globals.delete("weather_bytes");
        pyodide.globals.delete("weather_sha256");
      }
    }, signal);
  } else throw new WeatherError("WEATHER_PROCESSING_FAILED", weatherProcessingFailed);
}

let wxQueue = Promise.resolve();
// Both views share the Pyodide queue, but each view's React effect cancels only its own WX request.
const wxControllers = new Map<number, AbortController>();
function cancelWxProfile(id: number) {
  wxControllers.get(id)?.abort();
}
async function getWxProfile(body: import("./wxForecast").WxForecastInput | import("./wxForecast").WxMoistureInput, id: number): Promise<string> {
  const controller = new AbortController();
  wxControllers.set(id, controller);
  const current = () => !controller.signal.aborted;
  const unavailable = (code: string) => JSON.stringify({ error: { code } });
  const result = wxQueue.then(async () => {
    if (!current()) return unavailable("WX_STALE");
    const pyodide = await (ready ??= initialize());
    if (!current()) return unavailable("WX_STALE");
    if ("moisture" in body) {
      let regions: import("./wxMoisture").WxStationCoverage[] | undefined;
      if (body.model === "MSM") {
        const locate = pyodide.runPython("from autonavlog.weather.wx_moisture import station_coverage_json\nstation_coverage_json");
        try { regions = JSON.parse(locate(JSON.stringify(body.stations))); }
        finally { locate.destroy(); }
      }
      const result = await acquireMoisture(body, weather[body.model], controller.signal, async (bytes, asset, stations, region) => {
        const query = pyodide.runPython("from autonavlog.weather.wx_moisture import prepare_window_json\nprepare_window_json");
        try {
          const sample = query(body.model, body.run, bytes, asset.sha256, JSON.stringify(stations), region ?? null);
          try {
            const values = [];
            for (let start = 0; start < stations.length; start += 4) {
              await new Promise(resolve => setTimeout(resolve, 0));
              controller.signal.throwIfAborted();
              values.push(...JSON.parse(sample(start, start + 4)));
            }
            return values;
          } finally { sample.destroy(); }
        }
        finally { query.destroy(); }
      }, regions);
      return JSON.stringify(result);
    }
    pyodide.runPython("import json\nfrom autonavlog.local import LocalWxProfileApplication\nwx_application = LocalWxProfileApplication()");
    try {
      if ("prefetch" in body) {
        await acquireWeather(pyodide, { model: body.model ?? "MSM", kind: "catalog" },
          "wx_application", controller.signal);
        return JSON.stringify({ prefetched: true });
      }
      return await runWxWeather(() => {
        pyodide.globals.set("wx_input", JSON.stringify(body));
        try {
          return pyodide.runPython("wx_application.query(json.loads(wx_input))") as string;
        } finally {
          pyodide.globals.delete("wx_input");
        }
      }, async request => {
        try {
          await acquireWeather(pyodide, request, "wx_application", controller.signal);
        } catch (error) {
          if (!current()) return;
          if (request.model !== "MSM" || request.kind !== "prepared" || !request.asset ||
              !(error instanceof WeatherError)) throw error;
          pyodide.globals.set("wx_failure", JSON.stringify({
            model: request.model, sha256: request.asset.sha256, code: error.code, message: error.message,
          }));
          try { pyodide.runPython("wx_application.weather_failed(**json.loads(wx_failure))"); }
          finally { pyodide.globals.delete("wx_failure"); }
        }
      }, controller.signal);
    } catch (error) {
      return unavailable(error instanceof WeatherError ? error.code : "WX_UNAVAILABLE");
    } finally {
      pyodide.globals.delete("wx_application");
    }
  });
  wxQueue = result.then(() => undefined, () => undefined);
  return result.finally(() => {
    wxControllers.delete(id);
  });
}

// Serialize mutations while the runtime initializes; Comlink supplies the RPC protocol.
let queue = Promise.resolve();
let activeCalculation: { id: number; controller: AbortController } | undefined;
const workerApi = {
  cancelCalculation(id: number) {
    if (activeCalculation?.id === id) activeCalculation.controller.abort();
  },
  getWxProfile,
  cancelWxProfile,
  request(path: string, body?: unknown, calculationId?: number): Promise<string> {
    const calculation = path === "calculate" && calculationId !== undefined
      ? { id: calculationId, controller: new AbortController() } : undefined;
    if (calculation) activeCalculation = calculation;
    const signal = calculation?.controller.signal;
    const result = queue.then(async () => {
      const pyodide = await (ready ??= initialize());
      signal?.throwIfAborted();
      pyodide.globals.set("local_path", path);
      pyodide.globals.set("local_dispatch_path", path);
      pyodide.globals.set("local_body_json", JSON.stringify(body ?? {}));
      const calculating = path === "calculate" || path === "updateAndRecalculate";
      let percent = 20; // Input save has completed.
      const reportPhase = (phase: LocalCalculationPhase) => {
        if (calculating) self.postMessage({ type: "calculation-phase", phase, percent });
      };
      if (calculating) {
        // Commit the same validated draft before acquisition as the facade does before
        // calculation. The existing Application adapter persists it on failure (#124).
        if (path === "updateAndRecalculate") {
          const updated = pyodide.runPython(`
import json
local_application.dispatch_response("updateProject", json.loads(local_body_json))
`) as string;
          if (JSON.parse(updated).error) return updated;
          pyodide.globals.set("local_dispatch_path", "calculate");
          pyodide.globals.set("local_body_json", "{}");
        }
        const validated = pyodide.runPython(
          'local_application.dispatch_response("validateCalculation", json.loads(local_body_json))',
        ) as string;
        if (JSON.parse(validated).error) return validated;
        pyodide.runPython("local_application.begin_weather()");
        percent = 35;
      }
      try {
        // Replay the same action after each explicitly requested asset. No partial
        // calculation is published, persisted, or counted as another user action.
        for (let attempts = 0; attempts < 128; attempts += 1) {
          reportPhase("calculation");
          const response = pyodide.runPython(`
import json
local_application.dispatch_response(local_dispatch_path, json.loads(local_body_json), error_operation=local_path)
`) as string;
          const request = (JSON.parse(response) as { weather_request?: WeatherRequest }).weather_request;
          if (!request) return response;
          try {
            reportPhase("weather");
            await acquireWeather(pyodide, request, "local_application", signal);
            signal?.throwIfAborted();
            // Replays can request another catalog after a prepared asset.
            percent = Math.max(percent, request.kind === "catalog" ? 50 : 70);
          } catch (error) {
            signal?.throwIfAborted();
            if (request.model !== "MSM" || request.kind !== "prepared" || !request.asset
              || !(error instanceof WeatherError)) throw error;
            // Replay with explicit failure evidence so Python can try another
            // healthy MSM candidate only when the selection policy permits it.
            pyodide.globals.set("weather_failure", JSON.stringify({
              model: request.model, sha256: request.asset.sha256,
              code: error.code, message: error.message,
            }));
            try {
              pyodide.runPython("local_application.weather_failed(**json.loads(weather_failure))");
            } finally { pyodide.globals.delete("weather_failure"); }
          }
        }
        throw new WeatherError("WEATHER_PROCESSING_FAILED", weatherProcessingFailed);
      } catch (error) {
        return JSON.stringify({ error: {
          code: error instanceof WeatherError ? error.code : "WEATHER_PROCESSING_FAILED",
          message: error instanceof WeatherError ? error.message : weatherProcessingFailed,
        } });
      }
    });
    queue = result.then(() => undefined, () => undefined);
    return result.finally(() => { if (activeCalculation === calculation) activeCalculation = undefined; });
  },
};
export type LocalWorker = typeof workerApi;
expose(workerApi);
