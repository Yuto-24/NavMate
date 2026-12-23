import { routeNodeName } from "./routePointDisplay";
import type { EffectiveIssue, WebState } from "./types";

interface Leg {
  id: string;
  name: string;
  altitude: number;
}
export type DisplayIssue = EffectiveIssue & { descentLegs?: Leg[] };

const cumulative = ["cumulative_ete_seconds", "remaining_fuel_gal"];
const descentFields = [...cumulative, "cas_kt", "tas_kt", "ground_speed_kt", "wca_deg",
  "magnetic_heading_deg", "zone_ete_seconds", "section_fuel_gal"];

export const navLogCautions = new Set(["INSUFFICIENT_FUEL", "VARIATION_DATE_OUT_OF_RANGE"]);

// Presentation only. Calculation and export gates still consume the full readiness state.
export function readinessDisplay({ project, readiness, outcome }: WebState) {
  const issues: DisplayIssue[] = readiness.issues.filter(i =>
    i.code !== "RECALCULATION_REQUIRED" && !(i.severity === "WARNING" && navLogCautions.has(i.code)));
  const invalidAltitudes = new Map<string, number>();
  const result = { issues, invalidAltitudes };
  if (!project || !outcome) return result;

  const blockers = issues.filter(i => i.severity === "BLOCKER" && !i.acknowledgementRequired);
  const cause = blockers.find(i => i.code === "DESCENT_ALTITUDE_CONSTRAINT_INFEASIBLE");
  if (!cause) return result;
  const metadata = (issue: EffectiveIssue) => outcome.issues.find(raw =>
    raw.code === issue.code && raw.section_id === issue.sectionId &&
    (raw.segment_sequence ?? null) === issue.segmentSequence)?.metadata;
  const constraint = metadata(cause);
  const ids = constraint?.constraint_section_ids;
  if (!constraint || !Array.isArray(ids) || ids.length < 2 || ids.at(-1) !== cause.sectionId) return result;
  const start = project.sections.findIndex(s => s.id === ids[0]);
  const path = project.sections.slice(start, start + ids.length);
  if (start < 0 || ids.some((id, index) => path[index]?.id !== id) ||
      path.at(-1)?.phase !== "DESCENT" || constraint.constraint_section_id !== ids[0]) return result;
  const [first, second] = path;
  // A distance shortage has the same code but needs its original explanation.
  if (!first || !second || first.planned_altitude_ft_msl !== constraint.constraint_start_altitude_ft_msl ||
      second.planned_altitude_ft_msl !== constraint.constraint_target_altitude_ft_msl ||
      first.planned_altitude_ft_msl >= second.planned_altitude_ft_msl ||
      first.to_node_id !== second.from_node_id) return result;

  const legs: Leg[] = [];
  for (const section of [first, second]) {
    const from = project.route_nodes.find(n => n.id === section.from_node_id);
    const to = project.route_nodes.find(n => n.id === section.to_node_id);
    if (!from || !to) return result;
    legs.push({ id: section.id, name: routeNodeName(from) + " → " + routeNodeName(to),
      altitude: section.planned_altitude_ft_msl });
  }
  for (const leg of legs) invalidAltitudes.set(leg.id, leg.altitude);

  // Failed descent planning falls back to unsplit legs, without EOC or RCA.
  const hidden = new Set<EffectiveIssue>();
  const missing = (i: EffectiveIssue, fields: string[]) => {
    const values = metadata(i)?.missing_fields;
    return Array.isArray(values) && values.length === fields.length && fields.every(f => values.includes(f));
  };
  const descent = start + path.length - 1;
  const incomplete = blockers.find(i => i.code === "CALCULATION_OUTPUT_INCOMPLETE" &&
    i.sectionId === cause.sectionId && i.segmentSequence !== null && missing(i, descentFields));
  if (incomplete && incomplete.segmentSequence !== null) {
    hidden.add(incomplete);
    for (const i of blockers) {
      if (i.code === incomplete.code && i.segmentSequence !== null &&
          i.segmentSequence > incomplete.segmentSequence &&
          project.sections.findIndex(s => s.id === i.sectionId) > descent && missing(i, cumulative)) hidden.add(i);
    }
  }
  const points = blockers.filter(i => i.code === "DERIVED_PHASE_POINT_MISSING");
  const eoc = points.find(i => i.sectionId === cause.sectionId && metadata(i)?.required_point === "EOC");
  if (eoc) {
    hidden.add(eoc);
    const rca = points.find(i => metadata(i)?.required_point === "RCA" &&
      project.sections.some(s => s.id === i.sectionId && s.phase === "CLIMB"));
    if (rca && blockers.every(i => i === cause || i === rca || hidden.has(i))) hidden.add(rca);
  }
  result.issues = issues.filter(i => !hidden.has(i)).map(i => i === cause ? { ...i, descentLegs: legs } : i);
  return result;
}

// A single cause may have several editable fields. Only remove it from the
// general list when its explanation is available beside those fields.
export function correctionFields(state: WebState, issues: DisplayIssue[], ftd: boolean) {
  const fields = new Map<string, string>();
  const linked = new Set<DisplayIssue>();
  const sections = state.project?.sections ?? [];
  const editable = (id: string) => sections.some(s => s.id === id) &&
    !state.altitudeGuidance.sections.some(s => s.sectionId === id && s.inputMode !== "EDITABLE");
  for (const issue of issues) {
    if (issue.severity !== "BLOCKER" || issue.acknowledgementRequired) continue;
    const mark = (key: string, message = issue.message) => {
      fields.set(key, [...new Set([fields.get(key), message].filter(Boolean))].join(" "));
      linked.add(issue);
    };
    if (issue.descentLegs?.every(leg => editable(leg.id))) {
      for (const leg of issue.descentLegs) mark(leg.id, "連続降下を計算できません");
    } else if (issue.code.startsWith("CP_") && state.checkPointPlanning.issues.some(cp =>
      cp.code === issue.code && cp.sectionId === issue.sectionId && cp.message === issue.message &&
      state.project?.visual_references.some(ref => ref.id === cp.checkPointId))) {
      // CheckPointEditor already renders the message and marks its edit button.
      linked.add(issue);
    } else if (issue.code === "INSUFFICIENT_FUEL") {
      mark("fuel");
    } else if (issue.code === "FORECAST_RUN_OUT_OF_COVERAGE") {
      mark("date");
    } else if (issue.code === "WIND_TRIANGLE_FAILED" && ftd) {
      mark("wind");
    } else if (issue.code === "PATTERN_ALTITUDE_REQUIRED") {
      mark("pattern");
    } else if (["RJFM_INBOUND_ALTITUDE_DELTA_INVALID", "VREP_ALTITUDE_INVALID"].includes(issue.code)) {
      const arrival = sections.find(s => s.phase === "VISUAL_ARRIVAL");
      if (arrival && editable(arrival.id)) mark(arrival.id);
    } else if (issue.sectionId && editable(issue.sectionId) && [
      "RCA_OUTSIDE_ROUTE", "CLIMB_PERFORMANCE_UNAVAILABLE", "CRUISE_PERFORMANCE_UNAVAILABLE",
      "DESCENT_ALTITUDE_CONSTRAINT_INFEASIBLE",
    ].includes(issue.code)) {
      mark(issue.sectionId);
    }
  }
  return { fields, remaining: issues.filter(i => !linked.has(i)) };
}
