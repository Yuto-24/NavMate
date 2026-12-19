import { formFromProject, type PlanningForm } from "./forms";
import { draftFromSection, type NavLogEditDrafts } from "./navLogEditing";
import { sameProjectContent } from "./projectLoad";
import type { Project, WebState } from "./types";

const fields = [
  ["flightDate", "DATE"], ["departureTimeJst", "ETD"],
  ["totalUsableFuelGal", "FUEL"], ["tglCount", "TGL"],
  ["runUpIncluded", "RUN UP"], ["airConditioningEnabled", "A/C"],
  ["noseFairingEnabled", "フェアリング"], ["descentRateFpm", "降下率"],
  ["eocOneMinute", "EOC 1分前"],
  ["departureOrigin", "VOR"], ["weatherMode", "気象"],
  ["destinationPatternAltitudeFtMsl", "場周高度"],
] as const;

// The recovery record contains the inputs of the last calculation, unlike the
// latest autosave. Never use a guessed difference to decide calculation validity.
export function calculationChanges(
  state: WebState, form: PlanningForm, altitudes: Record<string, string>, drafts: NavLogEditDrafts,
): string[] {
  const { project, workingRecovery } = state;
  const last = workingRecovery?.last_calculation as { project?: Project } | null;
  const previous = last?.project ?? (state.readiness.calculationIsCurrent ? workingRecovery?.project : null);
  if (!project || !previous || previous.id !== project.id || !previous.metadata ||
      !Array.isArray(previous.sections) || !Array.isArray(previous.route_nodes) ||
      !Array.isArray(previous.visual_references)) return [];

  const before = formFromProject(previous, form, state.airports);
  const changes = new Set<string>();
  for (const [key, label] of fields) {
    if (form[key] !== before[key]) changes.add(label);
  }
  if (form.weatherMode === "FTD" && before.weatherMode === "FTD" &&
    (form.ftdSurfaceWindDirection !== before.ftdSurfaceWindDirection ||
     form.ftdSurfaceWindSpeed !== before.ftdSurfaceWindSpeed ||
     form.ftdWind5000Direction !== before.ftdWind5000Direction ||
     form.ftdWind5000Speed !== before.ftdWind5000Speed)) changes.add("FTD風");

  const points = (p: Project) => p.route_nodes.map(n => [n.id, n.name, n.latitude_deg, n.longitude_deg]);
  const checkpoints = (p: Project) => p.visual_references.filter(item => item.role === "CHECK_POINT");
  if (!sameProjectContent(points(previous), points(project))) changes.add("経路");
  if (!sameProjectContent(checkpoints(previous), checkpoints(project))) changes.add("CP");

  const sections = new Map(previous.sections.map(section => [section.id, section]));
  for (const section of project.sections) {
    const old = sections.get(section.id);
    if (!old) continue;
    const { plannedAltitude, ...manual } = drafts[section.id] ?? draftFromSection(section);
    const { plannedAltitude: initialAltitude, ...initialManual } = draftFromSection(old);
    if ((altitudes[section.id] ?? plannedAltitude) !== initialAltitude) changes.add("高度");
    if (!sameProjectContent(manual, initialManual)) changes.add("表の手入力");
  }
  return [...changes];
}
