import { expect, test } from "@playwright/test";

import { formFromProject, initialPlanningForm, touchAndGoCount } from "../src/forms";
import type { AirportOption, Project } from "../src/types";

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
