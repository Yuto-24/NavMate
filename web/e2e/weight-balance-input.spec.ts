import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { buildFuelPlanDisplay } from "../src/fuelPlanDisplay";
import { airportRunwayDesignators } from "../src/airportRunways";
import catalog from "../../data/reference/airport-runways-20261224.json" with { type: "json" };
import rjfmReference from "../../data/reference/rjfm/rjfm-reference.json" with { type: "json" };
import type { Project, WebState } from "../src/types";
import { buildWbInput, windDirectionReference, type WbEdits, type WbMasters } from "../src/weightBalanceInput";

function fixture() {
  const last = JSON.parse(readFileSync("e2e/fixtures/calculated-msm.json", "utf8"));
  const { project, outcome } = structuredClone(last);
  project.ship_identifier = "TEST-A";
  return { project, outcome, destinationWind: null, workingRecovery: { last_calculation: last },
    airports: ["RJFM", "RJFS"].map(id => ({ id, icao: id })),
    readiness: { calculationIsCurrent: true, issues: [] } } as unknown as WebState & { project: Project };
}
function syncCalculation(state: ReturnType<typeof fixture>) {
  Object.assign(state.workingRecovery!.last_calculation!, structuredClone({ project: state.project, outcome: state.outcome }));
}

function masters(): WbMasters {
  return {
    aircraft: [{ id: "TEST-A", revision: 1, value: { registration: "TEST-A", emptyWeightLb: 2000,
      momentIndex: 280 } }],
    student: [{ id: "a", revision: 1, value: { name: "A", weightLb: 150 } }],
    instructor: [{ id: "b", revision: 1, value: { name: "B", weightLb: 155 } }],
    baggage: [{ id: "baggage", revision: 1, value: { fixedLb: 15, perPersonLb: 3 } }],
  };
}
const selected: WbEdits = { "frontLeft.person": "student:a", "frontRight.person": "instructor:b" };
function build(state = fixture(), edits = selected, data: WbMasters | null = masters()) {
  return buildWbInput(state, true, state.project.total_usable_fuel_gal, data, edits);
}

test("#381 test_bof_keeps_unrounded_internal_value_separate_from_navlog_display", () => {
  const state = fixture();
  const plan = state.outcome!.fuel_plan;
  const data = build(state).confirmed!;
  expect(data.fob).toEqual({ gal: 90, lb: 540 });
  expect(data.flight.ground).toEqual({ gal: 1.5, lb: 9 });
  const display = buildFuelPlanDisplay(state.outcome!);
  expect(display.bofGal).toBe(16);
  expect(plan.bof_gal).not.toBe(display.bofGal);
  expect(data.flight.bof).toEqual({ gal: display.bofGal, lb: 96 });
  expect(data.fob.lb - data.flight.ground.lb - data.flight.bof.lb).toBe(435);
  expect(data.flight).not.toHaveProperty("navBofGal");
  expect(build(state).input.flight?.bof).toEqual(data.flight.bof);
  state.project.run_up_included = false;
  plan.taxi_runup_gal = 0;
  syncCalculation(state);
  expect(build(state).confirmed!.flight.ground.lb).toBe(0);
  expect(build(state).confirmed!.flight.bof).toEqual(data.flight.bof);
  expect(buildWbInput(state, true, null, masters(), selected).confirmed).toBeNull();
  state.project.tgl_count = 1;
  plan.tgl_gal = 2;
  state.outcome!.sections[1]!.section_fuel_gal.automatic_value! += 0.01;
  plan.cruise_gal! += 0.01;
  plan.bof_gal! += 2.01;
  const withTgl = build(state).confirmed!.flight.bof;
  expect(plan.bof_gal!.toFixed(1)).toBe("18.0");
  expect(withTgl.gal).toBe(18.1);
  expect(withTgl.lb).toBeCloseTo(108.6, 10);
});

test("#381 reuses the last successful snapshot only for the matching project and airports", () => {
  const state = fixture();
  const previous = buildWbInput(state, false, 90, masters(), selected).input.flight!;
  expect(previous.previous).toBe(true);
  expect(buildWbInput(state, false, 90, masters(), selected).flightOnly).toBeNull();
  expect(previous.bof).toEqual({ gal: 16, lb: 96 });
  const mismatch = buildWbInput(state, false, 100, masters(), selected);
  expect(mismatch.input.flight?.bof).toEqual(previous.bof);
  expect(mismatch.input.fob?.gal).toBe(100);
  expect(mismatch.confirmed).toBeNull();
  expect(mismatch.flightOnly).toBeNull();
  expect(build(state, { ...selected, "departure.oatC": "12.6" }).input.departure.oatC)
    .toEqual({ value: 13, source: "manual" });
  state.project.planned_departure_time_jst = "2026-09-16T13:30:00+09:00";
  for (const change of [
    (s: typeof state) => { s.readiness.calculationIsCurrent = false; },
    (s: typeof state) => { s.readiness.issues = [{ severity: "BLOCKER" } as never]; },
  ]) {
    const copy = structuredClone(state);
    change(copy);
    const result = build(copy);
    expect(result.confirmed).toBeNull();
    expect(result.flightOnly).toBeNull();
    expect(result.input.flight).toEqual(previous);
    expect(Date.parse(result.input.etdJst)).toBe(Date.parse("2026-09-16T12:00:00+09:00"));
  }
  for (const change of [
    (s: typeof state) => { s.project.aircraft_profile_id = "OTHER"; },
    (s: typeof state) => { s.project.id = "other"; },
    (s: typeof state) => { s.project.departure_airport_id = "RJFK"; },
    (s: typeof state) => { s.project.weather_mode = "FTD"; },
    (s: typeof state) => { s.workingRecovery!.last_calculation = null; },
    (s: typeof state) => { (s.workingRecovery!.last_calculation as any).calculation_fingerprint = "other"; },
  ]) {
    const copy = structuredClone(state);
    change(copy);
    const result = buildWbInput(copy, false, 90, masters(), selected);
    expect(result.input.flight).toBeNull();
    expect(result.confirmed).toBeNull();
    expect(result.input.arrival.oatC.value).toBeNull();
  }
  for (const change of [
    (s: typeof state) => { s.outcome = null; },
    (s: typeof state) => { s.outcome!.status = "MANUAL_INPUT_REQUIRED"; },
    (s: typeof state) => { s.project.selected_forecast_run_id = "other"; },
    (s: typeof state) => { s.outcome!.sections[0]!.section_fuel_gal.automatic_value = null; },
    (s: typeof state) => { s.outcome!.sections.at(-1)!.cumulative_ete_seconds.automatic_value = NaN; },
  ]) {
    const copy = fixture();
    change(copy);
    expect(build(copy).confirmed).toBeNull();
    expect(build(copy).flightOnly).toBeNull();
  }
});

test("#381 rounds whole-degree OAT ties toward the warmer temperature", () => {
  for (const [temperature, expected] of [[-2.6, -3], [-2.5, -2], [-2.4, -2], [-0.51, -1], [-0.5, 0], [2.4, 2], [2.5, 3], [-0.0000001, 0], [0, 0]]) {
    const state = fixture();
    const row = state.outcome!.display_rows.find(item => item.row_type === "PHYSICAL_LEG_SUMMARY");
    expect(row?.phase).toBe("CLIMB");
    row!.toat.effective_value = temperature!;
    syncCalculation(state);
    const automatic = build(state).input.departure.oatC;
    expect(automatic).toEqual({ value: expected, source: "navlog" });
    const manual = build(state, { ...selected, "departure.oatC": temperature!.toFixed(7) }).input.departure.oatC;
    expect(manual).toEqual({ value: expected, source: "manual" });
    expect(Object.is(automatic.value, -0)).toBe(false);
    expect(Object.is(manual.value, -0)).toBe(false);
  }
  for (const temperature of [NaN, Infinity, -Infinity]) {
    const state = fixture();
    const row = state.outcome!.display_rows.find(item => item.row_type === "PHYSICAL_LEG_SUMMARY");
    row!.toat.effective_value = temperature;
    syncCalculation(state);
    expect(build(state).input.departure.oatC).toEqual({ value: null, source: "missing" });
  }
});

function runwayFixture() {
  const state = fixture();
  state.project.planned_departure_time_jst = "2026-09-16T12:30:00+09:00";
  const ete = state.outcome!.sections.at(-1)!.cumulative_ete_seconds;
  ete.adopted_source = "MANUAL";
  ete.manual_override = 1800;
  syncCalculation(state);
  const row = { airport: "RJFM", time: "1200", model_run_utc: "2026-09-15T18:00:00Z",
    rwy: "27", wind: "27008", wind_source: "aerodrome_forecast", wind_issue_time: "2026-09-15T22:00:00Z",
    wind_valid_from: "2026-09-16T03:00:00+00:00", wind_valid_to: "2026-09-16T04:00:00+00:00" };
  const arrival = { airport: "RJFS", time: "1300", model_run_utc: row.model_run_utc, rwy: "11", wind: "11004" };
  const snapshot = { date_jst: "2026-09-16", forecasts: [row, arrival] };
  const resolve = (edits = selected, current = true) => buildWbInput(state, current, 90, masters(), edits, snapshot);
  return { state, row, arrival, ete, snapshot, resolve };
}

test("#381 supplies airport-specific runway options without a weather snapshot", () => {
  expect(airportRunwayDesignators("RJFM")).toEqual(["09", "27"]);
  expect(airportRunwayDesignators("RJFS")).toEqual(["11", "29"]);
  expect(airportRunwayDesignators("RJFK")).toEqual(["16", "34"]);
  expect(airportRunwayDesignators("RJFU")).toEqual(["14", "32"]);
  expect(airportRunwayDesignators("RJFT")).toEqual(["07", "25"]);
  expect(airportRunwayDesignators("RJFG")).toEqual(["13", "31"]);
  expect(airportRunwayDesignators("RJFO")).toEqual(["01", "19"]);
  expect(airportRunwayDesignators("RJTT")).toEqual(["04", "05", "16L", "16R", "22", "23", "34L", "34R"]);
  expect(airportRunwayDesignators("RJAA")).toEqual(["16L", "16R", "34L", "34R"]);
  expect(airportRunwayDesignators("RJFF")).toEqual(["16L", "16R", "34L", "34R"]);
  expect(airportRunwayDesignators("RJOC")).toEqual(["07", "25"]);
  expect(airportRunwayDesignators("RJFM")).toEqual(Object.keys(rjfmReference.runway.ends).sort());
  expect(airportRunwayDesignators("XXXX")).toEqual([]);
  expect(airportRunwayDesignators(null)).toEqual([]);
  expect(airportRunwayDesignators("constructor")).toEqual([]);
});

test("#381 runway candidates cover exactly the 81 current airport master codes", () => {
  const master = readFileSync("../data/reference/default/airports.csv", "utf8").trim().split(/\r?\n/).slice(1);
  const codes = master.map(row => row.split(",")[1]!).sort();
  expect(codes).toHaveLength(81);
  expect(Object.keys(catalog.airports).sort()).toEqual(codes);
  for (const code of codes) {
    const runways = airportRunwayDesignators(code);
    expect(runways.length).toBeGreaterThan(0);
    expect(new Set(runways).size).toBe(runways.length);
    for (const runway of runways) {
      expect(runway).toMatch(/^(0[1-9]|[12]\d|3[0-6])[LRC]?$/);
      const reciprocal = String((Number(runway.slice(0, 2)) + 17) % 36 + 1).padStart(2, "0");
      const suffix: Record<string, string> = { L: "R", R: "L", C: "C", "": "" };
      expect(runways).toContain(reciprocal + suffix[runway.slice(2)]);
    }
  }
});

test("#381 auto-fills predicted departure and arrival RWY from fetched Kyushu WX when calculation is valid and MSM run matches", () => {
  const { state, resolve, snapshot, ete, arrival } = runwayFixture();
  const auto = resolve().confirmed!;
  expect(auto.departure.runway).toEqual({ value: "27", source: "kyushu-wx" });
  expect(auto.departure.weatherForecast?.targetJst).toBe("2026-09-16T12:30:00.000+09:00");
  expect(auto.arrival.runway).toEqual({ value: "11", source: "kyushu-wx" });
  expect(auto.arrival.weatherForecast?.targetJst).toBe("2026-09-16T13:00:00.000+09:00");
  expect(auto.departure.qnhInHg).toEqual(build(state).input.departure.qnhInHg);
  expect(auto.baggage).toEqual(build(state).input.baggage);
  ete.manual_override = 1801;
  expect(resolve().input.arrival.runway.source).toBe("missing");
  ete.manual_override = 5400;
  snapshot.forecasts.push({ ...arrival, time: "1400", rwy: "29" });
  expect(resolve().input.arrival.runway.value).toBe("29");
  state.project.planned_departure_time_jst = "2026-09-16T13:00:00+09:00";
  expect(resolve().input.departure.runway.source).toBe("missing");
});

test("#381 test_prefills_etd_and_eta_wind_from_verified_kyushu_wx_forecast_row", () => {
  const { state, resolve, snapshot, ete, arrival } = runwayFixture();
  const auto = resolve().confirmed!;
  expect(auto.departure.windFromDeg).toEqual({ value: 270, source: "kyushu-wx" });
  expect(windDirectionReference(auto.departure.windFromDeg.source)).toBe("磁方位");
  expect(auto.departure.windKt).toEqual({ value: 8, source: "kyushu-wx" });
  expect(auto.arrival.windFromDeg).toEqual({ value: 110, source: "kyushu-wx" });
  expect(auto.arrival.windKt).toEqual({ value: 4, source: "kyushu-wx" });
  expect(auto.flight).toEqual(build(state).confirmed!.flight);
  expect(resolve(selected, false).input.departure.windKt).toEqual({ value: 8, source: "kyushu-wx" });
  expect(resolve(selected, false).input.flight?.previous).toBe(true);
  ete.manual_override = 1801;
  expect(resolve().input.arrival.windFromDeg.source).toBe("missing");
  expect(resolve().input.arrival.windKt.source).toBe("missing");
  ete.manual_override = 5400;
  snapshot.forecasts.push({ ...arrival, time: "1400", rwy: "29", wind: "30012" });
  expect(resolve().confirmed!.arrival).toMatchObject({
    runway: { value: "29" }, windFromDeg: { value: 300 }, windKt: { value: 12 },
  });
});

test("#381 test_preserves_manual_ftd_and_valid_arrival_taf_priority_over_kyushu_wx_wind", () => {
  const { state, resolve } = runwayFixture();
  const manual = resolve({ ...selected, "departure.runway": "09", "departure.windFromDeg": "90", "arrival.windKt": "0" });
  expect(manual.confirmed!.departure.windFromDeg).toEqual({ value: 90, source: "manual" });
  expect(manual.confirmed!.departure.windKt).toEqual({ value: 8, source: "kyushu-wx" });
  expect(manual.confirmed!.arrival.windKt).toEqual({ value: 0, source: "manual" });
  expect(manual.restorable.has("departure.windFromDeg")).toBe(true);
  expect(manual.restorable.has("arrival.windKt")).toBe(true);
  const eta = resolve().confirmed!.flight.etaUtc;
  state.destinationWind = { availability: "AVAILABLE", airport_icao: "RJFS", wind_speed_kt: 3,
    wind_direction_deg_from: 80, valid_time_utc: eta, taf_valid_from_utc: eta,
    taf_valid_to_utc: "2026-09-16T05:00:00Z" } as WebState["destinationWind"];
  expect(resolve().confirmed!.arrival.windFromDeg).toEqual({ value: 80, source: "taf" });
  expect(resolve().confirmed!.arrival.windKt).toEqual({ value: 3, source: "taf" });
  expect(windDirectionReference(resolve().confirmed!.arrival.windFromDeg.source)).toBe("真方位");
  const editedTaf = resolve({ ...selected, "arrival.windFromDeg": "90" });
  expect(editedTaf.confirmed!.arrival.windFromDeg).toEqual({ value: 90, source: "manual" });
  expect(windDirectionReference(editedTaf.confirmed!.arrival.windFromDeg.source)).toBe("磁方位");
  expect(editedTaf.restorable.has("arrival.windFromDeg")).toBe(true);
  expect(windDirectionReference(resolve().confirmed!.arrival.windFromDeg.source)).toBe("真方位");
  state.destinationWind!.variable_direction = true;
  expect(resolve().confirmed!.arrival.windFromDeg).toEqual({ value: null, source: "missing" });
  expect(windDirectionReference(resolve().confirmed!.arrival.windFromDeg.source)).toBe("磁方位入力");
  expect(windDirectionReference("inapplicable")).toBe("磁方位入力");
  expect(resolve().confirmed!.arrival.windKt).toEqual({ value: 3, source: "taf" });
  state.destinationWind!.taf_valid_to_utc = eta;
  expect(resolve().confirmed!.arrival.windKt).toEqual({ value: 4, source: "kyushu-wx" });
  state.project.weather_mode = "FTD";
  state.project.ftd_weather = { surface_wind: { direction_deg_from: 30, speed_kt: 5 } } as Project["ftd_weather"];
  Object.assign((state.workingRecovery!.last_calculation as any), {
    project: structuredClone(state.project), outcome: structuredClone(state.outcome),
  });
  syncCalculation(state);
  expect(resolve().confirmed!.departure.windFromDeg).toEqual({ value: 30, source: "ftd" });
  expect(windDirectionReference(resolve().confirmed!.departure.windFromDeg.source)).toBe("真方位");
  expect(resolve().confirmed!.arrival.windKt).toEqual({ value: 5, source: "ftd" });
});

test("#381 test_handles_calm_00000_and_preserves_360_degrees", () => {
  const { resolve, row, arrival } = runwayFixture();
  row.wind = "00000";
  arrival.wind = "36009";
  const auto = resolve().confirmed!;
  expect(auto.departure.windFromDeg).toEqual({ value: 0, source: "kyushu-wx" });
  expect(auto.departure.windKt).toEqual({ value: 0, source: "kyushu-wx" });
  expect(auto.arrival.windFromDeg.value).toBe(360);
  expect(auto.arrival.windKt.value).toBe(9);
});

test("#381 prioritizes manual RWY input and restores auto-filled value via reset button (or clears to 未取得 when no auto value)", () => {
  const { resolve, row } = runwayFixture();
  const manual = { ...selected, "departure.runway": "09" };
  const result = resolve(manual);
  expect(result.confirmed!.departure.runway).toEqual({ value: "09", source: "manual" });
  expect(result.confirmed!.departure.weatherForecast?.time).toBe("1200");
  expect(result.confirmed!.departure.weatherForecast?.targetJst).toBe("2026-09-16T12:30:00.000+09:00");
  expect(result.restorable.has("departure.runway")).toBe(true);
  expect(resolve().input.departure.runway.value).toBe("27");
  row.wind_valid_to = "2026-09-16T03:30:00Z";
  expect(resolve().input.departure.runway.source).toBe("missing");
  expect(resolve(manual).restorable.has("departure.runway")).toBe(false);
  expect(resolve(manual).input.departure.runway.value).toBe("09");
});

test("#381 returns missing (未取得) when calculation is invalid, MSM run mismatches, airport/date mismatches, data is missing, or mode is FTD", () => {
  const { state, resolve, snapshot, row } = runwayFixture();
  expect(resolve(selected, false).input.departure.runway.value).toBe("27");
  expect(resolve(selected, false).input.flight?.previous).toBe(true);
  for (const patch of [
    { airport: "RJFS" }, { time: "1100" }, { model_run_utc: "2026-09-15T21:00:00Z" },
    { wind_source: "other" }, { wind_issue_time: "" }, { wind_valid_from: "2026-09-16T03:31:00Z" },
    { wind_valid_to: undefined }, { rwy: "11" }, { wind: "" }, { wind: "VRB10" },
  ]) {
    const changed = { ...snapshot, forecasts: [{ ...row, ...patch }] };
    const departure = buildWbInput(state, true, 90, masters(), selected, changed).input.departure;
    expect(departure.runway.source).toBe("missing");
    expect(departure.windFromDeg.source).toBe("missing");
    expect(departure.windKt.source).toBe("missing");
  }
  snapshot.forecasts.push(row);
  expect(resolve().input.departure.runway.value).toBeNull();
  snapshot.forecasts.pop();
  snapshot.date_jst = "2026-09-17";
  expect(resolve().input.arrival.runway.value).toBeNull();
  snapshot.date_jst = "2026-09-16";
  state.project.weather_mode = "FTD";
  expect(resolve().input.departure.runway.value).toBeNull();
  expect(resolve().input.arrival.runway.value).toBeNull();
  state.project.weather_mode = "FORECAST";
  state.project.selected_forecast_model = state.outcome!.selected_forecast_model = "GSM";
  expect(resolve().input.departure.runway.value).toBeNull();
});

test("#381 test_weather_lookup_handles_midnight_date_rollover", () => {
  const state = fixture();
  state.project.planned_departure_time_jst = "2026-09-16T23:55:00+09:00";
  const time = state.outcome!.sections.at(-1)!.cumulative_ete_seconds;
  time.adopted_source = "MANUAL";
  time.manual_override = 601;
  syncCalculation(state);
  const eta = "2026-09-16T15:05:01.000Z";
  state.destinationWind = { availability: "AVAILABLE", airport_icao: "RJFS", wind_speed_kt: 0,
    wind_direction_deg_from: 90, valid_time_utc: eta, taf_valid_from_utc: eta,
    taf_valid_to_utc: "2026-09-16T16:00:00Z" } as WebState["destinationWind"];
  const data = build(state).confirmed!;
  expect(data.flight.etaUtc).toBe(eta);
  expect(data.arrival.windKt).toEqual({ value: 0, source: "taf" });
  expect(data.departure.windKt.source).toBe("missing");
  expect(data.departure.oatC.source).toBe("navlog");
  expect(data.arrival.qnhInHg).toEqual({ value: null, source: "missing" });
  expect(data.departure.runway).toEqual({ value: null, source: "missing" });
  expect(data.arrival.runway).toEqual({ value: null, source: "missing" });
  const manual = build(state, { ...selected, "departure.runway": "27", "arrival.windKt": "12" });
  expect(manual.confirmed!.departure.runway).toEqual({ value: "27", source: "manual" });
  expect(manual.confirmed!.arrival.windKt).toEqual({ value: 12, source: "manual" });
  expect(manual.restorable.has("arrival.windKt")).toBe(true);
  expect(manual.restorable.has("departure.runway")).toBe(false);
  const gsm = structuredClone(state);
  gsm.project.selected_forecast_model = gsm.outcome!.selected_forecast_model = "GSM";
  syncCalculation(gsm);
  expect(build(gsm).input.departure.qnhInHg.source).toBe("inapplicable");
  gsm.readiness.calculationIsCurrent = false;
  expect(build(gsm).flightOnly).toBeNull();
  for (const patch of [{ taf_valid_to_utc: eta }, { airport_icao: "RJFM" }, { valid_time_utc: null }]) {
    const copy = structuredClone(state);
    Object.assign(copy.destinationWind!, patch);
    expect(build(copy).input.arrival.windKt.value).toBeNull();
    expect(build(copy, { "arrival.windKt": "12" }).input.arrival.windKt.source).toBe("manual");
  }
  state.project.weather_mode = "FTD";
  state.project.ftd_weather = { surface_wind: { direction_deg_from: 30, speed_kt: 5 } } as Project["ftd_weather"];
  syncCalculation(state);
  expect(build(state).input.arrival.windKt).toEqual({ value: 5, source: "ftd" });
  expect(build(state).input.departure.runway.value).toBeNull();
  expect(build(state, { "departure.runway": "09" }).input.departure.runway.source).toBe("manual");
  expect(build(state).input.arrival.qnhInHg.source).toBe("inapplicable");
  expect(build(state, { "arrival.qnhInHg": "29.78" }).input.arrival.qnhInHg.value).toBe(29.78);
});

test("#381 preserves manually edited values over automatic updates", () => {
  const state = fixture(), data = masters();
  const edits: WbEdits = { ...selected, "frontLeft.weightLb": "145", "departure.oatC": "-2" };
  const result = build(state, edits, data);
  const first = result.confirmed!;
  expect(result.restorable).toEqual(new Set(["frontLeft.weightLb", "departure.oatC"]));
  expect(first.aircraft).toEqual({ registration: "TEST-A", emptyWeightLb: 2000, momentIndex: 280, armIn: 140 });
  expect(first.baggage.totalLb).toBe(21);
  expect(first.departure.oatC).toEqual({ value: -2, source: "manual" });
  data.student[0]!.value = { name: "C", weightLb: 170 };
  data.instructor[0]!.value.weightLb = 160;
  data.baggage[0]!.value.perPersonLb = 5;
  const next = build(state, edits, data).confirmed!;
  expect(next.occupants[0]!.weightLb.value).toBe(145);
  expect(next.occupants[0]!.name.value).toBe("C");
  expect(next.occupants[1]!.weightLb.value).toBe(160);
  expect(next.baggage.totalLb).toBe(25);
  expect(build(state, selected, data).confirmed!.occupants[0]!.weightLb.value).toBe(170);
  data.student[0]!.withdrawn = true;
  expect(build(state, selected, data).confirmed).toBeNull();
  expect(build(state, edits, null).confirmed).toBeNull();
  expect(build(state, edits, null).input.occupants[0]!.name.value).toBeNull();
});

test("#381 discards manual edits when closing the modal without saving or mutating the Project", () => {
  const state = fixture();
  const before = structuredClone(state);
  const weather: WbEdits = { "departure.qnhInHg": "29.90", "arrival.runway": "09", "arrival.oatC": "8.7" };
  const manual = build(state, { ...selected, ...weather, "frontLeft.name": "Private" });
  const anonymous = build(state, weather, null);
  expect(manual.flightOnly).toEqual(anonymous.flightOnly);
  expect(anonymous.confirmed).toBeNull();
  expect(Object.keys(manual.flightOnly!).sort()).toEqual(["arrival", "departure", "etdJst", "flight", "flightDate", "fob", "version"]);
  expect(manual.flightOnly!.departure.qnhInHg).toEqual({ value: 29.9, source: "manual" });
  expect(manual.flightOnly!.arrival.oatC.value).toBe(9);
  expect(manual.flightOnly!.arrival.runway).toEqual(manual.confirmed!.arrival.runway);
  expect(manual.flightOnly!.flight).toEqual(manual.confirmed!.flight);
  expect(build(state).input.arrival.runway.source).toBe("missing");
  expect(state).toEqual(before);
});

test("#381 test_malformed_numeric_input_is_rejected_without_zero_fallback", () => {
  for (const edits of [{ "arrival.qnhInHg": "2978" }, { "arrival.windKt": "-1" },
    { "arrival.runway": "00" }, { "arrival.windFromDeg": "361" }, { "arrival.oatC": " " }]) {
    const result = build(fixture(), { ...selected, ...edits });
    expect(result.confirmed).toBeNull();
    expect(result.flightOnly).toBeNull();
  }
  const badWeight = build(fixture(), { ...selected, "frontLeft.weightLb": "NaN" });
  expect(badWeight.confirmed).toBeNull();
  expect(badWeight.flightOnly).not.toBeNull();
});
