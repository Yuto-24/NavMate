import type { MapRoutePoint } from "./mapRouteDraft";
import type { RouteNode } from "./types";

function snapshotName(point: Pick<RouteNode, "reference_snapshot" | "name" | "latitude_deg" | "longitude_deg">): string {
  const ref = point.reference_snapshot;
  return ref && point.name === ref.name && point.latitude_deg === ref.latitude_deg
    && point.longitude_deg === ref.longitude_deg && ref.name_ja.trim() ? ref.name_ja : point.name;
}

export function routeNodeName(node: RouteNode): string {
  const ref = node.reference_snapshot;
  return ref && node.name_source === "GENERATED" && node.source === `REFERENCE:${ref.reference_id}`
    ? snapshotName(node) : node.name;
}

export function draftPointName(point: MapRoutePoint, original?: RouteNode): string {
  if (point.airport_id || point.name_source === "IMPORTED") return point.name;
  if (!point.original_node_id) return snapshotName(point);
  return original && point.original_node_id === original.id && point.name === original.name
    && point.reference_snapshot?.reference_id === original.reference_snapshot?.reference_id
    && point.latitude_deg === original.latitude_deg && point.longitude_deg === original.longitude_deg
    ? routeNodeName(original) : point.name;
}

export function routeEndpointName(nodes: readonly RouteNode[]) {
  const names = new Map<string, { original: string; display: string }>();
  for (const node of nodes) {
    const display = routeNodeName(node);
    if (display !== node.name) names.set(node.id, { original: node.name, display });
  }
  return (id: string | null, label: string): string => {
    const name = id && names.get(id);
    // As with route renaming, preserve compound boundaries such as "point / EOC".
    if (name && (label === name.original || label.startsWith(name.original + " / "))) {
      return name.display + label.slice(name.original.length);
    }
    return label;
  };
}
