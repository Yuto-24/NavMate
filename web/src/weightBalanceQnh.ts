import { roundHalfUp } from "./displayRounding";
import type { AirportOption, Project } from "./types";

type Flight = {
  model: Project["selected_forecast_model"];
  runId: string | null;
  etaUtc: string;
};
type Plan = Pick<Project, "weather_mode" | "selected_forecast_model" | "selected_forecast_run_id"
  | "planned_departure_time_jst" | "departure_airport_id" | "destination_airport_id">;
type Airport = Pick<AirportOption, "id" | "latitudeDeg" | "longitudeDeg">;

export type WbMslpTarget = {
  model: "MSM";
  runId: string;
  airportId: string;
  latitudeDeg: number;
  longitudeDeg: number;
  validTimeUtc: string;
};

export type WbMslpSample = WbMslpTarget & {
  mslpPa: number;
  usedTimesUtc: readonly string[];
  assetSha256: string;
};

type Unavailable = {
  source: "missing" | "inapplicable";
  value: null;
  reason: string;
};

export type WbMslpResult = WbMslpSample | { reason: string } | null;
export type WbMslpReader = (target: WbMslpTarget) => Promise<WbMslpResult>;

function missing(reason: string): Unavailable {
  return { source: "missing", value: null, reason };
}

export function wbMslpTarget(
  project: Plan, flight: Flight | null, end: "departure" | "arrival", airport: Airport | undefined,
): WbMslpTarget | Unavailable {
  if (project.weather_mode === "FTD") return { source: "inapplicable", value: null, reason: "FTD" };
  if (project.selected_forecast_model === "GSM") return { source: "inapplicable", value: null, reason: "GSM" };
  if (!flight || flight.model !== project.selected_forecast_model || flight.runId !== project.selected_forecast_run_id) {
    return missing("NO_CURRENT_FLIGHT");
  }
  if (flight.model !== "MSM" || !flight.runId || !/^\d{14}$/.test(flight.runId)) return missing("NO_MSM_RUN");
  const departure = end === "departure";
  const airportId = departure ? project.departure_airport_id : project.destination_airport_id;
  if (!airport || airport.id !== airportId || !Number.isFinite(airport.latitudeDeg)
      || !Number.isFinite(airport.longitudeDeg)) return missing("INVALID_AIRPORT");
  const time = departure ? project.planned_departure_time_jst : flight.etaUtc;
  const ms = Date.parse(time);
  if (!Number.isFinite(ms) || !/(?:Z|[+-]\d\d:\d\d)$/.test(time)) return missing("INVALID_TIME");
  return {
    model: "MSM", runId: flight.runId, airportId, latitudeDeg: airport.latitudeDeg,
    longitudeDeg: airport.longitudeDeg, validTimeUtc: new Date(ms).toISOString(),
  };
}

export function wbQnhHalfUpCandidate(
  target: WbMslpTarget | Unavailable, sample: WbMslpResult,
) {
  if ("source" in target) return target;
  if (!sample) return missing("MSLP_UNAVAILABLE");
  if ("reason" in sample) return missing(sample.reason);
  if (sample.model !== target.model || sample.runId !== target.runId || sample.airportId !== target.airportId
    || sample.latitudeDeg !== target.latitudeDeg || sample.longitudeDeg !== target.longitudeDeg
    || sample.validTimeUtc !== target.validTimeUtc) return missing("TARGET_MISMATCH");
  const hour = 3_600_000;
  const valid = Date.parse(target.validTimeUtc);
  const before = Math.floor(valid / hour) * hour;
  const times = before === valid ? [before] : [before, before + hour];
  if (sample.usedTimesUtc.length !== times.length
    || !times.every((ms, i) => new Date(ms).toISOString() === sample.usedTimesUtc[i])) {
    return missing("MSLP_TIME_GAP");
  }
  if (!/^[a-f0-9]{64}$/.test(sample.assetSha256)) return missing("NO_SOURCE");
  const paPerHundredth = 33.86389;
  const pa = sample.mslpPa;
  if (!Number.isFinite(pa) || pa < paPerHundredth / 2 || pa >= 10000 * paPerHundredth) {
    return missing("INVALID_MSLP");
  }
  const hundredths = Math.round(roundHalfUp(pa, paPerHundredth) / paPerHundredth);
  if (hundredths > 9999) return missing("INVALID_MSLP");
  return { source: "mslp-estimate" as const, value: hundredths / 100, hundredths, sample };
}
