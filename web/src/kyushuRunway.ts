import type { Project } from "./types";

export type KyushuForecast = {
  date_jst: string;
  forecasts: readonly {
    airport: string;
    time: string;
    model_run_utc: string;
    rwy: string;
    wind: string;
    wind_source?: string;
    wind_issue_time?: string;
    wind_valid_from?: string;
    wind_valid_to?: string;
  }[];
};

const directions: Record<string, readonly string[]> = {
  RJFM: ["09", "27"], RJFK: ["16", "34"], RJFU: ["14", "32"], RJFT: ["07", "25"],
  RJFG: ["13", "31"], RJFO: ["01", "19"], RJFS: ["11", "29"],
};

function utc(value: string | undefined) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|\+00:00)$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN;
}

export function kyushuRunway(snapshot: KyushuForecast | undefined, airport: string | undefined,
  project: Project, target: string) {
  if (!snapshot || !Array.isArray(snapshot.forecasts) || !airport || !Object.hasOwn(directions, airport)
    || project.weather_mode !== "FORECAST" || project.selected_forecast_model !== "MSM") return null;
  const ms = Date.parse(target);
  if (!Number.isFinite(ms)) return null;
  const jst = new Date(ms + 9 * 3600000).toISOString();
  const time = jst.slice(11, 13) + "00";
  if (snapshot.date_jst !== jst.slice(0, 10) || time < "0900" || time > "1700") return null;
  const rows = snapshot.forecasts.filter(row => row?.airport === airport && row.time === time);
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const run = utc(row.model_run_utc);
  const hour = Math.floor(ms / 3600000) * 3600000;
  if (!(run <= hour) || row.model_run_utc.slice(0, 19).replace(/\D/g, "") !== project.selected_forecast_run_id
    || !directions[airport]!.includes(row.rwy) || typeof row.wind !== "string"
    || !/^\d{5}$/.test(row.wind) || Number(row.wind.slice(0, 3)) > 360) return null;

  if (row.wind_source === "aerodrome_forecast") {
    if (!(utc(row.wind_issue_time) <= ms && utc(row.wind_valid_from) <= hour && ms < utc(row.wind_valid_to))) return null;
  } else if (row.wind_source !== undefined || row.wind_issue_time !== undefined || row.wind_valid_from !== undefined
    || row.wind_valid_to !== undefined || ms !== hour) return null;

  return {
    runwayForecast: { runway: row.rwy, targetJst: jst.slice(0, -1) + "+09:00", time, runUtc: row.model_run_utc },
    windFromDeg: Number(row.wind.slice(0, 3)),
    windKt: Number(row.wind.slice(3)),
  };
}
