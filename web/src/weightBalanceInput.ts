import { buildFuelPlanDisplay } from "./fuelPlanDisplay";
import { kyushuRunway, type KyushuForecast } from "./kyushuRunway";
import { validFlightDate } from "./forms";
import type { Project, WebState } from "./types";
import type { WbKind, WbRepository, WbRow } from "./weightBalance";

const seats = ["frontLeft", "frontRight", "rearLeft", "rearRight"] as const;
export const ends = ["departure", "arrival"] as const;
type Seat = typeof seats[number];
type End = typeof ends[number];
type WeatherKey = "runway" | "oatC" | "windFromDeg" | "windKt" | "qnhInHg";
type Field = "registration" | "emptyWeightLb" | "momentIndex" | "fixedLb" | "perPersonLb"
  | `${Seat}.${"person" | "name" | "weightLb"}` | `${End}.${WeatherKey}`;
export type WbEdits = Partial<Record<Field, string>>;
export type WbMasters = { [K in WbKind]: WbRow<K>[] };
export async function loadWbMasters(repo: WbRepository): Promise<WbMasters> {
  const [aircraft, profile, instructor, baggage] = await Promise.all([
    repo.list("aircraft"), repo.list("profile"), repo.list("instructor"), repo.list("baggage"),
  ]);
  return { aircraft, profile, instructor, baggage };
}

function validField(key: string, value: string) {
  if (!value.trim()) return false;
  if (key === "registration") return /^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(value);
  const [scope, field] = key.split(".");
  const n = /^-?(?:\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
  const finite = Number.isFinite(n);
  if (!field) {
    if (key === "fixedLb" || key === "perPersonLb") return finite && n >= 0;
    return (key === "emptyWeightLb" || key === "momentIndex") && finite && n > 0;
  }
  if (key !== `${scope}.${field}`) return false;
  if (seats.some(seat => seat === scope)) {
    if (field === "person") return /^(profile|instructor:[A-Za-z0-9-]+)$/.test(value);
    return field === "name" || (field === "weightLb" && finite && n > 0);
  }
  if (!ends.some(end => end === scope)) return false;
  switch (field) {
    case "runway": return /^(0[1-9]|[12]\d|3[0-6])[LCR]?$/.test(value);
    case "qnhInHg": return /^\d{1,2}(\.\d{1,2})?$/.test(value) && n > 0;
    case "oatC": return finite;
    case "windFromDeg": return finite && n >= 0 && n <= 360;
    case "windKt": return finite && n >= 0;
    default: return false;
  }
}

export function readWbEdits(project: Project): WbEdits | null {
  const raw = project.metadata.wb;
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      !("version" in raw) || raw.version !== 1 || !("edits" in raw) || Object.keys(raw).length !== 2) return null;
  const edits = raw.edits;
  if (!edits || typeof edits !== "object" || Array.isArray(edits) ||
      !Object.entries(edits).every(([k, v]) => typeof v === "string" && validField(k, v))) return null;
  return edits as WbEdits;
}

function fuel(gal: number) { return { gal, lb: gal * 6 }; }

function calculatedSnapshot(state: WebState, project: Project, current: boolean) {
  const { outcome, readiness, workingRecovery } = state;
  const last = workingRecovery?.last_calculation as {
    calculation_fingerprint?: string; project?: Project; outcome?: WebState["outcome"];
    destination_wind?: WebState["destinationWind"];
  } | null;
  const fingerprint = project.metadata.ui_state?.calculated_against_fingerprint;
  const saved = last?.project;
  if (!last?.calculation_fingerprint || !saved || saved.id !== project.id
      || saved.metadata.ui_state?.calculated_against_fingerprint !== last.calculation_fingerprint
      || saved.departure_airport_id !== project.departure_airport_id
      || saved.destination_airport_id !== project.destination_airport_id
      || saved.aircraft_profile_id !== project.aircraft_profile_id
      || saved.weather_mode !== project.weather_mode
      || last.outcome?.project_id !== saved.id
      || last.outcome.selected_forecast_run_id !== saved.selected_forecast_run_id
      || last.outcome.selected_forecast_model !== saved.selected_forecast_model) return null;
  if (current && readiness.calculationIsCurrent && !readiness.issues.some(issue => issue.severity === "BLOCKER")
      && fingerprint === last.calculation_fingerprint) {
    return { project, outcome, taf: state.destinationWind, previous: false };
  }
  return { project: saved, outcome: last.outcome, taf: last.destination_wind ?? null, previous: true };
}

function flightValues(snapshot: ReturnType<typeof calculatedSnapshot>) {
  if (!snapshot) return null;
  const { project, outcome, previous } = snapshot;
  if (project.aircraft_profile_id !== "SR22_G6"
    || !outcome || outcome.project_id !== project.id || !["CALCULATION_WARNING", "READY_FOR_COPY"].includes(outcome.status)
    || outcome.selected_forecast_run_id !== project.selected_forecast_run_id
    || outcome.selected_forecast_model !== project.selected_forecast_model) return null;
  const time = outcome.sections.at(-1)?.cumulative_ete_seconds;
  const eteSeconds = time?.adopted_source === "MANUAL" ? time.manual_override
    : time?.adopted_source === "AUTOMATIC" ? time.automatic_value : null;
  const etd = Date.parse(project.planned_departure_time_jst);
  const plan = outcome.fuel_plan;
  if (!validFlightDate(project.flight_date) || project.planned_departure_time_jst.slice(0, 10) !== project.flight_date
    || !Number.isFinite(etd) || eteSeconds == null || !Number.isFinite(eteSeconds) || eteSeconds <= 0
    || plan.total_usable_gal !== project.total_usable_fuel_gal
    || plan.taxi_runup_gal !== (project.run_up_included ? 1.5 : 0)) return null;
  const eta = new Date(etd + eteSeconds * 1000);
  if (!Number.isFinite(eta.getTime())) return null;
  const { bofGal } = buildFuelPlanDisplay(outcome);
  if (bofGal === null || !Number.isFinite(bofGal) || bofGal < 0) return null;
  return { eteSeconds, etaUtc: eta.toISOString(), bof: fuel(bofGal), ground: fuel(plan.taxi_runup_gal),
    model: outcome.selected_forecast_model, runId: outcome.selected_forecast_run_id, previous };
}

type Source = "manual" | "project" | "master" | "profile" | "navlog" | "taf" | "kyushu-wx" | "ftd" | "missing" | "inapplicable";
export type WbValue<T> = { value: T | null; source: Source };

export function buildWbInput(state: WebState & { project: Project }, current: boolean, fobGal: number | null,
  masters: WbMasters | null, edits: WbEdits, kyushuForecast?: KyushuForecast) {
  const { project, airports } = state;
  const invalid = Object.entries(edits).filter(([key, value]) => !validField(key, value)).map(([key]) => key);
  const restorable = new Set<Field>();
  function field<T extends string | number>(key: Field, auto: T | null | undefined, source: Source,
    parse: (value: string) => T): WbValue<T> {
    const text = edits[key];
    const available = auto != null && auto !== "" && (typeof auto !== "number" || Number.isFinite(auto));
    if (text !== undefined) {
      if (available) restorable.add(key);
      return { value: invalid.includes(key) ? null : parse(text), source: "manual" };
    }
    if (!available) {
      return { value: null, source: source === "inapplicable" ? source : "missing" };
    }
    return { value: auto, source };
  }
  const number = (key: Field, auto?: number | null, source: Source = "master") => field(key, auto, source, Number);
  const registration = field("registration", project.ship_identifier, "project", String);
  const aircraft = masters?.aircraft.find(row => row.id === registration.value)?.value;
  const emptyWeightLb = number("emptyWeightLb", aircraft?.emptyWeightLb);
  const momentIndex = number("momentIndex", aircraft?.momentIndex);
  const arm = emptyWeightLb.value && momentIndex.value ? momentIndex.value * 1000 / emptyWeightLb.value : null;
  const occupants = seats.map(seat => {
    const ref = edits[`${seat}.person`];
    const profile = ref === "profile";
    const person = profile ? masters?.profile[0]?.value
      : masters?.instructor.find(row => `instructor:${row.id}` === ref)?.value;
    const source = profile ? "profile" : "master";
    const name = field(`${seat}.name`, person?.name, source, String);
    const weightLb = number(`${seat}.weightLb`, person?.weightLb, source);
    return { seat, name, weightLb, occupied: Boolean(ref || name.value || weightLb.value) };
  });
  const onboard = occupants.filter(item => item.occupied);
  const baggage = masters?.baggage[0]?.value;
  const fixedLb = number("fixedLb", baggage?.fixedLb);
  const perPersonLb = number("perPersonLb", baggage?.perPersonLb);
  const total = fixedLb.value === null || perPersonLb.value === null ? null : fixedLb.value + onboard.length * perPersonLb.value;
  const fob = fobGal !== null && Number.isFinite(fobGal) && fobGal > 0 && fobGal <= 200 ? fuel(fobGal) : null;
  const snapshot = calculatedSnapshot(state, project, current && fob?.gal === project.total_usable_fuel_gal);
  const flight = flightValues(snapshot);
  const outcome = snapshot?.outcome;
  const taf = snapshot ? snapshot.taf : state.destinationWind;
  const ftd = project.weather_mode === "FTD";
  function conditions(end: End) {
    const arrival = end === "arrival";
    const id = arrival ? project.destination_airport_id : project.departure_airport_id;
    const airport = airports.find(item => item.id === id);
    const eta = flight && Date.parse(flight.etaUtc);
    const arrivalTaf = arrival && !ftd && eta !== null && taf?.availability === "AVAILABLE" && taf.airport_icao === airport?.icao
      && Date.parse(taf.valid_time_utc ?? "") === eta && Date.parse(taf.taf_valid_from_utc ?? "") <= eta
      && eta < Date.parse(taf.taf_valid_to_utc ?? "") ? taf : null;
    const surface = ftd ? (snapshot?.project ?? project).ftd_weather?.surface_wind : null;
    const row = flight && outcome?.display_rows.find(item =>
      item.row_type === (arrival ? "DESTINATION_INFO" : "PHYSICAL_LEG_SUMMARY"));
    const oat = (arrival || row?.phase === "CLIMB") && row?.toat.state === "DISPLAY_VALUE"
      ? row.toat.effective_value : null;
    const weatherProject = flight?.previous && snapshot ? snapshot.project : project;
    const forecastTime = arrival ? flight?.etaUtc : weatherProject.planned_departure_time_jst;
    const forecast = forecastTime ? kyushuRunway(kyushuForecast, airport?.icao, weatherProject, forecastTime) : null;
    const runway = field(`${end}.runway`, forecast?.runwayForecast.runway, "kyushu-wx", String);
    const source = ftd ? "ftd" : arrivalTaf ? "taf" : "kyushu-wx";
    const windFromDeg = arrivalTaf ? (arrivalTaf.variable_direction ? null : arrivalTaf.wind_direction_deg_from)
      : surface?.direction_deg_from ?? forecast?.windFromDeg;
    const windKt = arrivalTaf ? arrivalTaf.wind_speed_kt : surface?.speed_kt ?? forecast?.windKt;
    return {
      icao: airport?.icao ?? null, elevationFt: airport?.elevationFtMsl ?? null,
      runway, runwayForecast: runway.source === "kyushu-wx" && forecast ? forecast.runwayForecast : null,
      weatherForecast: forecast?.runwayForecast ?? null,
      oatC: field(`${end}.oatC`, typeof oat === "number" ? Math.round(oat) : null,
        ftd ? "ftd" : "navlog", value => Math.round(Number(value))),
      windFromDeg: number(`${end}.windFromDeg`, windFromDeg, source),
      windKt: number(`${end}.windKt`, windKt, source),
      qnhInHg: number(`${end}.qnhInHg`, null, ftd || flight?.model === "GSM" ? "inapplicable" : "missing"),
    };
  }
  const departure = conditions("departure");
  const arrival = conditions("arrival");
  const armIn = arm !== null && Number.isFinite(arm) ? arm : null;
  const totalLb = total !== null && Number.isFinite(total) ? total : null;
  const flightProject = flight?.previous && snapshot ? snapshot.project : project;
  const input = { version: 1 as const, flightDate: flightProject.flight_date, etdJst: flightProject.planned_departure_time_jst,
    flight, fob, departure, arrival, aircraft: { registration, emptyWeightLb, momentIndex, armIn,
      applicability: aircraft?.applicability ?? null }, occupants, baggage: { fixedLb, perPersonLb, totalLb } };
  const previousFobMismatch = Boolean(flight?.previous && fob
    && fob.gal !== snapshot?.project.total_usable_fuel_gal);
  const confirmed = flight && fob && !previousFobMismatch
    && departure.icao && arrival.icao && registration.value
    && validField("registration", registration.value) && armIn !== null && armIn > 0
    && onboard.length && onboard.every(person => person.weightLb.value !== null) && totalLb !== null && !invalid.length
    ? { ...input, flight, fob } : null;
  return { input, confirmed, invalid, restorable, previousFobMismatch };
}
export type WbInput = NonNullable<ReturnType<typeof buildWbInput>["confirmed"]>;
