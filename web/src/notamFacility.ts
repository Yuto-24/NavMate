import geographiclib from "geographiclib-geodesic";
import type { AipAirspace } from "./aipAirspace";
import { assessNotamRoute, type NotamCandidate,
  type NotamCoordinate, type NotamGeometry } from "./notamRoute";

// Verified AIP AD 2.17 / AD 2.18 mapping of service, airport and both
// portions of the official approach control area. Never infer it from Q radius.
const approachServices = [{ airport: "RJTU", name: "UTSUNOMIYA", frequency: 362.3, layer: "Approach_control_area_MIL", partitions: 2 }] as const;

function knownRouteEndpoints(endpoints: readonly (string | undefined)[]) {
  return endpoints.length === 2 && endpoints.every(code => /^(?:RJ|RO)[A-Z]{2}$/.test(code ?? ""));
}

function facilityFields(notice: NotamCandidate) {
  const q = notice.source?.q?.split("/");
  if (q?.length !== 8 || q[0] !== "RJJJ" || q[4] !== "AE"
    || !/^[A-Z]+$/.test(q[2]!) || !/^[A-Z]+$/.test(q[3]!)
    || !/^\d{3}$/.test(q[5]!) || !/^\d{3}$/.test(q[6]!)) return null;
  const affected = /^(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})$/.exec(q[7] ?? "");
  if (!affected) return null;
  const [, latD, latM, ns, lonD, lonM, ew, radius] = affected;
  const qRadius = Number(radius);
  if (Number(latM) >= 60 || Number(lonM) >= 60) return null;
  const atQ: NotamCoordinate = [(Number(latD) + Number(latM) / 60) * (ns === "S" ? -1 : 1),
    (Number(lonD) + Number(lonM) / 60) * (ew === "W" ? -1 : 1)];
  if (Math.abs(atQ[0]) > 90 || Math.abs(atQ[1]) > 180) return null;
  return { code: q[1], atQ, qRadius };
}

// Match only a named GCA frequency outage, not general radar outages,
// combined services, or additional applicability in the free text.
export function isUnusedAirportGca(notice: NotamCandidate, endpoints: readonly (string | undefined)[]) {
  if (!knownRouteEndpoints(endpoints)) return false;
  const fields = facilityFields(notice);
  const airport = notice.source?.a?.trim().toUpperCase();
  if (fields?.code !== "QCAAS" || !/^(?:RJ|RO)[A-Z]{2}$/.test(airport ?? "")
    || airport === "RJJJ" || endpoints.includes(airport)) return false;
  const text = notice.text.trim();
  return !/\b(?:APP|APCH|ASR|RADAR|AND|OR|ALSO)\b/i.test(text) && /^[A-Z][A-Z0-9 -]*\s+GCA\s+FREQ\s+\d{3}\.\d{1,3}\s*MHZ\s+U\/S(?:\s+DUE TO (?:MAINT|TROUBLE))?\.?$/i.test(text);
}

export function isOutsidePublishedApproach(
  notice: NotamCandidate, route: readonly NotamCoordinate[],
  endpoints: readonly (string | undefined)[], aip: AipAirspace | null | undefined,
): boolean {
  if (!aip || !knownRouteEndpoints(endpoints)) return false;
  const fields = facilityFields(notice);
  if (fields?.code !== "QCAAS") return false;
  const airport = notice.source?.a?.trim().toUpperCase();
  if (!airport || endpoints.includes(airport)) return false;
  const named = /^([A-Z0-9 -]+?)\s+(?:APP|APCH)\s*\(\s*(\d{3}\.\d{1,3})\s*MHZ\s*\)\s+U\/S(?:\s+DUE TO (?:MAINT|TROUBLE))?\.?$/i.exec(notice.text.trim());
  const service = named && approachServices.find(s => s.airport === airport && s.name === named[1]!.toUpperCase() && s.frequency === Number(named[2]));
  if (!service) return false;
  const features = aip.layers.find(layer => layer.id === service.layer)?.data.features
    .filter(feature => String(feature.properties?.label ?? "").trim().toUpperCase() === service.name);
  if (!features || features.length !== service.partitions) return false;
  const shapes: NotamGeometry[] = [];
  for (const feature of features) {
    const geometry = feature.geometry;
    if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return false;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    if (!polygons.length) return false;
    for (const polygon of polygons) {
      const rings = polygon.map(ring => ring.map(([lon, lat]): NotamCoordinate => [lat!, lon!]));
      // Treat only exteriors as bounding evidence; holes do not remove coverage.
      if (!rings[0]) return false;
      shapes.push({ kind: "polygon", rings: [rings[0]] });
    }
  }
  // The caller has already retained anything positively matched by actual
  // NOTAM geometry. Include structured source geometry again for this bound.
  return assessNotamRoute(route)(notice, shapes).kind === "outside-corridor";
}

/** For list screening only. A threshold does not define service coverage. */
export function isDistantNotamFacility(
  notice: NotamCandidate, route: readonly NotamCoordinate[],
  endpoints: readonly (string | undefined)[], aip: AipAirspace | null | undefined,
  vorUse: readonly string[] | undefined,
): boolean {
  if (!aip?.facilityLayers || !knownRouteEndpoints(endpoints)) return false;
  const fields = facilityFields(notice);
  const airport = notice.source?.a?.trim().toUpperCase();
  if (!fields || !airport || !/^(?:RJ|RO)[A-Z]{2}$/.test(airport)
    || airport === "RJJJ" || endpoints.includes(airport)) return false;
  const { atQ, qRadius } = fields;
  if (qRadius === 0 || qRadius === 999) return false;
  const body = notice.text.trim();
  let features: AipAirspace["layers"][number]["data"]["features"] | undefined = undefined;
  let threshold: number;
  if (fields.code === "QCTAS" && /^RADAR SER NOT PROVIDED\s+DUE TO AP[- ]SURVEILLANCE RADAR TROUBLE\.?$/i.test(body)) {
    // For an airport-surveillance outage use the published airport reference,
    // and also retain anything overlapping the notice's own geographic bound.
    features = aip.facilityLayers.find(layer => layer.id === "AERODROME_REFERENCE_POINT")?.data.features
      .filter(f => f.properties?.source_attributes?.ICAO_ID === airport);
    threshold = 50;
  } else if (/^QNM(?:AS|CT)$/.test(fields.code ?? "") && vorUse) {
    const vor = /^([A-Z0-9 -]+?)\s+VOR\/DME\/([A-Z]{2,4})\s+(?:U\/S(?:\s+DUE TO (?:MAINT|TROUBLE))?|ON TEST,\s*DO NOT USE DUE TO MAINT(?:,FLTCK)?)(?:\s+RMK:\s*\(1\)FALSE INDICATIONS POSSIBLE\s+\(2\)SEE AIP SUP \d+\/\d{2})?\.?$/i.exec(body);
    if (!vor) return false;
    const id = vor[2]!.toUpperCase();
    const name = vor[1]!.toUpperCase();
    const idToken = new RegExp("(?:^|[^A-Z0-9])" + id + "(?:$|[^A-Z0-9])", "i");
    if (vorUse.some(item => idToken.test(item) || item.toUpperCase().includes(name))) return false;
    features = aip.facilityLayers.find(layer => layer.id === "RADIO_NAVIGATION_AIDS")?.data.features
      .filter(f => f.properties?.source_attributes?.ID === id
        && String(f.properties.source_attributes.NAME).trim().toUpperCase() === name
        && /^VOR\/DME\b/i.test(String(f.properties.source_attributes.TYPE)));
    threshold = 100;
  } else return false;
  if (features?.length !== 1 || features[0]!.geometry.type !== "Point") return false;
  const [lon, lat] = features[0]!.geometry.coordinates;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  const at: NotamCoordinate = [lat!, lon!];
  // Guard against a mismatched published point. Q is not substituted for
  // the published point or treated as an exact service boundary.
  const qBound: NotamGeometry = { kind: "point", at: atQ, radiusM: qRadius * 1852 };
  const distance = geographiclib.Geodesic.WGS84.Inverse(at[0], at[1], atQ[0], atQ[1]).s12;
  if (distance == null || !Number.isFinite(distance) || distance > qBound.radiusM) return false;
  return assessNotamRoute(route, undefined, threshold * 1852)(notice, [
    { kind: "point", at, radiusM: 0 }, qBound,
  ]).kind === "outside-corridor";
}
