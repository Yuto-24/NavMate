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

// Presentation only. Calculation and export gates still consume the full readiness state.
export function readinessDisplay({ project, readiness, outcome }: WebState) {
  const issues: DisplayIssue[] = readiness.issues.filter(i => i.code !== "RECALCULATION_REQUIRED");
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
