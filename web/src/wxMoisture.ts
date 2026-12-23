import { LocalWeatherTransport, WeatherError, type PreparedAsset } from "./localWeather";
import type { WxMoistureInput, WxMoistureResult, WxMoistureStation, WxStation } from "./wxForecast";

export interface WxStationCoverage { region: number | null; legacy: boolean }

interface WindowIndex { schema_version: number; model: string; asset: PreparedAsset; start: string; end: string; region?: number }

export async function acquireMoisture(
  input: WxMoistureInput, transport: LocalWeatherTransport, signal: AbortSignal,
  sample: (bytes: Uint8Array, asset: PreparedAsset, stations: WxStation[], region?: number) => Promise<WxMoistureStation[]>,
  regions?: WxStationCoverage[],
): Promise<WxMoistureResult> {
  if (!/^\d{14}$/.test(input.run) || input.stations.length > 160 ||
      (regions !== undefined && regions.length !== input.stations.length)) throw new Error("Invalid WX request");
  const initial = Date.parse(input.run.replace(/^(....)(..)(..)(..)(..)(..)$/, "$1-$2-$3T$4:$5:$6Z"));
  const windows = new Map<number, Map<number | undefined, number[]>>();
  const result: WxMoistureResult = { model: input.model, run: input.run,
    stations: input.stations.map(() => ({ levels: [] })), sources: [], errors: [] };
  for (const [index, station] of input.stations.entries()) {
    const first = Math.floor((Date.parse(station.time) - initial) / (12 * 3600000)) * 12;
    const region = regions?.[index]?.region;
    if (!Number.isFinite(first) || first < 0 || first > 264 || region === null) {
      result.errors.push("WX_OUTSIDE_COVERAGE");
      continue;
    }
    if (!windows.has(first)) windows.set(first, new Map());
    const groups = windows.get(first)!;
    if (!groups.has(region)) groups.set(region, []);
    groups.get(region)!.push(index);
  }
  async function acquire(first: number, indices: number[], region?: number) {
    signal.throwIfAborted();
    const window = transport.moistureWindow(input.run, first, region);
    const index = await window.catalog(text => {
      const value: WindowIndex = JSON.parse(text);
      if (value?.schema_version !== 1 || value.model !== input.model || value.asset?.run !== input.run ||
          (value.region ?? undefined) !== region ||
          !Number.isFinite(Date.parse(value.start)) || !Number.isFinite(Date.parse(value.end)) ||
          Date.parse(value.start) < initial + first * 3600000 ||
          Date.parse(value.end) > initial + (first + 12) * 3600000 ||
          Date.parse(value.start) > Date.parse(value.end) || !/^[0-9a-f]{64}$/.test(value.asset.sha256) ||
          value.asset.file !== `${value.asset.sha256}.npz` || !Number.isSafeInteger(value.asset.bytes) ||
          value.asset.bytes <= 0 || value.asset.bytes > 25 * 1024**2) {
        throw new WeatherError("WEATHER_CATALOG_INVALID", "Invalid WX window");
      }
      return value;
    }, signal);
    const covered = indices.filter(i => {
      const time = Date.parse(input.stations[i]!.time);
      return Date.parse(index.start) <= time && time <= Date.parse(index.end);
    });
    if (covered.length !== indices.length) result.errors.push("WEATHER_PREPARED_UNAVAILABLE");
    if (!covered.length) return;
    await window.prepared(index.asset, async bytes => {
      const values = await sample(bytes, index.asset, covered.map(i => input.stations[i]!), region);
      if (values.length !== covered.length) throw new Error("Invalid WX station count");
      covered.forEach((i, j) => {
        const value = values[j]!;
        if (input.model === "MSM" && region === undefined && !value.levels.length) {
          result.errors.push("WX_OUTSIDE_COVERAGE");
        }
        result.stations[i] = value;
      });
    }, signal);
    if (!result.sources.includes(index.asset.sha256)) result.sources.push(index.asset.sha256);
  }
  const report = (error: unknown) => {
    signal.throwIfAborted();
    result.errors.push(error instanceof WeatherError ? error.code : "WEATHER_PROCESSING_FAILED");
  };
  for (const [first, groups] of windows) {
    const fallback: number[] = [];
    for (const [region, indices] of groups) {
      try { await acquire(first, indices, region); }
      catch (error) {
        signal.throwIfAborted();
        // A retained Run may predate regional WX. Its original optional file
        // can still supply covered stations, without changing the wind Run.
        if (region !== undefined && error instanceof WeatherError && error.code === "WEATHER_DISCOVERY_FAILED") {
          for (const i of indices) {
            if (regions?.[i]?.legacy) fallback.push(i);
            else report(error);
          }
        } else report(error);
      }
    }
    if (fallback.length) {
      try { await acquire(first, fallback); } catch (error) { report(error); }
    }
  }
  return result;
}
