import geographiclib from "geographiclib-geodesic";
import { patternAltitudeFtMsl, validDepartureTimeJst, validFlightDate } from "./forms";
import type {
  AltitudeGuidance, CalculationOutcome, CheckPointProjection, FtdWeatherSettings, ManualWind, Project, VerticalProfile,
} from "./types";

export const wxPreviewGroundSpeedKt = 150;
const metersPerNm = 1852;
// Wire limit of WxForecastInput.wind_stations in application/wx_profile.py.
const maxWindStations = 128;

export interface WxProfilePoint {
  distanceNm: number;
  altitudeFtMsl: number;
  elapsedSeconds: number;
}
export interface WxWaypoint { label: string; distanceNm: number }
interface WxProfileBase {
  distanceNm: number;
  elapsedSeconds: number;
  departureMs: number | null;
  lines: WxProfilePoint[][];
  waypoints: WxWaypoint[];
}
export type WxRouteProfile =
  | (WxProfileBase & { kind: "preview" })
  | (WxProfileBase & {
      kind: "calculated";
      forecast: { model: "MSM" | "GSM"; runId: string } | null;
      markers: { kind: "RCA" | "EOC"; point: WxProfilePoint }[];
    });

function previewDeparture(flightDate: string, departureTimeJst: string): number | null {
  if (!validFlightDate(flightDate) || !validDepartureTimeJst(departureTimeJst)) return null;
  return Date.parse(`${flightDate}T${departureTimeJst}:00+09:00`);
}

interface PreviewInputs {
  project: Pick<Project, "route_nodes" | "sections">;
  checkPoints?: WxWaypoint[];
  guidance: AltitudeGuidance["sections"];
  altitudeInputs: Readonly<Record<string, string>>;
  flightDate: string;
  departureTimeJst: string;
}

export function previewWxRouteProfile({
  project, guidance, altitudeInputs, flightDate, departureTimeJst, checkPoints = [],
}: PreviewInputs): WxRouteProfile | null {
  const nodes = [...project.route_nodes].sort((a, b) => a.sequence - b.sequence);
  if (nodes.length < 2) return null;
  const sectionsByFrom = new Map(project.sections.map(section => [section.from_node_id, section]));
  const guidanceBySection = new Map(guidance.map(item => [item.sectionId, item]));
  const lines: WxProfilePoint[][] = [];
  const waypoints: WxWaypoint[] = [{ label: nodes[0]!.name, distanceNm: 0 }];
  let distanceNm = 0;
  const point = (distance: number, altitude: number): WxProfilePoint => ({
    distanceNm: distance, altitudeFtMsl: altitude, elapsedSeconds: distance * 3600 / wxPreviewGroundSpeedKt,
  });
  for (let i = 1; i < nodes.length; i++) {
    const from = nodes[i - 1]!;
    const to = nodes[i]!;
    const meters = geographiclib.Geodesic.WGS84.Inverse(
      from.latitude_deg, from.longitude_deg, to.latitude_deg, to.longitude_deg,
    ).s12;
    if (meters === undefined || !Number.isFinite(meters)) return null;
    const nextDistance = distanceNm + meters / metersPerNm;
    const section = sectionsByFrom.get(from.id);
    if (section?.to_node_id === to.id && nextDistance > distanceNm) {
      const fixed = guidanceBySection.get(section.id);
      // These fixed inputs are boundary constraints, not horizontal levels for the whole Leg.
      const boundaryOnly = fixed?.inputMode === "RJFM_DEPARTURE_TO_UMK_FIXED" ||
        fixed?.inputMode === "RJFM_PARENT_CONTAINS_UMK_FIXED" ||
        fixed?.inputMode === "RJFM_INBOUND_UMK_TO_ARITA_FIXED";
      const displayed = fixed && fixed.inputMode !== "EDITABLE"
          ? String(fixed.fixedAltitudeFtMsl ?? section.planned_altitude_ft_msl)
          : altitudeInputs[section.id] ?? String(section.planned_altitude_ft_msl);
      const altitude = boundaryOnly ? null : patternAltitudeFtMsl(displayed);
      if (altitude !== null) {
        // Each horizontal segment is the entered planning value, not the
        // calculated trajectory or a fabricated climb/descent boundary.
        lines.push(section.phase === "VISUAL_ARRIVAL"
          ? [point(distanceNm, altitude)] // VREP input is a crossing altitude, not an arrival trajectory.
          : [point(distanceNm, altitude), point(nextDistance, altitude)]);
      }
    }
    distanceNm = nextDistance;
    waypoints.push({ label: to.name, distanceNm });
  }
  if (!(distanceNm > 0)) return null;
  return {
    kind: "preview", distanceNm, elapsedSeconds: distanceNm * 3600 / wxPreviewGroundSpeedKt,
    departureMs: previewDeparture(flightDate, departureTimeJst), lines,
    waypoints: [...waypoints, ...checkPoints.filter(p => p.distanceNm > 0 && p.distanceNm < distanceNm)]
      .sort((a, b) => a.distanceNm - b.distanceNm),
  };
}

export function calculatedWxRouteProfile(
  profile: VerticalProfile,
  outcome: Pick<CalculationOutcome, "selected_forecast_model" | "selected_forecast_run_id"> &
    Partial<Pick<CalculationOutcome, "sections">>,
  weatherMode: Project["weather_mode"],
  routeNodes: Project["route_nodes"] = [],
): WxRouteProfile | null {
  const point = (value: VerticalProfile["segments"][number]["points"][number]): WxProfilePoint => ({
    altitudeFtMsl: value.altitude_ft_msl, distanceNm: value.distance_nm, elapsedSeconds: value.elapsed_seconds,
  });
  const lines = profile.segments.map(segment => segment.points.map(point));
  const last = lines.at(-1)?.at(-1);
  const departureMs = Date.parse(profile.departure_time);
  const { selected_forecast_model: model, selected_forecast_run_id: runId } = outcome;
  if (!last || !(last.distanceNm > 0) || !Number.isFinite(departureMs) ||
      (weatherMode === "FORECAST" && (!model || !runId))) return null;
  const markers = profile.markers.flatMap<{ kind: "RCA" | "EOC"; point: WxProfilePoint }>(marker => {
    const kind = marker.kind;
    return kind === "RCA" || kind === "EOC" ? [{ kind, point: point(marker.point) }] : [];
  });
  // Use only distances of route nodes that the calculation actually visited.
  const names = new Map(routeNodes.map(node => [node.id, node.name]));
  const byId = new Map<string, WxWaypoint>();
  let previous: number | null = 0;
  for (const zone of outcome.sections ?? []) {
    const end = zone.cumulative_distance_nm.adopted_source === "MANUAL"
      ? zone.cumulative_distance_nm.manual_override : zone.cumulative_distance_nm.automatic_value;
    for (const [id, distance] of [[zone.from_node_id, previous], [zone.to_node_id, end]] as const) {
      const label = id && names.get(id);
      if (id && label && distance !== null && Number.isFinite(distance) &&
          distance >= 0 && distance <= last.distanceNm && !byId.has(id)) {
        byId.set(id, { label, distanceNm: distance });
      }
    }
    previous = end;
  }
  const checkpoints = profile.markers.filter(marker => marker.kind === "CHECK_POINT")
    .map(marker => ({ label: marker.name, distanceNm: marker.point.distance_nm }));
  const waypoints = [...byId.values(), ...checkpoints].sort((a, b) => a.distanceNm - b.distanceNm);
  return {
    kind: "calculated", distanceNm: last.distanceNm, elapsedSeconds: last.elapsedSeconds, departureMs, lines, waypoints,
    forecast: weatherMode === "FORECAST" && model && runId ? { model, runId } : null, markers,
  };
}

export function wxPlanningCheckPoints(project: Project, projections: CheckPointProjection[]): WxWaypoint[] {
  const names = new Map(project.visual_references.map(item => [item.id, item.name]));
  return projections.flatMap(point => {
    const label = names.get(point.checkpoint_id);
    return label ? [{ label, distanceNm: point.cumulative_distance_nm }] : [];
  });
}

export function wxWindMidpoints(profile: WxRouteProfile, centersOnly = false): number[] {
  const edges = [0, ...profile.waypoints.map(point => point.distanceNm)
    .filter(distance => distance > 0 && distance < profile.distanceNm), profile.distanceNm]
    .sort((a, b) => a - b);
  const intervals = edges.slice(1).flatMap((end, index) => {
    const start = edges[index]!;
    const length = end - start;
    return length > 1e-6 ? [{ start, length, pairs: Math.floor(length / 40) }] : [];
  });
  if (intervals.length > maxWindStations) {
    // Even the centers exceed the request limit. Cover the route from first to last interval.
    return Array.from({ length: maxWindStations }, (_, index) => {
      const interval = intervals[Math.round(index * (intervals.length - 1) / (maxWindStations - 1))]!;
      return interval.start + interval.length / 2;
    });
  }
  const totalPairs = intervals.reduce((sum, interval) => sum + interval.pairs, 0);
  const pairBudget = Math.floor((maxWindStations - intervals.length) / 2);
  const fraction = centersOnly ? 0 : Math.min(1, pairBudget / Math.max(1, totalPairs));
  let requestedPairs = 0;
  return intervals.flatMap(({ start, length, pairs }) => {
    const prior = Math.round(requestedPairs * fraction);
    requestedPairs += pairs;
    // Allocate extra stations in pairs so each interval retains its center.
    const slices = 1 + 2 * (Math.round(requestedPairs * fraction) - prior);
    return Array.from({ length: slices }, (_, j) => start + length * (j + 0.5) / slices);
  });
}

export function wxElapsedSecondsAtDistance(profile: WxRouteProfile, distanceNm: number): number | null {
  if (profile.kind === "preview") return distanceNm * 3600 / wxPreviewGroundSpeedKt;
  if (distanceNm === profile.distanceNm) return profile.elapsedSeconds;
  for (const line of profile.lines) {
    for (let i = 1; i < line.length; i++) {
      const start = line[i - 1]!, end = line[i]!;
      if (distanceNm < start.distanceNm || distanceNm > end.distanceNm) continue;
      const span = end.distanceNm - start.distanceNm;
      if (span === 0) return start.elapsedSeconds;
      const fraction = (distanceNm - start.distanceNm) / span;
      return start.elapsedSeconds + fraction * (end.elapsedSeconds - start.elapsedSeconds);
    }
  }
  return null; // Do not fill gaps in the canonical profile.
}

/** Display-only parity with autonavlog.weather.ftd_provider.interpolate_ftd_wind.
 *  Avoid a worker/provider call while editing; no forecast or solver input changes.
 */
export function wxFtdWindAtAltitude(
  settings: FtdWeatherSettings, altitudeFtMsl: number,
): { directionFrom: number | null; speedKt: number } {
  const vector = ({ direction_deg_from, speed_kt }: ManualWind) => {
    const angle = direction_deg_from * Math.PI / 180;
    return [-speed_kt * Math.sin(angle), -speed_kt * Math.cos(angle)] as const;
  };
  const [surfaceU, surfaceV] = vector(settings.surface_wind);
  const [upperU, upperV] = vector(settings.wind_at_5000_ft);
  const fraction = Math.min(1, Math.max(0, altitudeFtMsl / 5000));
  const u = surfaceU + (upperU - surfaceU) * fraction;
  const v = surfaceV + (upperV - surfaceV) * fraction;
  const speedKt = Math.hypot(u, v);
  return { directionFrom: speedKt > 1e-9 ? (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 : null, speedKt };
}
