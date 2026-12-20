import geographiclib from "geographiclib-geodesic";
import { validDepartureTimeJst, validFlightDate } from "./forms";
import { wxPreviewGroundSpeedKt } from "./wxRouteProfile";
import type { ProfilePoint, Project, VerticalProfile } from "./types";

type Model = "MSM" | "GSM";
export interface WxStation { latitude: number; longitude: number; time: string }
export interface WxForecastQuery { stations: WxStation[]; wind_stations?: WxStation[]; model: Model | null; run: string | null }
export type WxForecastInput = WxForecastQuery | { prefetch: true; model: Model | null };
export interface WxMoistureInput {
  moisture: true;
  model: Model;
  run: string;
  stations: WxStation[];
}
export interface WxMoistureStation {
  levels: { height_gpm: number | null; temperature_k: number | null; rh: number | null; reason: string | null }[];
}
export interface WxMoistureResult {
  model: Model; run: string;
  stations: WxMoistureStation[];
  sources: string[];
  errors: string[];
}
export interface WxWindCell {
  station: number;
  altitude_ft_msl: number;
  direction_from: number | null;
  speed_kt: number | null;
  reason: string | null;
}
export type WxForecastResult = {
  model: Model;
  run: string;
  payload_sha256: string;
  source: "jma-gpv-weather";
  stations: WxStation[];
  wind: WxWindCell[];
} | { error: { code: string } } | { prefetched: true };

type RoutePoint = Pick<ProfilePoint, "latitude_deg" | "longitude_deg" | "distance_nm" | "elapsed_seconds">;
const stationCount = 7;
const metresPerNm = 1852;

export function wxForecastInput(
  project: Pick<Project, "route_nodes" | "selected_forecast_model" | "selected_forecast_run_id" |
    "weather_mode" | "flight_date" | "planned_departure_time_jst">,
  date: string, etd: string, calculated?: { profile: VerticalProfile; model: Model; run: string },
  windDistances?: number[],
  moistureSpacingNm?: number,
): WxForecastQuery | null {
  if (!calculated && (!validFlightDate(date) || !validDepartureTimeJst(etd))) return null;
  const geodesic = geographiclib.Geodesic.WGS84;
  const legs: { start: RoutePoint; end: RoutePoint; inverse?: ReturnType<typeof geodesic.Inverse> }[] = [];
  const departureMs = Date.parse(calculated?.profile.departure_time ?? `${date}T${etd}:00+09:00`);
  if (!Number.isFinite(departureMs)) return null;
  if (calculated) {
    for (const segment of calculated.profile.segments) {
      for (let i = 1; i < segment.points.length; i++) {
        legs.push({ start: segment.points[i - 1]!, end: segment.points[i]! });
      }
    }
  } else {
    const nodes = [...project.route_nodes].sort((a, b) => a.sequence - b.sequence);
    let distance = 0;
    for (let i = 1; i < nodes.length; i++) {
      const first = nodes[i - 1]!, second = nodes[i]!;
      const inverse = geodesic.Inverse(first.latitude_deg, first.longitude_deg, second.latitude_deg, second.longitude_deg);
      if (!Number.isFinite(inverse.s12)) return null;
      const start = { ...first, distance_nm: distance, elapsed_seconds: distance * 3600 / wxPreviewGroundSpeedKt };
      distance += inverse.s12! / metresPerNm;
      const end = { ...second, distance_nm: distance, elapsed_seconds: distance * 3600 / wxPreviewGroundSpeedKt };
      if (end.distance_nm > start.distance_nm) legs.push({ start, end, inverse });
    }
  }
  if (!legs.length) return null;
  const length = legs.at(-1)!.end.distance_nm;
  const stationAt = (distance: number): WxStation | null => {
    const leg = legs.find(({ start, end }) => start.distance_nm <= distance &&
      end.distance_nm >= distance && end.distance_nm > start.distance_nm);
    if (!leg) return null;
    const { start, end } = leg;
    const fraction = (distance - start.distance_nm) / (end.distance_nm - start.distance_nm);
    const inverse = leg.inverse ??= geodesic.Inverse(start.latitude_deg, start.longitude_deg, end.latitude_deg, end.longitude_deg);
    const location = geodesic.Direct(start.latitude_deg, start.longitude_deg, inverse.azi1!, inverse.s12! * fraction);
    if (!Number.isFinite(location.lat2) || !Number.isFinite(location.lon2)) return null;
    const elapsed = start.elapsed_seconds + (end.elapsed_seconds - start.elapsed_seconds) * fraction;
    return { latitude: location.lat2!, longitude: location.lon2!, time: new Date(departureMs + elapsed * 1000).toISOString() };
  };
  const sampleCount = moistureSpacingNm && moistureSpacingNm > 0
    ? Math.max(2, Math.min(160, Math.ceil(length / moistureSpacingNm) + 1)) : stationCount;
  const stations = Array.from({ length: sampleCount }, (_, i) =>
    stationAt(i === sampleCount - 1 ? length : length * i / (sampleCount - 1)));
  const windStations = windDistances?.map(stationAt);
  if (stations.some(station => station === null) || windStations?.some(station => station === null)) return null;
  // Match the facade's invalidation rule immediately, even while DATE/ETD/mode
  // edits are still in the form rather than persisted in the working Project.
  const keepPin = project.weather_mode === "FORECAST" && project.flight_date === date &&
    Date.parse(project.planned_departure_time_jst) === departureMs;
  return {
    stations: stations as WxStation[], ...(windStations ? { wind_stations: windStations as WxStation[] } : {}),
    model: calculated?.model ?? (keepPin ? project.selected_forecast_model : null),
    run: calculated?.run ?? (keepPin ? project.selected_forecast_run_id : null),
  };
}
