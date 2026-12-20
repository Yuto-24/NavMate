import type { WxForecastResult, WxMoistureResult, WxStation } from "./wxForecast";

type Forecast = Exclude<WxForecastResult, { error: unknown } | { prefetched: true }>;
export const wxDewPointPreviewEnabled = import.meta.env?.VITE_WX_RH_PREVIEW === "1";
export const wxDewPointBoundary = 3;
export const wxTemperatureBoundary = 5;
export const wxPreviewCeiling = 10500;
const bands = [0, 1, 2, wxDewPointBoundary, 4, 6, 9, 12, 16, Infinity];

interface Level { height_ft_msl: number | null; spread_c: number | null; temperature_c?: number | null }
interface Station { levels: Level[] }
interface Point { station: number; altitude: number; spread: number }
interface Band { points: Point[]; opacity: number; interpolated: boolean }
type Segment = [Point, Point];
interface Field { stationCount: number; coverage: Point[][]; shading: Band[]; contour: Segment[]; temperatureContour: Segment[]; estimatedEdges: Segment[] }
interface SurfaceStation {
  latitude: number; longitude: number; height_ft_msl: number;
  hourly: [number, number, number][];
  pressure?: [number | null, number | null, number | null][][];
}
interface SurfaceReplay { model: string; run: string; start: string; levels: number[]; stations: SurfaceStation[] }
interface BaseAnchor { level: Level; first: number }
interface BaseLayer { anchors: (BaseAnchor | null)[] }
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function intersection(a: Point, b: Point, spread: number): Point {
  const t = (spread - a.spread) / (b.spread - a.spread);
  return { spread, station: a.station + t * (b.station - a.station),
    altitude: a.altitude + t * (b.altitude - a.altitude) };
}

function clip(points: Point[], spread: number, keepAbove: boolean): Point[] {
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length]!;
    const inside = (v: number) => keepAbove ? v >= spread : v < spread;
    return [...(inside(p.spread) ? [p] : []),
      ...(inside(p.spread) !== inside(q.spread) ? [intersection(p, q, spread)] : [])];
  });
}

function triangles(stations: Station[], value: (level: Level) => number | null | undefined): Point[][] {
  const points = stations.map(({ levels }, station) => levels.map(level => {
    const sample = level && value(level);
    return finite(level?.height_ft_msl) && finite(sample)
      ? { station, altitude: level.height_ft_msl, spread: sample } : null;
  }));
  const result: Point[][] = [];
  points.slice(1).forEach((right, i) => {
    const left = points[i]!;
    for (let j = 1; j < right.length; j++) {
      const a = left[j - 1], b = right[j - 1], c = right[j], d = left[j];
      // Do not extrapolate, span a missing level, or connect through the model surface.
      if (!a || !b || !c || !d || a.altitude >= d.altitude || b.altitude >= c.altitude) continue;
      result.push([a, b, c], [a, c, d]);
    }
  });
  return result;
}

function contourAt(cells: Point[][], threshold: number): Segment[] {
  const segments: Segment[] = [];
  for (const triangle of cells) {
    const cuts = triangle.flatMap((p, index) => {
      const q = triangle[(index + 1) % triangle.length]!;
      return (p.spread < threshold) !== (q.spread < threshold)
        ? [intersection(p, q, threshold)] : [];
    });
    const [start, end] = cuts;
    if (start && end && (start.station !== end.station || start.altitude !== end.altitude)) segments.push([start, end]);
  }
  return segments;
}

function joinedBase(stations: Station[], base: BaseLayer | undefined,
  value: (l: Level) => number | null | undefined) {
  const cells: Point[][] = [], edges: Segment[] = [];
  const point = (station: number, l: Level): Point | null => {
    const v = value(l);
    return finite(v) && finite(l.height_ft_msl) ? { station, altitude: l.height_ft_msl, spread: v } : null;
  };
  const column = (i: number, from: BaseAnchor, through: number) => {
    const levels = [from.level, ...stations[i]!.levels.slice(from.first, through + 1)];
    const points: Point[] = [];
    for (const l of levels) {
      const p = point(i, l);
      if (!p || (points.length && p.altitude <= points.at(-1)!.altitude)) return null;
      points.push(p);
    }
    return points;
  };
  base?.anchors.slice(1).forEach((right, i) => {
    const left = base.anchors[i];
    if (!left || !right) return;
    const shared = Math.max(left.first, right.first);
    const a = column(i, left, shared), b = column(i + 1, right, shared);
    if (!a || !b) return;
    const aTop = a.at(-1)!, bTop = b.at(-1)!;
    // A shared top edge meets the regular pressure mesh exactly. Retain
    // all lower valid vertices instead of replacing them with a synthetic value.
    for (let j = 1; j < a.length; j++) cells.push([b[0]!, a[j - 1]!, a[j]!]);
    for (let j = 1; j < b.length; j++) cells.push([aTop, b[j - 1]!, b[j]!]);
    edges.push([aTop, bTop]);
  });
  return { cells, edges };
}

export function wxDewPointField(stations: Station[], base?: BaseLayer): Field {
  const dew = (level: Level) => level.spread_c !== null && level.spread_c >= 0 ? level.spread_c : null;
  const aloftCells = triangles(stations, dew);
  const { cells: baseCells, edges: estimatedEdges } = joinedBase(stations, base, dew);
  const dewCells = [...aloftCells, ...baseCells];
  const shading: Band[] = [];
  dewCells.forEach((triangle, cell) => {
    bands.slice(1).forEach((upper, index) => {
      const polygon = clip(clip(triangle, bands[index]!, true), upper, false);
      if (polygon.length >= 3) shading.push({ points: polygon, opacity: [0.52, 0.47, 0.42, 0.36, 0.29, 0.22, 0.15, 0.10, 0.06][index]!, interpolated: cell >= aloftCells.length });
    });
  });
  const temp = (level: Level) => level.temperature_c;
  return {
    stationCount: stations.length, coverage: dewCells, shading, estimatedEdges,
    contour: contourAt(dewCells, wxDewPointBoundary),
    temperatureContour: contourAt([...triangles(stations, temp), ...joinedBase(stations, base, temp).cells], wxTemperatureBoundary),
  };
}



export function moistureField(result: WxMoistureResult) {
  return wxDewPointField(result.stations.map(station => ({ levels: station.levels.map(level => {
    const t = level.temperature_k === null ? null : level.temperature_k - 273.15;
    return {
      height_ft_msl: level.height_gpm === null ? null : level.height_gpm / 0.3048,
      temperature_c: t,
      spread_c: t === null || level.rh === null ? null : surfaceDepression(t, level.rh),
    };
  }) })));
}

function surfaceDepression(t: number, rh: number): number | null {
  if (!finite(t) || t < -40 || t > 60 || !finite(rh) || rh <= 0 || rh > 100) return null;
  const ice = Math.min(1, Math.max(0, -t / 15));
  const esWater = 6.1094 * Math.exp(17.625 * t / (243.04 + t));
  const esIce = 6.1121 * Math.exp(22.587 * t / (273.86 + t));
  const g = Math.log(rh / 100 * ((1 - ice) * esWater + ice * esIce) / 6.1094);
  return Math.max(0, t - 243.04 * g / (17.625 - g));
}

function surfaceLayer(data: SurfaceReplay, forecast: Forecast, stations: Station[]): BaseLayer | undefined {
  if (data.model !== forecast.model || data.run !== forecast.run || !Array.isArray(data.stations) ||
      data.stations.length !== stations.length || !Array.isArray(data.levels)) return undefined;
  const start = Date.parse(data.start);
  return { anchors: stations.map(({ levels }, i) => {
    const src = data.stations[i], station = forecast.stations[i];
    if (!src || !station || !finite(src.height_ft_msl) || !Array.isArray(src.hourly) ||
        !finite(src.latitude) || !finite(src.longitude) ||
        Math.abs(station.latitude - src.latitude) >= 1e-7 ||
        Math.abs(station.longitude - src.longitude) >= 1e-7 ||
        data.levels.length !== levels.length) return null;
    const hour = (Date.parse(station.time) - start) / 3_600_000;
    const from = src.hourly[Math.floor(hour)], to = src.hourly[Math.ceil(hour)];
    if (!from || !to || from.length !== 3 || to.length !== 3 || !from.every(finite) || !to.every(finite)) {
      return null;
    }
    const mix = (j: 0 | 1 | 2) => from[j] + (to[j] - from[j]) * (hour - Math.floor(hour));
    const temperature_c = mix(0) - 273.15;
    const sp = mix(2);
    // Skip buried levels only. Never bridge a missing, valid atmospheric level.
    const at = data.levels.findIndex(pressure => finite(pressure) && pressure * 100 <= sp);
    const top = levels[at];
    const spread_c = surfaceDepression(temperature_c, mix(1));
    if (spread_c === null || !finite(top?.height_ft_msl) || top.height_ft_msl <= src.height_ft_msl ||
        !finite(top.spread_c)) return null;
    return { level: { height_ft_msl: src.height_ft_msl, spread_c, temperature_c }, first: at };
  }) };
}

function densePressure(data: SurfaceReplay, forecast: Forecast): Station[] | null {
  if (data.model !== forecast.model || data.run !== forecast.run || !Array.isArray(data.stations) ||
      !Array.isArray(data.levels) || data.stations.length !== forecast.stations.length) return null;
  const start = Date.parse(data.start);
  const results: Station[] = [];
  for (const [i, station] of forecast.stations.entries()) {
    const src = data.stations[i];
    if (!src || Math.abs(station.latitude - src.latitude) >= 1e-7 ||
        Math.abs(station.longitude - src.longitude) >= 1e-7) return null;
    const hour = (Date.parse(station.time) - start) / 3_600_000;
    const fromHour = src.hourly?.[Math.floor(hour)], toHour = src.hourly?.[Math.ceil(hour)];
    const fracH = hour - Math.floor(hour);
    const from = src.pressure?.[Math.floor(hour / 3)], to = src.pressure?.[Math.ceil(hour / 3)];
    const frac = hour / 3 - Math.floor(hour / 3);
    if (!fromHour || !toHour || !from || !to || !finite(fromHour[2]) || !finite(toHour[2])) return null;
    const sp = fromHour[2] + (toHour[2] - fromHour[2]) * fracH;
    results.push({ levels: data.levels.map((p, j) => {
      const mix = (k: 0 | 1 | 2) => {
        const a = from[j]?.[k], b = to[j]?.[k];
        return finite(a) && finite(b) ? a + (b - a) * frac : null;
      };
      const h = mix(0), rh = mix(1), t = mix(2);
      const temperature_c = t === null || p * 100 > sp ? null : t - 273.15;
      return { height_ft_msl: h === null ? null : h / 0.3048, temperature_c,
        spread_c: temperature_c === null || rh === null ? null : surfaceDepression(temperature_c, rh) };
    }) });
  }
  return results;
}

export async function fetchWxDewPointPreview(forecast: Forecast, signal: AbortSignal, denseStations?: WxStation[]): Promise<Field | null> {
  if (!wxDewPointPreviewEnabled || forecast.model !== "MSM") return null;
  if (denseStations?.length) {
    const dense = await fetch("/wx-dense-replay.json", { signal }).then(res => res.ok
      ? res.json() as Promise<SurfaceReplay> : null).catch(() => null);
    const denseForecast = { ...forecast, stations: denseStations };
    const stations = dense ? densePressure(dense, denseForecast) : null;
    if (dense && stations) return wxDewPointField(stations, surfaceLayer(dense, denseForecast, stations));
  }
  const response = await fetch("/_wx-preview/dew-point", {
    method: "POST", signal, cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: forecast.model, run: forecast.run, stations: forecast.stations }),
  });
  if (!response.ok) return null;
  const data = await response.json() as { model: unknown; run: unknown; stations: Station[] };
  if (data.model !== forecast.model || data.run !== forecast.run ||
      !Array.isArray(data.stations) || data.stations.length !== forecast.stations.length ||
      data.stations.some(s => !Array.isArray(s?.levels))) return null;
  const surface = await fetch("/wx-surface-replay.json", { signal }).then(res => res.ok
    ? res.json() as Promise<SurfaceReplay> : null).catch(() => null);
  return wxDewPointField(data.stations, surface ? surfaceLayer(surface, forecast, data.stations) : undefined);
}
