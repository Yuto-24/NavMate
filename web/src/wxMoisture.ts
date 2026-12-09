import { LocalWeatherTransport, WeatherError, type PreparedAsset } from "./localWeather";
import type { WxMoistureInput, WxMoistureResult, WxMoistureStation, WxStation } from "./wxForecast";

interface WindowIndex { schema_version: number; model: string; asset: PreparedAsset; start: string; end: string }

export async function acquireMoisture(
  input: WxMoistureInput, transport: LocalWeatherTransport, signal: AbortSignal,
  sample: (bytes: Uint8Array, asset: PreparedAsset, stations: WxStation[]) => Promise<WxMoistureStation[]>,
): Promise<WxMoistureResult> {
  if (!/^\d{14}$/.test(input.run) || input.stations.length > 160) throw new Error("Invalid WX request");
  const initial = Date.parse(input.run.replace(/^(....)(..)(..)(..)(..)(..)$/, "$1-$2-$3T$4:$5:$6Z"));
  const windows = new Map<number, number[]>();
  const result: WxMoistureResult = { model: input.model, run: input.run,
    stations: input.stations.map(() => ({ levels: [] })), sources: [], errors: [] };
  for (const [index, station] of input.stations.entries()) {
    const first = Math.floor((Date.parse(station.time) - initial) / (12 * 3600000)) * 12;
    if (!Number.isFinite(first) || first < 0 || first > 264) {
      result.errors.push("WX_OUTSIDE_COVERAGE");
      continue;
    }
    if (!windows.has(first)) windows.set(first, []);
    windows.get(first)!.push(index);
  }
  for (const [first, indices] of windows) {
    signal.throwIfAborted();
    const window = transport.moistureWindow(input.run, first);
    try {
      const index = await window.catalog(text => {
        const value: WindowIndex = JSON.parse(text);
        if (value?.schema_version !== 1 || value.model !== input.model || value.asset?.run !== input.run ||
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
      if (!covered.length) continue;
      await window.prepared(index.asset, async bytes => {
        const values = await sample(bytes, index.asset, covered.map(i => input.stations[i]!));
        if (values.length !== covered.length) throw new Error("Invalid WX station count");
        covered.forEach((i, j) => { result.stations[i] = values[j]!; });
      }, signal);
      result.sources.push(index.asset.sha256);
    } catch (error) {
      signal.throwIfAborted();
      result.errors.push(error instanceof WeatherError ? error.code : "WEATHER_PROCESSING_FAILED");
    }
  }
  return result;
}
