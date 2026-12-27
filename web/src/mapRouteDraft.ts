import { validReferenceSnapshot, type ReferencePointSnapshot } from "./referencePoints";
import type { Project, AirportOption } from "./types";
export interface MapRoutePoint {
  id: string;
  original_node_id?: string;
  name: string;
  user_name?: string;
  name_source?: "GENERATED" | "IMPORTED";
  latitude_deg: number;
  longitude_deg: number;
  airport_id: string | null;
  reference_snapshot?: ReferencePointSnapshot | null;
}
export function validMapDraft(value: unknown): value is MapRoutePoint[] {
  if (!Array.isArray(value) || value.length > 500) return false;
  const ids = new Set<string>();
  return value.every(point => {
    if (!point || typeof point !== "object" || typeof point.id !== "string" || ids.has(point.id) ||
        (point.original_node_id !== undefined && typeof point.original_node_id !== "string") ||
        (point.name_source !== undefined && point.name_source !== "GENERATED" && point.name_source !== "IMPORTED") ||
        (point.user_name !== undefined && (typeof point.user_name !== "string" ||
          !point.user_name.trim() || [...point.user_name].length > 100)) ||
        typeof point.name !== "string" || !point.name.trim() ||
        (point.name.length > 100 && !point.original_node_id && point.name_source !== "IMPORTED") ||
        !Number.isFinite(point.latitude_deg) || Math.abs(point.latitude_deg) > 90 ||
        !Number.isFinite(point.longitude_deg) || Math.abs(point.longitude_deg) > 180 ||
        !(point.airport_id === null || typeof point.airport_id === "string" && point.airport_id.length > 0)) return false;
    if (point.reference_snapshot != null && (point.airport_id !== null ||
        !validReferenceSnapshot(point.reference_snapshot) ||
        (point.reference_snapshot.name !== point.name && !point.original_node_id) ||
        point.reference_snapshot.latitude_deg !== point.latitude_deg ||
        point.reference_snapshot.longitude_deg !== point.longitude_deg)) return false;
    ids.add(point.id);
    return true;
  }) && (value.length === 0 || Boolean(value[0].airport_id));
}
export function canConfirmMapDraft(points: MapRoutePoint[]): boolean {
  return points.length >= 2 && Boolean(points[0]?.airport_id && points.at(-1)?.airport_id);
}

export function canRenameDraftPoint(points: MapRoutePoint[], index: number): boolean {
  return index > 0 && index < points.length && (index < points.length - 1 || !points[index]!.airport_id);
}

export function isIntermediatePoint(points: MapRoutePoint[], index: number): boolean {
  return index > 0 && index < points.length - 1;
}

export function moveMapRoutePoint(points: MapRoutePoint[], id: string, offset: -1 | 1): MapRoutePoint[] {
  const index = points.findIndex(point => point.id === id);
  const target = index + offset;
  if (!isIntermediatePoint(points, index) || !isIntermediatePoint(points, target)) return points;
  const next = points.slice();
  next[index] = points[target]!;
  next[target] = points[index]!;
  return next;
}

export function nextWaypointName(points: MapRoutePoint[]): string {
  return `WP${1 + points.reduce((max, point) => Math.max(max, Number(/^WP(\d+)$/.exec(point.name)?.[1] ?? 0)), 0)}`;
}

export function routeDraftFromProject(project: Project, airports: AirportOption[]): MapRoutePoint[] {
  return [...project.route_nodes].sort((a, b) => a.sequence - b.sequence).map((node, index, nodes) => ({
    id: node.id, original_node_id: node.id, name: node.name,
    latitude_deg: node.latitude_deg, longitude_deg: node.longitude_deg,
    reference_snapshot: node.reference_snapshot,
    airport_id: index === 0 ? project.departure_airport_id : index === nodes.length - 1
      ? project.destination_airport_id : airports.find(airport =>
        airport.latitudeDeg === node.latitude_deg && airport.longitudeDeg === node.longitude_deg)?.id ?? null,
  }));
}
