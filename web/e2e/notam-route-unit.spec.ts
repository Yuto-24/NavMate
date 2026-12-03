import { expect, test } from "@playwright/test";
import geographiclib from "geographiclib-geodesic";
import {
  assessNotamRoute,
  type NotamCandidate, type NotamCoordinate, type NotamGeometry, type NotamValidity,
} from "../src/notamRoute";

const wgs84 = geographiclib.Geodesic.WGS84;
const route: NotamCoordinate[] = [[31, 130], [31, 131]];
const line = wgs84.InverseLine(31, 130, 31, 131);
const center = line.Position(line.s13 / 2);
const fromCenter = (bearing: number, nm: number): NotamCoordinate => {
  const p = wgs84.Direct(center.lat2!, center.lon2!, bearing, nm * 1852);
  return [p.lat2!, p.lon2!];
};
const validity: NotamValidity = {
  startUtc: "2026-12-01T22:00:00Z", end: { kind: "fixed", utc: "2026-12-02T00:00:00Z" },
};
const notice = (geometry: NotamGeometry): NotamCandidate => ({
  id: "TEST-1", text: "Synthetic NOTAM", validity, location: { kind: "geographic", geometries: [geometry] },
});

test("NOTAM route checks both sides of the actual WGS84 leg and uses the impact radius", () => {
  const assess = assessNotamRoute(route);
  for (const side of [-90, 90]) {
    const bearing = center.azi2! + side;
    expect(assess(notice({ kind: "point", at: fromCenter(bearing, 4.99), radiusM: 0 })).kind).toBe("in-corridor");
    expect(assess(notice({ kind: "point", at: fromCenter(bearing, 5.01), radiusM: 0 })).kind).toBe("outside-corridor");
    expect(assess(notice({ kind: "point", at: fromCenter(bearing, 7), radiusM: 2.01 * 1852 })).kind)
      .toBe("in-corridor");
    expect(assess(notice({ kind: "point", at: fromCenter(bearing, 7), radiusM: 1.99 * 1852 })).kind)
      .toBe("outside-corridor");
    // A threshold result can be a verified overlap or an unresolved boundary, never outside.
    expect(assess(notice({ kind: "point", at: fromCenter(bearing, 5), radiusM: 0 })).kind)
      .not.toBe("outside-corridor");
  }
});

test("NOTAM geometry crossing the route matches even when all geometry vertices are outside the corridor", () => {
  const assess = assessNotamRoute(route);
  const north = fromCenter(0, 10);
  const south = fromCenter(180, 10);
  expect(assess(notice({ kind: "line", coordinates: [north, south] })).kind).toBe("in-corridor");
  expect(assess(notice({ kind: "line", coordinates: [[32, 130], [32, 132]] })).kind).toBe("outside-corridor");
  const a: NotamCoordinate = [31.3, 130.45];
  const b: NotamCoordinate = [31.3, 130.55];
  const c: NotamCoordinate = [30.7, 130.55];
  const d: NotamCoordinate = [30.7, 130.45];
  expect(assess(notice({ kind: "polygon", rings: [[a, b, c, d, a]] })).kind).toBe("in-corridor");
});

test("NOTAM polygon containment is distinct from boundary intersection, and respects holes", () => {
  const assess = assessNotamRoute(route);
  const box = (minLat: number, minLon: number, maxLat: number, maxLon: number): NotamCoordinate[] => [
    [minLat, minLon], [minLat, maxLon], [maxLat, maxLon], [maxLat, minLon], [minLat, minLon],
  ];
  const exterior = box(30, 129, 32, 132);
  const interior = box(30.5, 129.5, 31.5, 131.5);
  expect(assess(notice({ kind: "polygon", rings: [exterior] })).kind).toBe("in-corridor");
  expect(assess(notice({ kind: "polygon", rings: [exterior, interior] })).kind).toBe("outside-corridor");
  const north = box(33, 129, 34, 132);
  expect(assess(notice({ kind: "polygon", rings: [north] })).kind).toBe("outside-corridor");
});

test("NOTAM corridor follows bends, endpoints, and the antimeridian rather than an endpoint chord", () => {
  const assess = assessNotamRoute([[31, 130], [32, 130.5], [31, 131]]);
  expect(assess(notice({ kind: "point", at: [31, 130.5], radiusM: 0 })).kind).toBe("outside-corridor");
  expect(assess(notice({ kind: "point", at: [32, 130.5], radiusM: 0 })).kind).toBe("in-corridor");
  const pastDeparture = wgs84.Direct(31, 130, 270, 4 * 1852);
  expect(assess(notice({ kind: "point", at: [pastDeparture.lat2!, pastDeparture.lon2!], radiusM: 0 })).kind)
    .toBe("in-corridor");
  const crosses = assessNotamRoute([[31, 179.8], [31, -179.8]]);
  expect(crosses(notice({ kind: "point", at: [31, -180], radiusM: 0 })).kind).toBe("in-corridor");
  expect(crosses(notice({ kind: "point", at: [31, 0], radiusM: 0 })).kind).toBe("outside-corridor");
});

test("NOTAM missing or ambiguous impact geometry is retained for review", () => {
  const assess = assessNotamRoute(route);
  const base = notice({ kind: "point", at: [31, 160], radiusM: 0 });
  for (const reason of ["missing", "aerodrome", "navigation-aid", "wide-area", "unsupported"] as const) {
    expect(assess({ ...base, location: { kind: "unresolved", reason } })).toEqual({ kind: "manual-review", reason });
  }
  expect(assess(notice({ kind: "point", at: [91, 130], radiusM: 0 }))).toEqual({
    kind: "manual-review", reason: "unsupported",
  });
  expect(assess(notice({ kind: "polygon", rings: [[[31, 15], [31, 16], [32, 16], [32, 15]]] }))).toEqual({
    kind: "manual-review", reason: "unsupported",
  });
  expect(assessNotamRoute([])(base)).toEqual({ kind: "manual-review", reason: "missing" });
  if (base.location.kind !== "geographic") throw new Error("bad fixture");
  expect(assess({ ...base, location: { ...base.location, positiveOnly: true } }))
    .toEqual({ kind: "manual-review", reason: "unsupported" });
  const mixed = { ...base, location: { ...base.location, geometries: [
    ...base.location.geometries, { kind: "point", at: [31, 130], radiusM: 0 } as const,
  ] } };
  expect(assess(mixed).kind).toBe("in-corridor");
  expect(assess({ ...mixed, location: { ...mixed.location, positiveOnly: true } }).kind).toBe("in-corridor");
});

test("NOTAM validity uses only confirmed UTC bounds, never excludes EST/PERM or recurring schedules by inference", () => {
  const assess = assessNotamRoute(route, {
    fromUtc: "2026-12-02T00:00:00Z", toUtc: "2026-12-02T01:00:00Z",
  });
  const base = notice({ kind: "point", at: route[0]!, radiusM: 0 });
  const withEnd = (end: NotamValidity["end"]) => ({ ...base, validity: { ...validity, end } });
  expect(assess(base).kind).toBe("in-corridor");
  expect(assess(withEnd({ kind: "fixed", utc: "2026-12-01T23:59:59Z" })).kind).toBe("outside-time");
  expect(assess(withEnd({ kind: "estimated", utc: "2026-12-01T23:59:59Z" })).kind).toBe("in-corridor");
  expect(assess(withEnd({ kind: "permanent" })).kind).toBe("in-corridor");
  expect(assess(withEnd({ kind: "fixed", utc: "2026-11-31T23:59:59Z" })).kind).toBe("in-corridor");
  expect(assess({ ...base, validity: { startUtc: "2026-12-02T01:00:00Z", end: { kind: "unknown" } } }).kind)
    .toBe("in-corridor");
  expect(assess({ ...base, validity: { startUtc: "2026-12-02T01:00:01Z", end: { kind: "unknown" } } }).kind)
    .toBe("outside-time");
  expect(assess({ ...base, validity: { ...validity, schedule: "MON-FRI 2200-2300" } }).kind).toBe("in-corridor");
  expect(assessNotamRoute(route)(withEnd({ kind: "fixed", utc: "2026-12-01T21:59:59Z" })).kind)
    .toBe("in-corridor");
});

test("NOTAM invalid topology cannot exclude a notice from review", () => {
  const box = (south: number, west: number, north: number, east: number): NotamCoordinate[] => [
    [south, west], [south, east], [north, east], [north, west], [south, west],
  ];
  const assess = assessNotamRoute([[31, 130.4], [31, 131]]);
  const outsideHole = box(30.5, 130, 32.5, 131.5);
  const outer = box(30, 129, 32, 132);
  const inner = box(30.5, 130, 31.5, 131.5);
  for (const rings of [
    [outer, outsideHole],
    [outer, box(33, 130, 34, 131)],
    [outer, inner, box(30.6, 130.1, 31.4, 131.4)],
    [[[30, 129], [32, 132], [30, 132], [32, 129], [30, 129]] as NotamCoordinate[]],
  ]) {
    expect(assess(notice({ kind: "polygon", rings }))).toEqual({ kind: "manual-review", reason: "unsupported" });
  }
});

test("NOTAM geometry budget exhaustion retains unscreened notices", () => {
  const assess = assessNotamRoute(route, undefined, 0);
  expect(assess(notice({ kind: "point", at: [31, 140], radiusM: 0 }))).toEqual({
    kind: "manual-review", reason: "geometry-limit",
  });
});

test("NOTAM with untrusted validity and location is not hidden as expired", () => {
  const assess = assessNotamRoute(route, { fromUtc: "2026-12-02T22:00:00Z", toUtc: "2026-12-02T23:00:00Z" });
  const n: NotamCandidate = {
    id: "TIME-CONFLICT", text: "Source reported conflicting bounds",
    location: { kind: "unresolved", reason: "unsupported" },
    validity: { startUtc: null, end: { kind: "unknown" } },
  };
  expect(assess(n)).toEqual({ kind: "manual-review", reason: "unsupported" });
});
