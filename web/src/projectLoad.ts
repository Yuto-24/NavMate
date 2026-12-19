import type { AirportOption, Project } from "./types";
import { emptyCheckPointDraft, projectDraft, type ApplicationSession } from "./applicationSession";
import { formFromProject } from "./forms";
import { applyDraftToSection, draftFromSection } from "./navLogEditing";

// Project metadata objects can arrive with different key order after validation.
export function sameProjectContent(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") return Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, normalize(item)]),
    );
    return value;
  };
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

export function sameProjectDraft(left: Project, right: Project): boolean {
  if (left === right) return true;
  const content = ({ updated_at, status, revision, selected_forecast_model, selected_forecast_run_id, metadata, ...project }: Project) => {
    const { sea, ui_state, ...inputs } = metadata;
    return { ...project, eoc_one_minute: project.eoc_one_minute ?? true, metadata: { ...inputs, ui_state: ui_state && {
      ...ui_state, calculated_against_fingerprint: undefined, defaults_review_fingerprint: undefined,
    } } };
  };
  return sameProjectContent(content(left), content(right));
}

type ProjectInputs = Pick<ApplicationSession, "form" | "altitudeInputs" | "navLogDrafts" |
  "projectName" | "projectDraft" | "checkPointDraft" | "nodeNameDraft">;

export function hasProjectInputChanges(
  session: ProjectInputs, current: Project, project: Project, airports: AirportOption[],
): boolean {
  const point = project.visual_references.find(item => item.id === session.checkPointDraft.id);
  const checkPoint = point ? { id: point.id, name: point.name, latitude: String(point.latitude_deg),
    longitude: String(point.longitude_deg), linkedSectionId: point.linked_section_id ?? "" } : emptyCheckPointDraft();
  if (!sameProjectContent(session.form, formFromProject(project, session.form, airports))
    || !sameProjectContent(session.projectDraft, projectDraft(project))
    || project.sections.some(section =>
      (session.altitudeInputs[section.id] !== undefined && session.altitudeInputs[section.id] !== String(section.planned_altitude_ft_msl))
      || (session.navLogDrafts[section.id] !== undefined && !sameProjectContent(session.navLogDrafts[section.id], draftFromSection(section))))
    || session.projectName !== project.name
    || !sameProjectContent(session.checkPointDraft, checkPoint)
    || Boolean(session.nodeNameDraft.id && session.nodeNameDraft.name !== project.route_nodes.find(node => node.id === session.nodeNameDraft.id)?.name)) return true;

  // The live form and NAV LOG drafts above take precedence over a previous
  // autosave when the user reverts an edit before its debounce has fired.
  const editedSections = (source: Project) => source.sections.map(section =>
    applyDraftToSection(section, session.navLogDrafts[section.id]));
  return !sameProjectDraft({ ...current,
    flight_date: project.flight_date, planned_departure_time_jst: project.planned_departure_time_jst,
    total_usable_fuel_gal: project.total_usable_fuel_gal, default_variation_deg_east: project.default_variation_deg_east,
    weather_mode: project.weather_mode, ftd_weather: project.ftd_weather,
    run_up_included: project.run_up_included, nose_fairing_enabled: project.nose_fairing_enabled,
    air_conditioning_enabled: project.air_conditioning_enabled, descent_rate_fpm: project.descent_rate_fpm,
    eoc_one_minute: project.eoc_one_minute ?? true,
    tgl_count: project.tgl_count, sections: editedSections(current),
  }, { ...project, sections: editedSections(project) });
}
