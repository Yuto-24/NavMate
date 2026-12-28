import { expect, test } from "@playwright/test";

import { formFromProject, initialPlanningForm, touchAndGoCount } from "../src/forms";
import { returnFlightInputs } from "../src/returnFlight";
import type { AirportOption, Project, WebState } from "../src/types";

test("TGL draft validates only whole numbers from 0 through 20", () => {
  const form = initialPlanningForm();
  const cases: Array<[string, number | null]> = [
    ["", null],
    ["-1", null],
    ["0", 0],
    ["3", 3],
    ["20", 20],
    ["21", null],
    ["1.5", null],
  ];

  for (const [draft, expected] of cases) {
    form.tglCount = draft;
    expect(touchAndGoCount(form)).toBe(expected);
  }
});

test("project hydration never takes a pattern altitude from a different arrival airport", () => {
  const obihiro = { id: "RJCB", patternAltitudeFtMsl: null } as AirportOption;
  const previous = {
    ...initialPlanningForm(),
    destinationAirportId: "RJFM",
    destinationPatternAltitudeFtMsl: "1200",
  };
  const project = {
    destination_airport_id: "RJCB",
    planned_departure_time_jst: "2026-12-13T12:00:00+09:00",
    metadata: {},
  } as Project;
  expect(formFromProject(project, previous, [obihiro]).destinationPatternAltitudeFtMsl).toBe("");
  const saved = {
    ...project,
    metadata: { ui_state: { arrival_plan: { selected_pattern_altitude_ft_msl: 1700 } } },
  } as Project;
  expect(formFromProject(saved, previous, [obihiro]).destinationPatternAltitudeFtMsl).toBe("1700");
});

function outbound() {
  const automatic = (automatic_value: number) => ({ adopted_source: "AUTOMATIC", automatic_value });
  return {
    project: { id: "out", destination_airport_id: "RJFS", flight_date: "2026-12-31",
      planned_departure_time_jst: "2026-12-31T10:00:00+09:00", total_usable_fuel_gal: 90,
      air_conditioning_enabled: false, nose_fairing_enabled: true, eoc_one_minute: false },
    airports: [{ id: "RJFS" }],
    readiness: { calculationIsCurrent: true },
    outcome: {
      project_id: "out", status: "READY_FOR_COPY",
      sections: [{ phase: "CRUISE", cumulative_ete_seconds: automatic(1260),
        zone_ete_seconds: automatic(1260), section_fuel_gal: automatic(14) }],
      fuel_plan: { total_usable_gal: 90, taxi_runup_gal: 1.5, additional_gal: 2.8,
        tgl_gal: 0, reserve_gal: 12.4, bof_gal: 16.8 },
    },
  } as WebState;
}

test("#767 builds return route initial values from a valid calculated outbound nav log", () => {
  const state = outbound();
  const before = structuredClone(state);
  expect(returnFlightInputs(state)).toEqual({ airport: state.airports[0], flightDate: "2026-12-31",
    departureTimeJst: "10:30", totalUsableFuelGal: "71.7", runUpIncluded: false,
    airConditioningEnabled: false, noseFairingEnabled: true, eocOneMinute: false });
  expect(state).toEqual(before);
  const ete = state.outcome!.sections[0]!.cumulative_ete_seconds;
  ete.adopted_source = "MANUAL";
  ete.manual_override = 25 * 60;
  expect(returnFlightInputs(state)?.departureTimeJst).toBe("10:30");
  ete.manual_override += 0.5;
  expect(returnFlightInputs(state)?.departureTimeJst).toBe("10:35");
  state.project!.planned_departure_time_jst = "2026-12-31T23:30:00+09:00";
  state.outcome!.fuel_plan.taxi_runup_gal = 0;
  expect(returnFlightInputs(state)).toMatchObject({ flightDate: "2027-01-01",
    departureTimeJst: "00:05", totalUsableFuelGal: "73.2" });
});

test("#767 disables return route creation when no valid calculated nav log is available", () => {
  const state = outbound();
  expect(returnFlightInputs({ ...state, outcome: null })).toBeNull();
  expect(returnFlightInputs({ ...state, airports: [] })).toBeNull();
  expect(returnFlightInputs({ ...state, readiness: { ...state.readiness, calculationIsCurrent: false } })).toBeNull();
  const outcome = state.outcome!;
  for (const invalid of [{ project_id: "other" }, { status: "MANUAL_INPUT_REQUIRED" }, { sections: [] },
    { fuel_plan: { ...outcome.fuel_plan, bof_gal: null } }, { fuel_plan: { ...outcome.fuel_plan, taxi_runup_gal: NaN } }]) {
    expect(returnFlightInputs({ ...state, outcome: { ...outcome, ...invalid } })).toBeNull();
  }
  for (const fob of [18.3, 15]) {
    state.project!.total_usable_fuel_gal = outcome.fuel_plan.total_usable_gal = fob;
    expect(returnFlightInputs(state)).toBeNull();
  }
});
