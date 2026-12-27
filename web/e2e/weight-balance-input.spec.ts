import { strFromU8, unzipSync } from "fflate";
import { trialWorkbook } from "../src/wbTrialWorkbook";
import { expect, test } from "@playwright/test";
import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { AccountProjectRepository } from "../src/accountProjectRepository";
import { LocalApplication } from "../src/localApplication";
import { IndexedDbProjectRepository } from "../src/localProjectRepository";
import { buildFuelPlanDisplay } from "../src/fuelPlanDisplay";
import { sameProjectDraft } from "../src/projectLoad";
import type { Project, WebState } from "../src/types";
import { buildWbInput, readWbEdits, type WbEdits, type WbMasters } from "../src/weightBalanceInput";

function fixture() {
  const last = JSON.parse(readFileSync("e2e/fixtures/calculated-msm.json", "utf8"));
  const { project, outcome } = structuredClone(last);
  project.ship_identifier = "TEST-A";
  return { project, outcome, destinationWind: null, workingRecovery: { last_calculation: last },
    airports: ["RJFM", "RJFS"].map(id => ({ id, icao: id })),
    readiness: { calculationIsCurrent: true, issues: [] } } as unknown as WebState & { project: Project };
}
function masters(): WbMasters {
  return {
    aircraft: [{ id: "TEST-A", revision: 1, value: { registration: "TEST-A", emptyWeightLb: 2000,
      momentIndex: 280, applicability: "TEST" } }],
    profile: [{ id: "profile", revision: 1, value: { name: "A", weightLb: 150 } }],
    instructor: [{ id: "b", revision: 1, value: { name: "B", weightLb: 155 } }],
    baggage: [{ id: "baggage", revision: 1, value: { fixedLb: 15, perPersonLb: 3 } }],
  };
}
const selected: WbEdits = { "frontLeft.person": "profile", "frontRight.person": "instructor:b" };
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

test("#381 test_wb_result_uses_common_message_for_empty_stale_and_failed", () => {
  const state = fixture();
  expect(buildWbInput(state, false, 90, masters(), selected).input.flight).toBeNull();
  for (const change of [
    (s: typeof state) => { s.readiness.calculationIsCurrent = false; },
    (s: typeof state) => { s.outcome = null; },
    (s: typeof state) => { s.outcome!.status = "MANUAL_INPUT_REQUIRED"; },
    (s: typeof state) => { s.readiness.issues = [{ severity: "BLOCKER" } as never]; },
    (s: typeof state) => { s.project.aircraft_profile_id = "OTHER"; },
    (s: typeof state) => { s.project.id = "other"; },
    (s: typeof state) => { s.project.selected_forecast_run_id = "other"; },
    (s: typeof state) => { s.workingRecovery!.last_calculation = null; },
    (s: typeof state) => { s.outcome!.sections[0]!.section_fuel_gal.automatic_value = null; },
    (s: typeof state) => { s.outcome!.sections.at(-1)!.cumulative_ete_seconds.automatic_value = NaN; },
  ]) {
    const copy = structuredClone(state);
    change(copy);
    const result = build(copy);
    expect(result.input.flight).toBeNull();
    expect(result.confirmed).toBeNull();
    expect(result.input.arrival.oatC.value).toBeNull();
  }
});

test("#381 test_weather_lookup_handles_midnight_date_rollover", () => {
  const state = fixture();
  state.project.planned_departure_time_jst = "2026-09-16T23:55:00+09:00";
  const time = state.outcome!.sections.at(-1)!.cumulative_ete_seconds;
  time.adopted_source = "MANUAL";
  time.manual_override = 601;
  const eta = "2026-09-16T15:05:01.000Z";
  state.destinationWind = { availability: "AVAILABLE", airport_icao: "RJFS", wind_speed_kt: 0,
    wind_direction_deg_from: 90, valid_time_utc: eta, taf_valid_from_utc: eta,
    taf_valid_to_utc: "2026-09-16T16:00:00Z" } as WebState["destinationWind"];
  const data = build(state).confirmed!;
  expect(data.flight.etaUtc).toBe(eta);
  expect(data.arrival.windKt).toEqual({ value: 0, source: "taf" });
  expect(data.departure.windKt.source).toBe("missing");
  expect(data.departure.oatC.source).toBe("navlog");
  expect(data.arrival.qnhInHg.value).toBeNull();
  for (const patch of [{ taf_valid_to_utc: eta }, { airport_icao: "RJFM" }, { valid_time_utc: null }]) {
    const copy = structuredClone(state);
    Object.assign(copy.destinationWind!, patch);
    expect(build(copy).input.arrival.windKt.value).toBeNull();
  }
  state.project.weather_mode = "FTD";
  state.project.ftd_weather = { surface_wind: { direction_deg_from: 30, speed_kt: 5 } } as Project["ftd_weather"];
  expect(build(state).input.arrival.windKt).toEqual({ value: 5, source: "ftd" });
  expect(build(state).input.arrival.qnhInHg.source).toBe("inapplicable");
  expect(build(state, { "arrival.qnhInHg": "29.78" }).input.arrival.qnhInHg.value).toBe(29.78);
});

test("#381 ログイン時はマスター選択で機体・搭乗者値が反映されその後の手動修正が優先されること", () => {
  const state = fixture(), data = masters();
  const edits: WbEdits = { ...selected, "frontLeft.weightLb": "145", "departure.oatC": "-2", fixedLb: "0" };
  const first = build(state, edits, data).confirmed!;
  expect(first.aircraft.armIn).toBe(140);
  expect(first.baggage.totalLb).toBe(6);
  expect(first.departure.oatC).toEqual({ value: -2, source: "manual" });
  data.profile[0]!.value = { name: "C", weightLb: 170 };
  data.instructor[0]!.value.weightLb = 160;
  data.baggage[0]!.value.perPersonLb = 5;
  const next = build(state, edits, data).confirmed!;
  expect(next.occupants[0]!.weightLb.value).toBe(145);
  expect(next.occupants[0]!.name.value).toBe("C");
  expect(next.occupants[1]!.weightLb.value).toBe(160);
  expect(next.baggage.totalLb).toBe(10);
  expect(build(state, selected, data).confirmed!.occupants[0]!.weightLb.value).toBe(170);
  expect(build(state, edits, null).confirmed).toBeNull();
  expect(build(state, edits, null).input.occupants[0]!.name.value).toBeNull();
});

test("#381 test_malformed_numeric_input_is_rejected_without_zero_fallback", () => {
  const state = fixture();
  expect(readWbEdits(state.project)).toEqual({});
  for (const edits of [{ "arrival.qnhInHg": "2978" }, { fixedLb: "-1" }, { "frontLeft.weightLb": "NaN" },
    { "arrival.runway": "00" }, { "arrival.windFromDeg": "361" }, { fixedLb: " " }, { fob: 1 }]) {
    state.project.metadata.wb = { version: 1, edits };
    expect(readWbEdits(state.project)).toBeNull();
  }
  state.project.metadata.wb = { version: 2, edits: {} };
  expect(readWbEdits(state.project)).toBeNull();
});

for (const account of [false, true]) test(`#381 Project / checkpoint / Last Calculation / CAS (${account ? "account" : "local"})`, async () => {
  const factory = new IDBFactory();
  const repository = account
    ? new AccountProjectRepository(async raw => structuredClone(raw) as any, {
      account_id: "account", assertActive() {}, onClose: () => () => {},
    }, "device", async record => record, () => factory)
    : new IndexedDbProjectRepository(async raw => structuredClone(raw) as any, undefined, () => factory);
  const state = fixture();
  const { project, workingRecovery } = state;
  const last = workingRecovery!.last_calculation;
  let working = { version: 1, project, last_calculation: last };
  const app = new LocalApplication(() => repository, () => ({
    async request<T>(operation: string, input?: any) {
      if (operation === "bootstrap") working = input;
      if (operation === "adoptSavedProject") working = input.working;
      return { project: working.project, workingRecovery: structuredClone(working) } as T;
    }, dispose() {},
  }));
  await app.saveProject("test");
  const checkpoint = working.project;
  const updated = await app.updateWb(checkpoint, selected);
  const stored = await repository.read(project.id);
  expect((await app.readWbState(updated.project!, stored.token)).project.metadata.wb).toEqual(stored.draft.metadata.wb);
  await expect(app.readWbState(checkpoint, stored.token)).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  expect(stored.checkpoint).toEqual(checkpoint);
  expect(stored.lastCalculation).toEqual(last);
  expect(sameProjectDraft(stored.draft, checkpoint)).toBe(false);
  expect(stored.draft.metadata.wb).toEqual({ version: 1, edits: selected });
  if (repository instanceof AccountProjectRepository) {
    expect((await repository.pending()).flat()[0]!.value.record!.draft.metadata.wb).toEqual(stored.draft.metadata.wb);
  }
  await expect(app.updateWb(checkpoint, {})).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
  working.last_calculation = structuredClone(last);
  (working.last_calculation as {project: Project}).project.metadata.wb = stored.draft.metadata.wb;
  await app.saveProject("test");
  expect((await repository.read(project.id)).lastCalculation).toEqual(last);
  const terrain = { records: {} };
  working.project.metadata.sea = terrain;
  await app.updateWb(updated.project!, {});
  expect(readWbEdits(working.project)).toEqual({});
  const restored = await app.loadProject(project.id, { confirmDiscard: (_target, dirty) => {
    expect(dirty).toBe(true);
    return true;
  } });
  const saved = restored!.project!;
  expect(readWbEdits(saved)).toEqual(selected);
  const reopened = build({ ...state, project: saved, workingRecovery: restored!.workingRecovery },
    readWbEdits(saved)!);
  expect(reopened.confirmed!.flight.bof).toEqual({ gal: 16, lb: 96 });
  expect(saved.total_usable_fuel_gal).toBe(90);
  expect(restored!.project!.metadata.sea).toEqual(terrain);
  expect((await repository.read(project.id)).lastCalculation).toEqual(last);
  app.dispose();
});

test("#382 test_export_wb_nav_bof_only_at_six_lb_per_gal_with_scatter_series", () => {
  const data = build(fixture(), { ...selected, "frontLeft.name": "=1+1<&", "departure.qnhInHg": "29.78",
    "departure.runway": "09", "arrival.oatC": "-2", "arrival.windKt": "0" }).confirmed!;
  const file = trialWorkbook(data);
  expect(file.name).not.toContain("TEST-A");
  expect(file.name.endsWith(".xlsx")).toBe(true);
  const parts = unzipSync(file.content);
  const sheet = (n: number) => strFromU8(parts[`xl/worksheets/sheet${n}.xml`]!);
  const input = sheet(1);
  expect(input).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1&lt;&amp;</t>');
  expect(input).toContain('>09</t>');
  for (const [cell, value] of Object.entries({ D9: 150, D10: 155, H18: 2978, E19: -2, G19: 0,
    F6: 6, E22: 90, F22: 1.5, G22: 16 })) {
    expect(input).toContain(`r="${cell}" s="3"><v>${value}</v>`);
  }
  expect(input).not.toContain('r="H19"');
  expect(input).not.toContain('r="H22"');
  expect(sheet(2)).toContain("COUNT(D10:D16)=7,MIN(D10:D16)&gt;0");
  expect(sheet(2)).toContain("-INPUT!F22*INPUT!F6");
  expect(sheet(2)).toContain('r="C18" s="0"><f>-INPUT!G22*INPUT!F6</f>');
  expect(sheet(2)).toContain("C17+C18");
  expect(sheet(2)).toContain("E17+E18");
  expect(sheet(2)).not.toContain("INPUT!H22");
  expect(sheet(2)).not.toContain('r="C21"');
  expect(sheet(3).match(/未計算（試用対象外）/g)).toHaveLength(2);
  const chart = strFromU8(parts["xl/charts/chart1.xml"]!);
  expect(chart.match(/<c:ser>/g)).toHaveLength(3);
  for (const n of [17, 19]) {
    expect(chart).toContain(`'W&amp;B'!$F$${n}`);
    expect(chart).toContain(`'W&amp;B'!$C$${n}`);
  }
  expect(chart).not.toContain("numCache");
});

test("#382 test_export_uses_section_rounded_nav_bof_without_rounding_internal_total", () => {
  const state = fixture();
  const { sections, fuel_plan: plan } = state.outcome!;
  for (const [i, section] of sections.entries()) {
    section.section_fuel_gal.adopted_source = "MANUAL";
    section.section_fuel_gal.manual_override = [3.16, 9.96][i] ?? 0;
  }
  plan.tgl_gal = 0;
  plan.additional_gal = 2.8;
  plan.bof_gal = 15.92;
  const data = build(state).confirmed!;
  expect(data.flight.bof).toEqual({ gal: 16, lb: 96 });
  const parts = unzipSync(trialWorkbook(data).content);
  const input = strFromU8(parts["xl/worksheets/sheet1.xml"]!);
  expect(input).toContain('r="G22" s="3"><v>16</v>');
  expect(input).not.toContain("15.92");
  expect(plan.bof_gal).toBe(15.92);
});

test("#382 test_export_leaves_unselected_fields_blank_while_preserving_zero_ground_fuel", () => {
  const state = fixture();
  state.project.run_up_included = false;
  state.outcome!.fuel_plan.taxi_runup_gal = 0;
  const file = trialWorkbook(build(state).confirmed!);
  const input = strFromU8(unzipSync(file.content)["xl/worksheets/sheet1.xml"]!);
  expect(input).toContain('r="F22" s="3"><v>0</v>');
  expect(input).not.toContain('r="H18"');
  expect(input).not.toContain('r="D19"');
});

test("#382 test_wb_export_blocks_on_other_tab_save_or_sync_conflict", async () => {
  const state = fixture();
  const factory = new IDBFactory();
  const repo = new IndexedDbProjectRepository(async raw => structuredClone(raw) as any, undefined, () => factory);
  const app = new LocalApplication(() => repo, () => ({
    async request<T>() { return structuredClone(state) as T; }, dispose() {},
  }));
  const project = state.project;
  const snapshot = await app.readWbState(project, null);
  expect(build(snapshot).confirmed).toEqual(build(state).confirmed);
  const conflict = { code: "PROJECT_REVISION_CONFLICT" };
  await expect(app.readWbState(project, "expired")).rejects.toMatchObject(conflict);
  app.sync = { getState: () => ({ conflicts: [{}], imports: [] }) } as any;
  await expect(app.readWbState(project, null)).rejects.toMatchObject(conflict);
  app.sync = undefined;
  project.metadata.wb = { version: 2, edits: {} };
  await expect(app.readWbState(project, null)).rejects.toMatchObject(conflict);
  app.dispose();
  await expect(app.readWbState(project, null)).rejects.toMatchObject({ code: "ACCOUNT_CONTEXT_CLOSED" });
});
