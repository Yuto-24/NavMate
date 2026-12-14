import geographiclib from "geographiclib-geodesic";
import { balloonReleaseRings, textFitsQCircle } from "./notamPresentation";
import type { AipAirspace } from "./aipAirspace";
import { assessNotamRoute, routeClearOfRing, samePoint, type NotamCandidate,
  type NotamCoordinate, type NotamGeometry } from "./notamRoute";

// Verified AIP AD 2.17 / AD 2.18 mapping of service, airport and both
// portions of the official approach control area. Never infer it from Q radius.
const approachServices = [{ airport: "RJTU", name: "UTSUNOMIYA", frequency: 362.3, layer: "Approach_control_area_MIL", partitions: 2 }] as const;

function knownRouteEndpoints(endpoints: readonly (string | undefined)[]) {
  return endpoints.length === 2 && endpoints.every(code => /^(?:RJ|RO)[A-Z]{2}$/.test(code ?? ""));
}

function qFields(notice: NotamCandidate, scope: RegExp) {
  const q = notice.source?.q?.split("/");
  if (q?.length !== 8 || q[0] !== "RJJJ" || !scope.test(q[4]!)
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
  return { code: q[1], atQ, qRadius, parts: q };
}

function facilityFields(notice: NotamCandidate) {
  return qFields(notice, /^AE$/);
}

export const distantQMarginNm = 50;

function vorStations(aip: AipAirspace | null | undefined, name: string, id?: string) {
  return aip?.facilityLayers?.find(layer => layer.id === "RADIO_NAVIGATION_AIDS")?.data.features
    .filter(f => {
      const attrs = f.properties?.source_attributes;
      return attrs && (!id || attrs.ID === id) && String(attrs.NAME ?? "").trim().toUpperCase() === name
        && /^VOR\/DME\b/i.test(String(attrs.TYPE));
    });
}

// Only collapse exact facility templates with matching AIP evidence. These
// airport scopes are not eligible for the general warning-area rule.
function distantFacilityPoint(notice: NotamCandidate, airport: string, code: string,
  aip?: AipAirspace | null, used?: readonly string[]): NotamCoordinate | null {
  if (!aip?.facilityLayers || airport === "RJJJ") return null;
  const body = notice.text.trim().replace(/\s+/g, " ").toUpperCase();
  const tacan = /^([A-Z0-9 -]+?) TACAN\/([A-Z]{2,4}) U\/S(?: DUE TO MAINT)?\.?$/.exec(body);
  const radar = /^RADAR SER RESTRICTED FOR AROUND (R[JO][A-Z]{2}) DUE TO [A-Z -]+ AIR-RTE-SURVEILLANCE RADAR MAINT(?: RMK: DLA EXP WHEN TFC CONGESTED)?\.?$/.exec(body);
  const radio = /^[A-Z -]+ RADAR \d{3}\.\d{1,3}MHZ U\/S DUE TO MAINT\.?$/.test(body);
  let matches: AipAirspace["layers"][number]["data"]["features"] | undefined = undefined;
  if (code === "QNNAS" && tacan && used) {
    if (used.some(value => value.toUpperCase().includes(tacan[1]!)
      || value.toUpperCase().split(/[^A-Z0-9]+/).includes(tacan[2]!))) return null;
    matches = aip.facilityLayers.find(layer => layer.id === "RADIO_NAVIGATION_AIDS")?.data.features
      .filter(f => {
        const a = f.properties?.source_attributes;
        return a?.ID === tacan[2] && a?.NAME === tacan[1] && /^TACAN\b/i.test(String(a?.TYPE));
      });
  } else if ((code === "QSPLT" && radar?.[1] === airport) || (code === "QCAAS" && radio)) {
    matches = aip.facilityLayers.find(layer => layer.id === "AERODROME_REFERENCE_POINT")?.data.features
      .filter(f => f.properties?.source_attributes?.ICAO_ID === airport);
  }
  if (matches?.length !== 1 || matches[0]!.geometry.type !== "Point") return null;
  const [lon, lat] = matches[0]!.geometry.coordinates;
  return Number.isFinite(lat) && Number.isFinite(lon) ? [lat!, lon!] : null;
}

export function isHighFlightLevelOnly(notice: NotamCandidate): boolean {
  const lower = /^FL\s*(\d{3})$/i.exec(notice.source?.f?.trim() ?? "");
  if (!lower || Number(lower[1]) < 130 || lower[1] === "999") return false;
  const upper = notice.source?.g?.trim();
  if (upper && !/^UNL$/i.test(upper)) {
    const end = /^FL\s*(\d{3})$/i.exec(upper);
    if (!end || Number(end[1]) < Number(lower[1])) return false;
  }
  if (notice.source?.q) {
    const fields = qFields(notice, /^[AEWK]+$/);
    if (!fields || fields.parts[5] !== lower[1] || Number(fields.parts[6]) < Number(lower[1])) return false;
  }
  return !/\b(?:GND|SFC|FL\s*(?:0\d\d|1[012]\d))\b|\b\d+\s*FT\s*(?:AMSL|AGL)\b/i.test(notice.text);
}

function domesticRouteClearOfBoundary(route: readonly NotamCoordinate[], aip?: AipAirspace | null): boolean {
  // The pinned FIR layer consists of two connected LineStrings.
  const features = aip?.layers.find(layer => layer.id === "FIR")?.data.features;
  if (features?.length !== 2) return false;
  const lines = features.map(({ geometry }) => geometry.type === "LineString"
    ? geometry.coordinates.map(([lon, lat]): NotamCoordinate => [lat!, lon!]) : []);
  const [a, b] = lines;
  if (!a || !b || a.length < 2 || b.length < 2 || !samePoint(a.at(-1)!, b[0]!)) return false;
  return routeClearOfRing(route, [...a, ...b.slice(1)], 5 * 1852, true);
}

function unrelatedFlowControl(body: string, route: readonly NotamCoordinate[],
  endpoints: readonly (string | undefined)[], aip?: AipAirspace | null) {
  if (!knownRouteEndpoints(endpoints)) return false;
  const dest = /^FLOW CTL AS FLWS?, AREA: ATS RTE [A-Z0-9/]+ PROC: EXP DEP CLR TIME WILL BE ISSUED TO ACFT FOR ([A-Z]{4}) RMK: REF AIP ENR1\.9-1$/i.exec(body);
  if (dest) return !endpoints.includes(dest[1]!.toUpperCase());
  const boundary = /^FLOW CTL AT FIR BDRY AS FLWS?, RTE: [A-Z0-9/]+ ACFT: (?:NB|SB|EB|WB) (?:FOR )?ENTERING [A-Z]+ FIR PROC: (?:EXPANDED MILES IN TRAIL FOR SECTOR [A-Z]\d+|FL\d{3} NOT AVBL) AT [A-Z]{5}(?:(?:, ?| AND )[A-Z]{5})* RMK: REF AIP ENR1\.9-1$/i;
  return boundary.test(body) && domesticRouteClearOfBoundary(route, aip);
}

export function notamReviewCategory(notice: NotamCandidate, route: readonly NotamCoordinate[] = [],
  endpoints: readonly (string | undefined)[] = [], aip?: AipAirspace | null) {
  const body = notice.text.trim().replace(/\s+/g, " ");
  if (/^(?:[A-Z -]+ )?TEMPO TRAINING AREA ACT AS FLWS?\b/i.test(body)) return "training";
  if (/^(?:CDR ARE ESTABLISHED AS FLWS?\b|(?:(?:EAST|WEST)BOUND )?PACOTS TRACKS?\b)/i.test(body)) return "routes";
  if (notice.source?.a === "RJJJ" && qFields(notice, /^E$/)?.code === "QPFCA"
    && notice.location.kind !== "geographic" && unrelatedFlowControl(body, route, endpoints, aip)) return "routes";
  return "broad";
}

// Presentation only. Keep the notice in the report even if the Q circle is far away.
export function isDistantQNotice(notice: NotamCandidate, route: readonly NotamCoordinate[],
  endpoints: readonly (string | undefined)[], aip?: AipAirspace | null, used?: readonly string[]): boolean {
  if (!knownRouteEndpoints(endpoints) || notice.location.kind === "geographic") return false;
  const airport = notice.source?.a?.trim().toUpperCase() ?? "";
  if (!/^R[JO][A-Z]{2}$/.test(airport) || endpoints.includes(airport)
    || notice.text.toUpperCase().split(/[^A-Z0-9]+/).some(word => endpoints.includes(word))) return false;
  const fields = qFields(notice, /^(?:A?W|AE)$/);
  if (!fields) return false;
  const { atQ, qRadius, parts } = fields;
  if (!/^(?:I|V|IV)$/.test(parts[2]!)
    || !/^(?:NBO|BO|B|M)$/.test(parts[3]!)) return false;
  if (!qRadius || Number(parts[5]) > Number(parts[6])) return false;
  if (qRadius === 999) {
    if (parts[4] !== "W" || parts[1] !== "QWLLW" || airport !== "RJJJ") return false;
    const rings = balloonReleaseRings(notice.text);
    return !!rings && rings.every(ring => routeClearOfRing(route, ring, distantQMarginNm * 1852, false));
  }
  const distant = (at: NotamCoordinate, radiusM: number) =>
    assessNotamRoute(route, undefined, radiusM + distantQMarginNm * 1852)(
      notice, [{ kind: "point", at, radiusM: 0 }]).kind === "outside-corridor";
  const qMeters = qRadius * 1852;
  if (!distant(atQ, qMeters)) return false;
  if (parts[4] === "AE") {
    const point = distantFacilityPoint(notice, airport, parts[1]!, aip, used);
    if (!point) return false;
    const separation = geographiclib.Geodesic.WGS84.Inverse(...atQ, ...point).s12;
    return separation != null && separation <= qMeters && distant(point, qMeters);
  }
  if (!/^Q[RW][A-Z]{3}$/.test(parts[1]!)) return false;
  return textFitsQCircle(notice.text, atQ, qMeters, distant, (name, id, meters) => {
    const stations = vorStations(aip, name, id);
    if (stations?.length !== 1 || stations[0]!.geometry.type !== "Point") return null;
    const [lon, lat] = stations[0]!.geometry.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const at: NotamCoordinate = [lat!, lon!];
    return distant(at, meters) ? at : null;
  });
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
    features = vorStations(aip, name, id);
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
