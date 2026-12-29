import { validMapDraft, type MapRoutePoint } from "./mapRouteDraft";
import type { KeyValueStorage, PlatformCapabilities } from "./platform";
import type { PlanningForm } from "./forms";
import { initialPlanningForm, usableFuelGal, validDepartureTimeJst, validFlightDate } from "./forms";
import type { NavLogEditDrafts } from "./navLogEditing";
import type { Project, WorkingRecovery, NavSection, ArrivalPlan } from "./types";

export const SESSION_KEY = "autonavlog.working-session.v1";
export const RECOVERY_FAILED = "前回の作業を復元できなかったため、新規作業を開始しました。";
export interface PendingKmz { filename: string; contentBase64: string; candidates: string[] }
export interface CheckPointDraft {
  id: string | null; name: string; latitude: string; longitude: string; linkedSectionId: string;
}
export const emptyCheckPointDraft = (): CheckPointDraft => ({
  id: null, name: "", latitude: "", longitude: "", linkedSectionId: "",
});
export interface NodeNameDraft { id: string | null; name: string }
interface ProjectDraft {
  id: string;
  sections: Pick<NavSection, "id" | "phase" | "planned_altitude_ft_msl">[];
  arrival: Pick<ArrivalPlan, "altitude_mode" | "manual_vrep_altitude_ft_msl" | "manual_override_reason"> | null;
}
export function projectDraft(project: Project | null): ProjectDraft | null {
  if (!project) return null;
  const arrival = project.metadata.ui_state?.arrival_plan;
  return {
    id: project.id,
    sections: project.sections.map(({ id, phase, planned_altitude_ft_msl }) => ({ id, phase, planned_altitude_ft_msl })),
    arrival: arrival ? {
      altitude_mode: arrival.altitude_mode,
      manual_vrep_altitude_ft_msl: arrival.manual_vrep_altitude_ft_msl,
      manual_override_reason: arrival.manual_override_reason,
    } : null,
  };
}
export function restoreProjectDraft(project: Project, draft: ProjectDraft): Project {
  const sections = new Map(draft.sections.map(section => [section.id, section]));
  const arrival = project.metadata.ui_state?.arrival_plan;
  return { ...project,
    sections: project.sections.map(section => ({ ...section, ...sections.get(section.id) })),
    metadata: { ...project.metadata, ui_state: {
      ...project.metadata.ui_state,
      ...(arrival && draft.arrival ? { arrival_plan: { ...arrival, ...draft.arrival } } : {}),
    } },
  };
}

export function restoreArrivalInputs(session: ApplicationSession, project: Project): ApplicationSession {
  const previous = session.working.project?.metadata?.ui_state?.arrival_plan;
  const pattern = project.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl;
  if (!previous || previous.selected_pattern_altitude_ft_msl != null || pattern == null) return session;

  const form = { ...session.form, destinationPatternAltitudeFtMsl: String(pattern) };
  const arrival = [...project.sections].sort((a, b) => a.sequence - b.sequence).at(-1);
  const oldArrival = session.working.project?.sections?.find(section => section.id === arrival?.id);
  if (!arrival || oldArrival?.planned_altitude_ft_msl === arrival.planned_altitude_ft_msl) {
    return { ...session, form };
  }
  const { id, planned_altitude_ft_msl } = arrival;
  const altitude = String(planned_altitude_ft_msl);
  const { projectDraft, altitudeInputs, navLogDrafts } = session;
  return {
    ...session, form,
    projectDraft: projectDraft && {
      ...projectDraft,
      sections: projectDraft.sections.map(section =>
        section.id === id ? { ...section, planned_altitude_ft_msl } : section),
    },
    altitudeInputs: { ...altitudeInputs, [id]: altitude },
    navLogDrafts: navLogDrafts[id]
      ? { ...navLogDrafts, [id]: { ...navLogDrafts[id], plannedAltitude: altitude } }
      : navLogDrafts,
  };
}

export interface VorColumn {
  id: number;
  stationIdentifier: string | null;
  automaticStationIdentifier?: string;
  automaticSelectionKey?: string;
}
export interface SessionContinuation {
  id: string;
  token: string;
  next: WorkingRecovery;
  previous?: WorkingRecovery;
}
export interface ApplicationSession {
  editingRouteProjectId?: string | null;
  pendingImportDraft?: boolean;
  selectedImportCandidate?: string;
  mapRouteDraft?: MapRoutePoint[];
  returnDepartureId?: string;
  legacyRouteInput?: boolean;
  vorColumns: VorColumn[];
  checkPointDraft: CheckPointDraft;
  nodeNameDraft: NodeNameDraft;
  version: 1;
  working: WorkingRecovery;
  continuation?: SessionContinuation;
  recoveryKey?: string;
  form: PlanningForm;
  altitudeInputs: Record<string, string>;
  navLogDrafts: NavLogEditDrafts;
  projectDraft: ProjectDraft | null;
  calculationInputsAreLocallyCurrent: boolean;
  pastedKml: string;
  projectName: string;
  selectedProjectId: string;
  pendingKmz: PendingKmz | null;
  selectedKmzDocument: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown) => record(value) && Object.values(value).every(v => typeof v === "string");

// Validate representation, not input validity: empty, incomplete and out-of-range text is work.
export function decodeSession(raw: string): ApplicationSession {
  const value: unknown = JSON.parse(raw);
  if (record(value) && record(value.form) && !("eocOneMinute" in value.form)) {
    value.form.eocOneMinute = true;
  }
  // Pre-VOR working sessions remain AIRPORT mode; retain raw unfinished inputs.
  if (record(value) && record(value.form) && !("departureOrigin" in value.form)) {
    value.form.departureOrigin = "AIRPORT";
  }
  // Older sessions already contain a working choice; never replace it with a new default.
  if (record(value) && record(value.form) && !("departureOriginExplicit" in value.form)) {
    value.form.departureOriginExplicit = true;
  }
  if (!record(value) || value.version !== 1 || !record(value.working) ||
      value.working.version !== 1 || !record(value.form) ||
      !Object.entries(initialPlanningForm()).every(([key, seed]) => typeof (value.form as Record<string, unknown>)[key] === typeof seed) ||
      !["AIRPORT", "VOR"].includes(String(value.form.departureOrigin)) ||
      !strings(value.altitudeInputs) || !record(value.navLogDrafts) ||
      !Object.values(value.navLogDrafts).every(draft => record(draft) &&
        typeof draft.plannedAltitude === "string" &&
        ["temperatureByPhase", "tasByPhase", "windDirectionByPhase", "windSpeedByPhase"].every(key => strings(draft[key]))) ||
      !Array.isArray(value.vorColumns) || !value.vorColumns.every(column => record(column) &&
        typeof column.id === "number" && (column.stationIdentifier === null || typeof column.stationIdentifier === "string") &&
        (column.automaticStationIdentifier === undefined || typeof column.automaticStationIdentifier === "string") &&
        (column.automaticSelectionKey === undefined || typeof column.automaticSelectionKey === "string")) ||
      !record(value.checkPointDraft) ||
      !(value.checkPointDraft.id === null || typeof value.checkPointDraft.id === "string") ||
      !["name", "latitude", "longitude", "linkedSectionId"].every(key => typeof (value.checkPointDraft as Record<string, unknown>)[key] === "string") ||
      !record(value.nodeNameDraft) || typeof value.nodeNameDraft.name !== "string" ||
      !(value.nodeNameDraft.id === null || typeof value.nodeNameDraft.id === "string") ||
      typeof value.calculationInputsAreLocallyCurrent !== "boolean" ||
      !["pastedKml", "projectName", "selectedProjectId", "selectedKmzDocument"].every(key => typeof value[key] === "string") ||
      !(value.pendingKmz === null || (record(value.pendingKmz) &&
        typeof value.pendingKmz.filename === "string" && typeof value.pendingKmz.contentBase64 === "string" &&
        Array.isArray(value.pendingKmz.candidates) && value.pendingKmz.candidates.every(v => typeof v === "string"))) ||
      !(value.projectDraft === null || (record(value.projectDraft) &&
        record(value.working.project) && value.projectDraft.id === value.working.project.id &&
        (value.projectDraft.arrival === null || (record(value.projectDraft.arrival) &&
          ["STANDARD_DISTANCE_RULE", "MANUAL_NON_STANDARD_ENTRY"].includes(String(value.projectDraft.arrival.altitude_mode)) &&
          (value.projectDraft.arrival.manual_vrep_altitude_ft_msl === null || typeof value.projectDraft.arrival.manual_vrep_altitude_ft_msl === "number") &&
          (value.projectDraft.arrival.manual_override_reason === null || typeof value.projectDraft.arrival.manual_override_reason === "string"))) &&
        Array.isArray(value.projectDraft.sections) && value.projectDraft.sections.every(section =>
          record(section) && typeof section.id === "string" && typeof section.planned_altitude_ft_msl === "number" &&
          ["CLIMB", "CRUISE", "DESCENT", "VISUAL_ARRIVAL"].includes(String(section.phase)))))) {
    throw new Error("Incompatible working session");
  }
  if (value.selectedImportCandidate !== undefined && typeof value.selectedImportCandidate !== "string") throw new Error("Incompatible import selection");
  if (value.pendingImportDraft !== undefined && (typeof value.pendingImportDraft !== "boolean" ||
      (value.pendingImportDraft && value.working.project !== null))) throw new Error("Incompatible import draft");
  if (value.legacyRouteInput !== undefined && typeof value.legacyRouteInput !== "boolean") throw new Error("Incompatible route input mode");
  if (value.editingRouteProjectId != null && (!record(value.working.project) ||
      value.editingRouteProjectId !== value.working.project.id)) throw new Error("Incompatible route edit");
  if (value.mapRouteDraft !== undefined && (!validMapDraft(value.mapRouteDraft) ||
      (value.working.project !== null && value.mapRouteDraft.length > 0 && !value.editingRouteProjectId))) {
    throw new Error("Incompatible Map Route Draft");
  }
  const session = value as unknown as ApplicationSession;
  if (session.returnDepartureId !== undefined && (typeof session.returnDepartureId !== "string" ||
      session.working.project !== null || session.mapRouteDraft?.[0]?.id !== session.returnDepartureId ||
      !validFlightDate(session.form.flightDate) || !validDepartureTimeJst(session.form.departureTimeJst) ||
      usableFuelGal(session.form) === null || session.form.runUpIncluded)) throw new Error("Incompatible return departure");
  return session;
}

export function readSession(platform: PlatformCapabilities["session"]): { session?: ApplicationSession; failed?: boolean } {
  try {
    // sessionStorage may be cloned by window.open/duplicate. Only reload may adopt it.
    if (!platform.isReload()) {
      platform.storage.removeItem(SESSION_KEY);
      return {};
    }
    const raw = platform.storage.getItem(SESSION_KEY);
    return raw === null ? {} : { session: decodeSession(raw) };
  } catch {
    try { platform.storage.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
    return { failed: true };
  }
}
// A render can still publish the predecessor while the IndexedDB transaction is
// in flight. Keep its candidate in the same tab/account slot until the ID advances.
const staged = new WeakMap<KeyValueStorage, { continuation: SessionContinuation; sources: string[] }>();
export function restoreContinuation(storage: KeyValueStorage, source: SessionContinuation, next: WorkingRecovery) {
  staged.set(storage, { continuation: { id: source.id, token: source.token, next }, sources: [source.id] });
}
export function stagedSources(storage: KeyValueStorage, projectId: string) {
  const pending = staged.get(storage);
  return pending?.continuation.next.project?.id === projectId ? pending.sources : undefined;
}
export function stageContinuation(storage: KeyValueStorage, id: string, token: string, next: WorkingRecovery) {
  // While the UI still shows the predecessor, keep the last committed candidate
  // alongside the pending write. A failed attempt must not become the fallback.
  const pending = staged.get(storage);
  const previous = [pending?.continuation.next, pending?.continuation.previous].find(
    candidate => candidate?.project?.id === id && candidate.durableToken === token);
  const source = pending && previous ? pending : undefined;
  const continuation = source
    ? { id: source.continuation.id, token: source.continuation.token, next, previous }
    : { id, token, next };
  const sources = source?.sources ?? [id];
  staged.set(storage, { continuation, sources: next.project?.id !== id && !sources.includes(id) ? [...sources, id] : sources });
  let persisted: SessionContinuation | undefined;
  let recoveryKey: string | undefined;
  try {
    const raw = storage.getItem(SESSION_KEY);
    if (!raw) return;
    const session = decodeSession(raw);
    if (session.working.project?.id !== continuation.id || session.working.durableToken !== continuation.token) return;
    persisted = session.continuation;
    recoveryKey = session.recoveryKey;
    storage.setItem(SESSION_KEY, JSON.stringify({ ...session, continuation }));
    if (next.project && next.durableToken) return [{ id: next.project.id, token: next.durableToken }];
  } catch {
    if (!persisted && typeof recoveryKey === "string" && recoveryKey) {
      return [{ id: continuation.id, token: continuation.token, recoveryKey }];
    }
    if (previous && persisted?.id === continuation.id && persisted.token === continuation.token) {
      return [persisted.next, persisted.previous].flatMap(candidate =>
        candidate?.project?.id && candidate.durableToken ? [{ id: candidate.project.id, token: candidate.durableToken }] : []);
    }
  }
}

export function writeSession(session: ApplicationSession, storage: KeyValueStorage): boolean {
  try {
    const pending = staged.get(storage)?.continuation;
    const keep = pending && pending.id === session.working.project?.id && pending.token === session.working.durableToken;
    // Two tabs can start from the same project and token. Bind recovery before the first successor write.
    const recoveryKey = session.working.durableToken ? crypto.randomUUID?.() : undefined;
    storage.setItem(SESSION_KEY, JSON.stringify({ ...session, recoveryKey, ...(keep && { continuation: pending }) }));
    if (!keep) staged.delete(storage);
    return true;
  }
  catch { return false; }
}
export function clearSession(storage: KeyValueStorage): void {
  storage.removeItem(SESSION_KEY);
  staged.delete(storage);
}
