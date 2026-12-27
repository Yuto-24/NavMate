import { ArrowUpDown, Pencil, Trash2 } from "lucide-react";
import { Button, IconButton } from "./ui";
import { planningRoutePaths } from "../planningRouteGeometry";
import { draftPointName } from "../routePointDisplay";
import rjfmReference from "../../../data/reference/rjfm/rjfm-reference.json";
import { type ReactNode, type RefObject, useMemo, useState } from "react";
import { clusterCandidates, referenceAirports, referencePoints, type ReferencePointSnapshot } from "../referencePoints";
import { CircleMarker, Marker, Polyline, Tooltip, useMapEvents } from "react-leaflet";
import { divIcon } from "leaflet";
import type { AirportOption, RouteNode } from "../types";
import { canConfirmMapDraft, canRenameDraftPoint, isIntermediatePoint, type MapRoutePoint } from "../mapRouteDraft";

const airportColors = new Map([
  ["RJFS", "#c54710"], ["RJFF", "#2053b6"], ["RJFU", "#7425a2"],
  ["RJFT", "#00716b"], ["RJFO", "#94254e"], ["RJFR", "#94254e"],
]);

function airportRingColor(codes: string[]) {
  const code = codes[0];
  if (!code) return "";
  // Compare airport identities, not colors: different airports can share a hue.
  return codes.some(other => other !== code) ? "#64748b"
    : airportColors.get(code) ?? `hsl(${(code.charCodeAt(2) * 41 + code.charCodeAt(3) * 107) % 360} 72% 36%)`;
}

function markerCircles(kind: "airport" | "vrep" | "cluster", ringColor: string) {
  const radius = { airport: 13, vrep: 9.25, cluster: 15 }[kind];
  const ringRadius = kind === "vrep" ? 13 : 17;
  const inner = kind === "vrep" ? '<circle class="vrep-inner-ring" r="4.5" stroke="currentColor"/>' : "";
  const ring = ringColor
    ? `<circle r="${ringRadius + 1.5}" stroke="white" opacity=".7"/><circle class="airport-ring" r="${ringRadius}" stroke="${ringColor}" stroke-width="2" opacity=".7"/>`
    : "";
  return `<svg class="marker-circles" aria-hidden="true" width="40" height="40" viewBox="-20 -20 40 40" fill="none">
    <circle class="map-candidate-symbol" r="${radius}" stroke-width="${kind === "vrep" ? 1.5 : 2}"/>${inner}${ring}
  </svg>`;
}

const candidateIcons = new Map<string, ReturnType<typeof divIcon>>();
function candidateIcon(kind: "airport" | "vrep", selected: boolean, codes: string[]) {
  const ringColor = airportRingColor(codes);
  const className = `${kind}-draft-marker${selected ? " is-selected" : ""}`;
  const key = className + ringColor;
  const cached = candidateIcons.get(key);
  if (cached) return cached;
  const icon = divIcon({
    className,
    html: markerCircles(kind, ringColor) + (kind === "airport" ? '<span aria-hidden="true">✈</span>' : ""),
    // Keep a usable hit area around the smaller, centered map symbol.
    iconSize: [28, 28], iconAnchor: [14, 14],
  });
  candidateIcons.set(key, icon);
  return icon;
}
export type MapAirport = Pick<AirportOption, "id" | "icao" | "name" | "latitudeDeg" | "longitudeDeg">;
export interface MapRouteBuilderProps {
  importFitCoordinates?: [number, number][] | null;
  points: MapRoutePoint[];
  airports: MapAirport[];
  busy: boolean;
  onAirport: (airport: MapAirport) => void;
  onReference: (reference: ReferencePointSnapshot) => void;
  onPoint: (latitude: number, longitude: number) => void;
  onNamedPoint: (name: string, latitude: number, longitude: number) => void;
  originalNodes?: ReadonlyMap<string, RouteNode>;
  renameTarget: { id: string; ref: RefObject<HTMLButtonElement | null> } | null;
  onEditName: (id: string, name: string) => void;
  onMove: (id: string, offset: -1 | 1) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onConfirm: () => void;
}
export function MapDraftLayers({ points, originalNodes, airports, busy, onAirport, onReference, onPoint, onNamedPoint }: MapRouteBuilderProps) {
  const [zoom, setZoom] = useState<number | null>(null);
  const map = useMapEvents({
    zoomend: () => setZoom(map.getZoom()),
    click: event => {
      if (!busy && points.length > 0 && points.length < 500) onPoint(event.latlng.lat, event.latlng.wrap().lng);
    },
  });
  const routePaths = useMemo(() => planningRoutePaths(
    points.map(point => [point.latitude_deg, point.longitude_deg]),
  ), [points]);
  const currentZoom = zoom ?? map.getZoom();
  const omaru = rjfmReference.points.OMARU.position;
  const omaruSelected = points.some(point => point.latitude_deg === omaru.latitude_deg && point.longitude_deg === omaru.longitude_deg);
  const selectedIds = new Set(points.flatMap(point => point.airport_id ? [`airport:${point.airport_id}`]
    : point.reference_snapshot ? [point.reference_snapshot.reference_id] : []));
  type Candidate = { id: string; latitude: number; longitude: number; codes: string[]; airport?: MapAirport; reference?: ReferencePointSnapshot; routePoint?: boolean };
  const available = useMemo(() => new Set(airports.map(airport => airport.icao)), [airports]);
  const candidates = useMemo<Candidate[]>(() => [
    { id: "RJFM:OMARU", latitude: omaru.latitude_deg, longitude: omaru.longitude_deg, codes: [], routePoint: true },
    ...airports.map(airport => ({ id: `airport:${airport.id}`, latitude: airport.latitudeDeg, longitude: airport.longitudeDeg, codes: [airport.icao], airport })),
    ...referencePoints.flatMap(reference => {
      const codes = referenceAirports(reference, available);
      return codes.length ? [{ id: reference.reference_id, latitude: reference.latitude_deg,
        longitude: reference.longitude_deg, codes, reference }] : [];
    }),
  ], [airports, available]);
  if (omaruSelected) selectedIds.add("RJFM:OMARU");
  const groups = clusterCandidates(candidates.filter(candidate => !selectedIds.has(candidate.id)).map(candidate => ({
    ...candidate, ...map.project([candidate.latitude, candidate.longitude], currentZoom),
  })));
  // Selected reference markers use the saved selection, even if the master has changed.
  const selected = new Map<string, Candidate>();
  const customLabels = new Map<string, string[]>();
  for (const [index, point] of points.entries()) {
    const original = originalNodes?.get(point.original_node_id ?? "");
    const label = point.user_name ?? (original?.name_source === "USER" ? original.name : undefined);
    const markerId = point.airport_id ? `airport:${point.airport_id}` : point.reference_snapshot?.reference_id;
    if (markerId && label && canRenameDraftPoint(points, index)) {
      const labels = customLabels.get(markerId) ?? [];
      labels.push(label);
      customLabels.set(markerId, labels);
    }
    if (point.reference_snapshot) {
      const reference = point.reference_snapshot;
      selected.set(reference.reference_id, { id: reference.reference_id, latitude: point.latitude_deg, longitude: point.longitude_deg,
        codes: referenceAirports(reference, available), reference });
    } else if (point.airport_id) {
      const airport = airports.find(item => item.id === point.airport_id);
      if (airport) selected.set(`airport:${airport.id}`, { id: `airport:${airport.id}`, latitude: point.latitude_deg, longitude: point.longitude_deg, codes: [airport.icao], airport });
    }
  }
  if (omaruSelected) selected.set("RJFM:OMARU", { id: "RJFM:OMARU", latitude: omaru.latitude_deg, longitude: omaru.longitude_deg, codes: [], routePoint: true });
  const renderPoint = (candidate: Candidate) => {
    const { airport, reference, routePoint } = candidate;
    const title = routePoint ? "小丸" : airport ? `空港 ${airport.icao} ${airport.name}` : `VREP ${reference!.name} ${reference!.name_ja}`;
    const customLabel = customLabels.get(candidate.id)?.join(" / ");
    const icon = candidateIcon(airport ? "airport" : "vrep", selectedIds.has(candidate.id), candidate.codes);
    return <Marker key={candidate.id} icon={icon}
      position={[candidate.latitude, candidate.longitude]} title={title}
      bubblingMouseEvents={false} eventHandlers={{ click: () => {
        if (busy || points.length >= 500) return;
        if (airport) onAirport(airport);
        else if (points.length > 0 && routePoint) onNamedPoint("小丸", candidate.latitude, candidate.longitude);
        else if (points.length > 0 && reference) onReference(reference);
      } }}>
      {customLabel
        ? <Tooltip key="custom" className="route-map-label" permanent>{customLabel}</Tooltip>
        : <Tooltip key="catalog">{routePoint ? "小丸" : airport ? `${airport.icao} ${airport.name}` : `${reference!.name} ${reference!.name_ja}`}</Tooltip>}
    </Marker>;
  };
  return <>
    {routePaths.length > 0 && <Polyline className="planning-route-line" positions={routePaths} smoothFactor={0.5}
      pathOptions={{ color: "#173b5e", weight: 4 }} interactive={false} />}
    {points.filter(point => !point.airport_id && !point.reference_snapshot).map(point => <CircleMarker key={point.id}
      center={[point.latitude_deg, point.longitude_deg]} radius={6} interactive={false}
      pathOptions={{ color: "#173b5e", fillColor: "white", fillOpacity: 1 }}>
      <Tooltip className="route-map-label" permanent>{point.user_name ?? point.name}</Tooltip>
    </CircleMarker>)}
    {groups.map(group => group.length === 1 ? renderPoint(group[0]!) : <Marker key={group.map(point => point.id).join("|")}
      position={[group.reduce((sum, point) => sum + point.latitude, 0) / group.length, group.reduce((sum, point) => sum + point.longitude, 0) / group.length]}
      icon={divIcon({ className: "candidate-cluster",
        html: markerCircles("cluster", airportRingColor(group.flatMap(point => point.codes)))
          + `<span data-candidates="${group.map(point => point.id).join(" ")}">${group.length}</span>`,
        iconSize: [32, 32], iconAnchor: [16, 16] })}
      title={`${group.length}件の地点を拡大`} bubblingMouseEvents={false} eventHandlers={{ click: () => {
        map.fitBounds(group.map<[number, number]>(point => [point.latitude, point.longitude]), { padding: [45, 45], maxZoom: Math.min(map.getMaxZoom(), currentZoom + 3) });
      } }} />)}
    {[...selected.values()].map(renderPoint)}
  </>;
}
export function RouteDraftHeading() {
  return <div className="draft-mobile-heading"><h2>経路</h2><p>地図で経路を作成</p></div>;
}

export function RouteStrip({ originalNodes, points, airports, renameTarget, busy, onRemove, onEditName, onMove, onClear, onConfirm, children, confirmDisabled, retry }: MapRouteBuilderProps & { children?: ReactNode; confirmDisabled?: boolean; retry?: ReactNode }) {
  const names = points.map((point, index) => {
    const original = originalNodes?.get(point.original_node_id ?? "");
    if (canRenameDraftPoint(points, index)) return point.user_name ?? draftPointName(point, original);
    if (point.airport_id && original?.name_source === "USER") {
      return airports.find(airport => airport.id === point.airport_id)?.icao ?? point.airport_id;
    }
    return draftPointName(point, original);
  });
  const instruction = points.length
    ? "飛行順に地点を追加し、最後の空港で経路を確定してください。"
    : "地図をクリックし、経路を作成してください";
  return <div className="map-route-controls">
    <h2 className="draft-card-title" aria-label="経路作成">経路</h2>
    <p>{instruction}</p>
    <ol className="route-strip" aria-label="経路リスト">
      {points.map((point, index) => {
        const name = names[index]!;
        const editLabel = `${index + 1}番目の地点「${name}」の名前を変更`;
        const last = index === points.length - 1;
        const role = index === 0 ? "FROM" : last ? (point.airport_id ? "TO" : null) : index + 1;
        return <li className="timeline-stop" key={point.id}>
          <div className="timeline-node">
            <small className="timeline-node-kind">{role}</small>
            <div className="route-point-content">
              <span className="point-index" aria-hidden="true" />
              <div className="route-name-display">
                <strong>{name}</strong>
                {canRenameDraftPoint(points, index) &&
                  <IconButton tone="muted" className="route-name-edit" disabled={busy}
                    aria-label={editLabel} title={editLabel}
                    ref={renameTarget?.id === point.id ? renameTarget.ref : undefined}
                    onClick={() => onEditName(point.id, name)}>
                    <Pencil aria-hidden="true" size={15} />
                  </IconButton>}
              </div>
            </div>
            {index > 0 && <div className="timeline-actions">
              <IconButton tone="danger" disabled={busy} onClick={() => onRemove(point.id)}
                title="削除" aria-label={`${index + 1}番目の${name}を削除`}>
                <Trash2 size={16} aria-hidden="true" />
              </IconButton>
            </div>}
          </div>
          {isIntermediatePoint(points, index) && isIntermediatePoint(points, index + 1) &&
            <IconButton className="timeline-swap" tone="muted" disabled={busy} onClick={() => onMove(point.id, 1)}
              title="上下を入れ替え" aria-label={`${index + 1}番目の${name}と${index + 2}番目の${names[index + 1]}を入れ替え`}>
              <ArrowUpDown size={18} aria-hidden="true" />
            </IconButton>}
        </li>;
      })}
    </ol>
    {points.length >= 500 && <p role="status">経路は500地点までです。</p>}
    {children}
    <div className="map-route-actions">
      <Button variant="secondary" size="large" disabled={busy || points.length === 0} onClick={onClear}>経路をクリア</Button>
      <Button variant="action" size="large" disabled={busy || confirmDisabled || !canConfirmMapDraft(points)} onClick={onConfirm}>経路を確定</Button>
      {retry}
    </div>
  </div>;
}
