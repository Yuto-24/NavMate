import geographiclib from "geographiclib-geodesic";

export type NotamCoordinate = readonly [latitude: number, longitude: number];

export type NotamGeometry =
  | { kind: "point"; at: NotamCoordinate; radiusM: number }
  | { kind: "line"; coordinates: readonly NotamCoordinate[] }
  | { kind: "polygon"; rings: readonly (readonly NotamCoordinate[])[] };

export type NotamLocation =
  | { kind: "geographic"; geometries: readonly NotamGeometry[]; positiveOnly?: boolean }
  | { kind: "unresolved"; reason: "missing" | "unsupported" | "aerodrome" | "navigation-aid" | "wide-area" };

export type NotamValidity = {
  startUtc: string | null;
  end: { kind: "fixed" | "estimated"; utc: string } | { kind: "permanent" | "unknown" };
  /** Daily/recurring schedules are retained in the notice, not used to exclude it. */
  schedule?: string;
};

export type NotamSource = { header: string } & Partial<Record<"q" | "a" | "b" | "c" | "d" | "f" | "g", string>>;

export type NotamCandidate = {
  id: string;
  text: string;
  source?: NotamSource;
  areaText?: string;
  altitudeText?: string;
  validity: NotamValidity;
  location: NotamLocation;
};

export type NotamResult =
  | { kind: "in-corridor" }
  | { kind: "manual-review"; reason: "missing" | "unsupported" | "aerodrome" | "navigation-aid" | "wide-area" | "boundary" }
  | { kind: "outside-corridor" | "outside-time" };

export type NotamFlightWindow = { fromUtc: string; toUtc: string };

const wgs84 = geographiclib.Geodesic.WGS84;
const corridorM = 5 * 1852;
const boundaryToleranceM = 0.25;
const positionMask = geographiclib.Geodesic.LATITUDE | geographiclib.Geodesic.LONGITUDE;
type Segment = { startXYZ: readonly [number, number, number]; length: number; position: (along: number) => NotamCoordinate };
type Overlap = "yes" | "no" | "uncertain";
type TopologyBudget = { remaining: number };

function validCoordinate([lat, lon]: NotamCoordinate): boolean {
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;
}

export function samePoint(a: NotamCoordinate, b: NotamCoordinate): boolean {
  return a[0] === b[0] && (a[1] === b[1] || Math.abs(a[1] - b[1]) === 360 || Math.abs(a[0]) === 90);
}

// A straight chord between WGS84 surface positions is a lower bound on their geodesic distance.
const ellipsoid = geographiclib.Constants.WGS84;
const eccentricitySquared = ellipsoid.f * (2 - ellipsoid.f);
function surfaceXYZ([lat, lon]: NotamCoordinate): Segment["startXYZ"] {
  const phi = lat * Math.PI / 180;
  const lambda = lon * Math.PI / 180;
  const sin = Math.sin(phi);
  const normal = ellipsoid.a / Math.sqrt(1 - eccentricitySquared * sin * sin);
  return [normal * Math.cos(phi) * Math.cos(lambda), normal * Math.cos(phi) * Math.sin(lambda),
    normal * (1 - eccentricitySquared) * sin];
}

function point(at: NotamCoordinate): Segment {
  return { startXYZ: surfaceXYZ(at), length: 0, position: () => at };
}

function segment(a: NotamCoordinate, b: NotamCoordinate): Segment {
  if (samePoint(a, b)) return point(a);
  const line = wgs84.InverseLine(a[0], a[1], b[0], b[1]);
  return {
    startXYZ: surfaceXYZ(a), length: line.s13,
    position(along) {
      if (along === 0) return a;
      if (along === line.s13) return b;
      const { lat2, lon2 } = line.Position(along, positionMask);
      return [lat2!, lon2!];
    },
  };
}

function segments(path: readonly NotamCoordinate[]): Segment[] {
  return path.slice(1).map((end, i) => segment(path[i]!, end));
}

function distance(a: NotamCoordinate, b: NotamCoordinate): number {
  return wgs84.Inverse(a[0], a[1], b[0], b[1]).s12!;
}

function compareSegments(a: Segment, b: Segment, radius: number, topology?: TopologyBudget): Overlap {
  if (topology && --topology.remaining < 0) return "uncertain";
  const [ax, ay, az] = a.startXYZ;
  const [bx, by, bz] = b.startXYZ;
  if (Math.hypot(ax - bx, ay - by, az - bz) > radius + a.length + b.length + 1e-6) return "no";
  if (radius > 0 && (a.length === 0 || b.length === 0)) {
    const [fix, leg] = a.length === 0 ? [a.position(0), b] : [b.position(0), a];
    if (distance(fix, leg.position(0)) <= radius + 1e-6
      || distance(fix, leg.position(leg.length)) <= radius + 1e-6) return "yes";
  }
  const pending = [{ a0: 0, a1: a.length, b0: 0, b1: b.length }];
  let unresolved = false;
  // Bound a single near-tangent comparison. Other edges and notices still get assessed.
  let subdivisions = 0;
  while (pending.length > 0) {
    if (++subdivisions > 25_000 || (topology && --topology.remaining < 0)) return "uncertain";
    const { a0, a1, b0, b1 } = pending.pop()!;
    const aMid = (a0 + a1) / 2;
    const bMid = (b0 + b1) / 2;
    const d = distance(a.position(aMid), b.position(bMid));
    if (!Number.isFinite(d)) return "uncertain";
    if (d <= radius + 1e-6) return "yes";

    // The triangle inequality gives a certified lower bound from arc lengths.
    // A narrow undecidable band is shown for review, not discarded as outside.
    const span = (a1 - a0 + b1 - b0) / 2;
    if (d - span > radius + 1e-6) continue;
    if (span <= boundaryToleranceM) {
      unresolved = true;
      continue;
    }
    if (a1 - a0 >= b1 - b0) {
      pending.push({ a0, a1: aMid, b0, b1 }, { a0: aMid, a1, b0, b1 });
    } else {
      pending.push({ a0, a1, b0, b1: bMid }, { a0, a1, b0: bMid, b1 });
    }
  }
  return unresolved ? "uncertain" : "no";
}

function comparePaths(route: readonly Segment[], target: readonly Segment[], radius: number, topology?: TopologyBudget): Overlap {
  let unresolved = false;
  for (const a of route) {
    for (const b of target) {
      const overlap = compareSegments(a, b, radius, topology);
      if (topology && topology.remaining < 0) return "uncertain";
      if (overlap === "yes") return "yes";
      if (overlap === "uncertain") unresolved = true;
    }
  }
  return unresolved ? "uncertain" : "no";
}

function bearing(at: NotamCoordinate, to: NotamCoordinate): number {
  return wgs84.Inverse(at[0], at[1], to[0], to[1]).azi1!;
}

function bearingDelta(from: number, to: number): number {
  return (to - from + 540) % 360 - 180;
}

function insideRing(
  at: NotamCoordinate, ring: readonly Segment[], perimeter: number,
): boolean | undefined {
  // A bounded regional ring has a short side, not a whole-Earth complement.
  // Avoid ambiguity at the inverse-geodesic cut locus on the opposite side.
  if (distance(at, ring[0]!.position(0)) > perimeter / 2) return false;
  let winding = 0;
  for (const edge of ring) {
    if (edge.length === 0) continue;
    const pending = [{ from: 0, to: edge.length }];
    while (pending.length) {
      const { from, to } = pending.pop()!;
      const midpoint = (from + to) / 2;
      const separation = distance(at, edge.position(midpoint));
      if (!Number.isFinite(separation)) return undefined;
      if (separation <= 2 * (to - from)) {
        // Resolve short, close portions instead of assuming the endpoint
        // bearings cannot wrap. At the numerical boundary, retain for review.
        if (to - from <= boundaryToleranceM) return undefined;
        pending.push({ from: midpoint, to }, { from, to: midpoint });
      } else {
        winding += bearingDelta(bearing(at, edge.position(from)), bearing(at, edge.position(to)));
      }
    }
  }
  if (!Number.isFinite(winding) || Math.abs(winding - Math.round(winding / 360) * 360) > 1) return undefined;
  return Math.abs(winding) > 180;
}

function ringMetrics(rings: readonly (readonly NotamCoordinate[])[]) {
  if (!rings.length || rings.some(ring => ring.length < 4 || !ring.every(validCoordinate)
    || !samePoint(ring[0]!, ring[ring.length - 1]!))) return null;
  const edges = rings.map(segments);
  const perimeters = edges.map(ring => ring.reduce((sum, edge) => sum + edge.length, 0));
  if (perimeters.some(p => !Number.isFinite(p) || p === 0 || p > 8_000_000)) return null;
  return { edges, perimeters };
}

export function validNotamRings(rings: readonly (readonly NotamCoordinate[])[]): boolean {
  const metrics = ringMetrics(rings);
  return !!metrics && validTopology(rings, metrics.edges, metrics.perimeters);
}

function validTopology(
  coordinates: readonly (readonly NotamCoordinate[])[], edges: readonly Segment[][],
  perimeters: readonly number[],
): boolean {
  const budget = { remaining: 30_000 };
  for (let ring = 0; ring < edges.length; ring++) {
    const path = coordinates[ring]!;
    const ringEdges = edges[ring]!;
    const count = ringEdges.length;
    // A duplicate vertex, zero-length edge, or a fold back over the preceding
    // edge does not define a simple ring. Canonicalize meridian/polar aliases.
    const vertices = path.slice(0, -1).map(([lat, lon]) =>
      `${lat},${Math.abs(lat) === 90 ? 0 : lon === 180 ? -180 : lon}`);
    if (new Set(vertices).size !== count) return false;
    for (let i = 0; i < count; i++) {
      const at = path[i]!;
      const corner = Math.abs(bearingDelta(bearing(at, path[(i + count - 1) % count]!), bearing(at, path[i + 1]!)));
      if (!Number.isFinite(corner) || corner < 1e-7) return false;
      for (let j = i + 2; j < count; j++) {
        if (i === 0 && j === count - 1) continue; // Closing edge shares the first vertex.
        if (compareSegments(ringEdges[i]!, ringEdges[j]!, 0, budget) !== "no") return false;
      }
    }
    if (ring === 0) continue;
    for (let other = 0; other < ring; other++) {
      if (comparePaths(ringEdges, edges[other]!, 0, budget) !== "no") return false;
      const inside = insideRing(path[0]!, edges[other]!, perimeters[other]!);
      if (inside !== (other === 0)) return false;
      if (other !== 0
        && insideRing(coordinates[other]![0]!, ringEdges, perimeters[ring]!) !== false) return false;
    }
  }
  return true;
}

// For grouping only. Confirm the entire path is on the requested side of
// a closed boundary and stays beyond its margin, even between waypoints.
export function routeClearOfRing(route: readonly NotamCoordinate[], ring: readonly NotamCoordinate[],
  marginM: number, requireInside: boolean): boolean {
  if (route.length < 2 || !route.every(validCoordinate) || ring.length < 4 || !ring.every(validCoordinate)
    || !samePoint(ring[0]!, ring.at(-1)!) || !(marginM > 0)) return false;
  const edges = segments(ring);
  const perimeter = edges.reduce((sum, edge) => sum + edge.length, 0);
  if (!Number.isFinite(perimeter) || !validTopology([ring], [edges], [perimeter])) return false;
  return comparePaths(segments(route), edges, marginM) === "no"
    && insideRing(route[0]!, edges, perimeter) === requireInside;
}

function geometryOverlap(
  route: readonly Segment[], routeStart: NotamCoordinate, geometry: NotamGeometry, pointCorridorM: number,
): Overlap | "unsupported" {
  if (geometry.kind === "point") {
    if (!validCoordinate(geometry.at) || !Number.isFinite(geometry.radiusM) || geometry.radiusM < 0) return "unsupported";
    return comparePaths(route, [point(geometry.at)], (geometry.radiusM === 0 ? pointCorridorM : corridorM) + geometry.radiusM);
  }
  if (geometry.kind === "line") {
    if (geometry.coordinates.length < 2 || !geometry.coordinates.every(validCoordinate)) return "unsupported";
    return comparePaths(route, segments(geometry.coordinates), corridorM);
  }
  const polygon = ringMetrics(geometry.rings);
  if (!polygon) return "unsupported";
  const { edges, perimeters } = polygon;
  // A bounded regional exterior fits within half its perimeter of its first vertex.
  // Exclude distant polygons before spending their own topology-validation allowance.
  if (comparePaths(route, [point(geometry.rings[0]![0]!)], corridorM + perimeters[0]! / 2) === "no") return "no";
  if (!validTopology(geometry.rings, edges, perimeters)) return "unsupported";
  const boundary = comparePaths(route, edges.flat(), corridorM);
  if (boundary !== "no") return boundary;
  // The route is connected and nowhere touches any polygon boundary; testing
  // its first point is sufficient, including when it lies entirely in a hole.
  const inside = insideRing(routeStart, edges[0]!, perimeters[0]!);
  if (inside === undefined) return "uncertain";
  if (!inside) return "no";
  for (let i = 1; i < edges.length; i++) {
    const inHole = insideRing(routeStart, edges[i]!, perimeters[i]!);
    if (inHole === undefined) return "uncertain";
    if (inHole) return "no";
  }
  return "yes";
}

function utcEpoch(value: string | null): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return null;
  const iso = new Date(epoch).toISOString();
  return value === iso || value === iso.replace(/\.000Z$/, "Z") ? epoch : null;
}

export function outsideTime(validity: NotamValidity, flight: NotamFlightWindow | undefined): boolean {
  if (!flight) return false;
  const from = utcEpoch(flight.fromUtc);
  const to = utcEpoch(flight.toUtc);
  if (from === null || to === null || to < from) return false;
  const start = utcEpoch(validity.startUtc);
  const end = validity.end.kind === "fixed" ? utcEpoch(validity.end.utc) : null;
  if (start !== null && end !== null && end < start) return false;
  // Inclusive comparisons: do not omit a notice exactly at either boundary.
  // EST is not necessarily an actual cancellation; an estimate alone is not a
  // reason to exclude an otherwise relevant notice.
  return (start !== null && start > to) || (end !== null && end < from);
}

/** Build once from the confirmed physical route, not its map rendering or NAV LOG legs. */
export function assessNotamRoute(
  route: readonly NotamCoordinate[], flight?: NotamFlightWindow, pointCorridorM = corridorM,
) {
  const routeSegments = route.length >= 2 && route.every(validCoordinate) ? segments(route) : [];
  const validRoute = routeSegments.length > 0 && routeSegments.every(s => Number.isFinite(s.length));
  return (notice: NotamCandidate, textGeometries: Iterable<NotamGeometry | "unsupported"> = []): NotamResult => {
    if (outsideTime(notice.validity, flight)) return { kind: "outside-time" };
    if (!validRoute) {
      return { kind: "manual-review", reason: "missing" };
    }
    const location = notice.location;
    let reason: "boundary" | "unsupported" | undefined;
    let assessed = false;
    const official = location.kind === "geographic" ? location.geometries : [];
    for (const shapes of [official, textGeometries]) {
      for (const geometry of shapes) {
        assessed = true;
        const match = geometry === "unsupported" ? geometry : geometryOverlap(routeSegments, route[0]!, geometry, pointCorridorM);
        if (match === "yes") return { kind: "in-corridor" };
        if (match === "unsupported") reason ??= "unsupported";
        if (match === "uncertain") reason = "boundary";
      }
    }
    if (!assessed) return { kind: "manual-review", reason: location.kind === "unresolved" ? location.reason : "missing" };
    return reason ? { kind: "manual-review", reason } : { kind: "outside-corridor" };
  };
}
