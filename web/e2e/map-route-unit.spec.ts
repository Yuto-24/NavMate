import legacyHitotsuba from "../../tests/fixtures/vrep_legacy_hitotsuba.json" with { type: "json" };
import { expect, test } from "@playwright/test";
import { draftPointName, routeEndpointName, routeNodeName } from "../src/routePointDisplay";
import type { RouteNode } from "../src/types";
import { checkPointRuler } from "../src/checkPointRuler";
import { planningMapMaxZoom, planningRoutePaths } from "../src/planningRouteGeometry";
import { canConfirmMapDraft, canRenameDraftPoint, moveMapRoutePoint, nextWaypointName, validMapDraft, routeDraftFromProject } from "../src/mapRouteDraft";
const airport = { id: "a", name: "RJFM", latitude_deg: 31.8, longitude_deg: 131.4, airport_id: "RJFM" };
test("route occurrences, endpoint constraints and waypoint numbering", () => {
  const wp = { ...airport, id: "b", name: "WP7", airport_id: null };
  expect(canConfirmMapDraft([])).toBe(false);
  expect(canConfirmMapDraft([airport])).toBe(false);
  expect(canConfirmMapDraft([airport, wp])).toBe(false);
  expect(canConfirmMapDraft([airport, { ...airport, id: "c" }])).toBe(true);
  expect(validMapDraft([airport, wp, { ...airport, id: "c" }])).toBe(true);
  expect(canRenameDraftPoint([airport, wp], 0)).toBe(false);
  expect(canRenameDraftPoint([airport, wp], 1)).toBe(true);
  expect(canRenameDraftPoint([airport, airport], 1)).toBe(false);
  expect(canRenameDraftPoint([airport, airport, wp], 1)).toBe(true);
  expect(validMapDraft([airport, { ...wp, user_name: "🛩".repeat(100) }])).toBe(true);
  for (const user_name of [" ", "点".repeat(101), 1]) {
    expect(validMapDraft([airport, { ...wp, user_name }])).toBe(false);
  }
  expect(nextWaypointName([airport, wp])).toBe("WP8");
  expect(validMapDraft([airport, airport])).toBe(false);
  expect(validMapDraft([wp, airport])).toBe(false);
  expect(validMapDraft([airport, { ...wp, latitude_deg: NaN }])).toBe(false);
  expect(validMapDraft([airport, { ...wp, longitude_deg: 200 }])).toBe(false);
  expect(validMapDraft([airport, { ...wp, name: "x".repeat(100) }])).toBe(true);
  expect(validMapDraft([airport, { ...wp, name: "x".repeat(101) }])).toBe(false);
});


test("reorders intermediate waypoints up and down by occurrence while keeping FROM and TO fixed", () => {
  const first = { ...airport, id: "first", original_node_id: "original-first" };
  const waypoint = { ...airport, id: "via", name: "WP1", airport_id: null, latitude_deg: 32 };
  const second = { ...airport, id: "second", original_node_id: "original-second" };
  const last = { ...airport, id: "last" };
  const points = [airport, first, waypoint, second, last];
  const moved = moveMapRoutePoint(points, second.id, -1);
  expect(moved).toEqual([airport, first, second, waypoint, last]);
  expect(moved[2]).toBe(second);
  expect(points).toEqual([airport, first, waypoint, second, last]);
  expect(moveMapRoutePoint(moved, second.id, 1)).toEqual(points);
  expect(moveMapRoutePoint(points, airport.id, 1)).toBe(points);
  expect(moveMapRoutePoint(points, first.id, -1)).toBe(points);
  expect(moveMapRoutePoint(points, second.id, 1)).toBe(points);
  expect(moveMapRoutePoint(points, last.id, -1)).toBe(points);
  expect(moveMapRoutePoint(points, "missing", 1)).toBe(points);
});

test("confirmed draft preserves occurrence identities and leaves Project untouched", () => {
  const nodes = [
    { id: "first", sequence: 0, name: "FROM", latitude_deg: 31, longitude_deg: 131 },
    { id: "via", sequence: 1, name: "既存".repeat(100), latitude_deg: 32, longitude_deg: 130 },
    { id: "last", sequence: 2, name: "TO", latitude_deg: 31, longitude_deg: 131 },
  ];
  const project = { id: "project", route_nodes: nodes, departure_airport_id: "RJFM", destination_airport_id: "RJFM" } as import("../src/types").Project;
  const before = structuredClone(project);
  const draft = routeDraftFromProject(project, []);
  expect(draft.map(point => point.original_node_id)).toEqual(["first", "via", "last"]);
  expect(draft.map(point => point.airport_id)).toEqual(["RJFM", null, "RJFM"]);
  expect(validMapDraft(draft)).toBe(true);
  expect(draft[1]!.name).toBe(nodes[1]!.name);
  expect(validMapDraft(JSON.parse(JSON.stringify(draft)))).toBe(true);
  expect(validMapDraft(draft.map(point => ({ ...point, original_node_id: undefined })))).toBe(false);
  draft.splice(1, 1);
  expect(project).toEqual(before);
  expect(validMapDraft([{ ...airport, original_node_id: 42 }])).toBe(false);
});

import { clusterCandidates, referenceAirports, referencePoints, validReferenceSnapshot } from "../src/referencePoints";

test("#528 registered names follow the saved occurrence, including compound NAV LOG labels", () => {
  const ref = referencePoints.find(point => point.reference_id === "RJFM-VREP-HITOTSUBA")!;
  const node: RouteNode = { id: "first", sequence: 1, role: "WAYPOINT", name: ref.name,
    latitude_deg: ref.latitude_deg, longitude_deg: ref.longitude_deg, reference_snapshot: ref,
    name_source: "GENERATED", source: `REFERENCE:${ref.reference_id}` };
  const manual: RouteNode = { ...node, id: "second", name_source: "USER" };
  const label = routeEndpointName([node, manual]);
  expect(label(node.id, "Hitotsuba / EOC")).toBe("一ツ葉 / EOC");
  expect(label(node.id, "")).toBe("");
  expect(label(node.id, "EOC")).toBe("EOC");
  expect(label(null, "Hitotsuba")).toBe("Hitotsuba");
  expect(label(manual.id, "Hitotsuba")).toBe("Hitotsuba");
  for (const changed of [
    { name: "手動名" }, { latitude_deg: 32 }, { source: "MAP" }, { reference_snapshot: null },
    { reference_snapshot: { ...ref, name_ja: " " } },
  ]) {
    const point = { ...node, ...changed };
    expect(routeNodeName(point)).toBe(point.name);
  }
  const draft = { id: "draft", airport_id: null, name: ref.name, reference_snapshot: ref,
    latitude_deg: ref.latitude_deg, longitude_deg: ref.longitude_deg };
  expect(draftPointName(draft)).toBe("一ツ葉");
  expect(draftPointName({ ...draft, original_node_id: node.id }, node)).toBe("一ツ葉");
  expect(draftPointName({ ...draft, original_node_id: manual.id }, manual)).toBe("Hitotsuba");
  expect(draftPointName({ ...draft, original_node_id: "missing" })).toBe("Hitotsuba");
});

test("airports and references cluster together by screen distance", () => {
  const mixed = [
    { id: "airport:RJFM", x: 100, y: 100 },
    { id: "RJFM-VREP-HITOTSUBA", x: 110, y: 110 },
    { id: "airport:RJFK", x: 300, y: 300 },
  ];
  expect(clusterCandidates(mixed).map(group => group.map(point => point.id))).toEqual([
    ["airport:RJFM", "RJFM-VREP-HITOTSUBA"], ["airport:RJFK"],
  ]);
  expect(clusterCandidates(mixed, 5)).toHaveLength(3);
});

test("VREP candidates match published airports without discarding saved references", () => {
  const shared = referencePoints.find(point => "airport_designators" in point.source &&
    point.source.airport_designators === "RJFU / RJDU")!;
  expect(referenceAirports(shared, new Set(["RJDU", "RJFU"]))).toEqual(["RJFU", "RJDU"]);
  expect(referenceAirports(shared, new Set(["RJDU"]))).toEqual(["RJDU"]);
  expect(referenceAirports(shared, new Set(["RJFS"]))).toEqual([]);
  expect(referenceAirports(legacyHitotsuba, new Set(["RJFM"]))).toEqual(["RJFM"]);
});

test("reference snapshot survives draft recovery without consulting a changed master", () => {
  const snapshot = structuredClone(referencePoints[0]!);
  if ("format" in snapshot.source) snapshot.source.effective_date = "2000-01-01";
  const selected = { id: "visit1", name: snapshot.name, airport_id: null,
    latitude_deg: snapshot.latitude_deg, longitude_deg: snapshot.longitude_deg, reference_snapshot: snapshot };
  expect(validMapDraft([airport, selected, { ...selected, id: "visit2" }])).toBe(true);
  expect(validMapDraft([selected])).toBe(false);
  expect(validMapDraft([airport, { ...selected, reference_snapshot: {} }])).toBe(false);
  expect(validMapDraft([airport, { ...selected, latitude_deg: 0 }])).toBe(false);
  expect(validReferenceSnapshot({ ...snapshot, source: null })).toBe(false);
  expect(validReferenceSnapshot({ ...snapshot, source: { ...snapshot.source, sha256: "bad" } })).toBe(false);
  expect(validReferenceSnapshot({ ...snapshot, bearing_true_deg: 360 })).toBe(true);
  expect(referencePoints).toHaveLength(528);
  expect(referencePoints.every(validReferenceSnapshot)).toBe(true);
});

test("re-edit preserves renamed adopted reference snapshots through JSON recovery", () => {
  const snapshot = structuredClone(referencePoints[0]!);
  const nodes = [
    { id: "first", sequence: 0, name: "RJFM", latitude_deg: 31, longitude_deg: 131 },
    { id: "ref", sequence: 1, name: "訓練地点", latitude_deg: snapshot.latitude_deg,
      longitude_deg: snapshot.longitude_deg, reference_snapshot: snapshot },
    { id: "last", sequence: 2, name: "RJFO", latitude_deg: 33, longitude_deg: 131 },
  ];
  const project = { route_nodes: nodes, departure_airport_id: "RJFM", destination_airport_id: "RJFO" } as import("../src/types").Project;
  const draft = routeDraftFromProject(project, []);
  expect(draft[1]!.reference_snapshot).toEqual(snapshot);
  expect(draft[1]!.name).toBe("訓練地点");
  expect(validMapDraft(JSON.parse(JSON.stringify(draft)))).toBe(true);
  expect(validMapDraft(draft.map(point => ({ ...point, original_node_id: undefined })))).toBe(false);
});

type Coordinate = [latitude: number, longitude: number];

function projectedPosition([latitude, longitude]: Coordinate) {
  const scale = 256 * 2 ** planningMapMaxZoom;
  const sine = Math.sin(latitude * Math.PI / 180);
  return [longitude * scale / 360, -Math.log((1 + sine) / (1 - sine)) * scale / (4 * Math.PI)] as const;
}

function distanceToPaths(point: Coordinate, paths: Coordinate[][]): number {
  const [px, py] = projectedPosition(point);
  let closest = Infinity;
  for (const path of paths) {
    const projected = path.map(projectedPosition);
    for (let index = 1; index < projected.length; index += 1) {
      const [x, y] = projected[index - 1]!;
      const [bx, by] = projected[index]!;
      const dx = bx - x, dy = by - y;
      const lengthSquared = dx ** 2 + dy ** 2;
      const t = lengthSquared ? Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / lengthSquared)) : 0;
      closest = Math.min(closest, Math.hypot(px - x - t * dx, py - y - t * dy));
    }
  }
  return closest;
}

test("Planning route follows the Python WGS84 geodesic in Web Mercator and keeps physical endpoints", () => {
  const nodes: Coordinate[] = [[34, 127], [36, 145], [31, 132], [31.001, 132.004]];
  const before = structuredClone(nodes);
  const paths = planningRoutePaths(nodes);
  expect(paths).toHaveLength(1);
  const vertices = paths[0]!;
  expect(vertices.filter(point => nodes.includes(point))).toEqual(before);
  expect(nodes).toEqual(before);
  expect(vertices.slice(-2)).toEqual(nodes.slice(-2)); // A short straight leg needs no intermediate vertices.
  expect(vertices.length).toBeLessThan(2048);
  // geographiclib.geodesic.Geodesic.WGS84.InverseLine(...).Position(s13 * fraction),
  // calculated with the Python dependency used by NAV LOG and CP projection.
  const first: Coordinate[] = [[34.3943965980, 129.1947066473], [35.3357342318, 135.8895831722], [35.8988651169, 142.7094067735]];
  const middle: Coordinate[] = [[35.4528416086, 143.2927613702], [33.6714356937, 138.3122244904], [31.6971935518, 133.5433831950]];
  expect(distanceToPaths(first[1]!, [nodes.slice(0, 2)])).toBeGreaterThan(1000);
  for (const point of [...first, ...middle, [31.0005000155, 132.0019999896] as Coordinate]) {
    expect(distanceToPaths(point, paths)).toBeLessThan(0.45);
  }
});

test("Planning route handles a Mercator inflection and splits at the antimeridian without a world-spanning chord", () => {
  const inflected = planningRoutePaths([[-32, 125], [32, 145]]);
  expect(distanceToPaths([16.0695642558, 139.5901192695], inflected)).toBeLessThan(0.45);
  const nodes: Coordinate[] = [[40, 170], [40, -170], [41, -169]];
  for (const route of [nodes, [...nodes].reverse()]) {
    const paths = planningRoutePaths(route);
    expect(paths).toHaveLength(2);
    expect(paths[0]![0]).toEqual(route[0]);
    expect(paths[1]!.at(-1)).toEqual(route.at(-1));
    const edge = route[0]![1] > 0 ? 180 : -180;
    expect(paths[0]!.at(-1)![1]).toBe(edge);
    expect(paths[1]![0]![1]).toBe(-edge);
    expect(distanceToPaths([40.4341677863, 180], paths)).toBeLessThan(0.45);
    expect(distanceToPaths([40.4341677863, -180], paths)).toBeLessThan(0.45);
    expect(distanceToPaths([40.3252470096, -174.9840031768], paths)).toBeLessThan(0.45);
  }
  expect(planningRoutePaths([])).toEqual([]);
  expect(planningRoutePaths([[0, 0], [0, 0]])).toEqual([[[0, 0], [0, 0]]]);
});

test("CP ruler uses the local WGS84 azimuth and places ticks 1, 2 and 3 NM on both sides", () => {
  const ruler = checkPointRuler([34, 127], [36, 145], 0.37)!;
  // Python GeographicLib 2.1: Position(0.37 * s13), then six Direct calls at
  // azi2 ± 90°. The Leg's initial azimuth (77.18°) differs from local (80.90°).
  const axis: Coordinate[] = [
    [35.1007650971, 133.5420525308], [35.0842821647, 133.5452672615],
    [35.0677991023, 133.5484806991], [35.0513159098, 133.5516928449],
    [35.0348325875, 133.5549037002], [35.0183491354, 133.5581132663],
    [35.0018655536, 133.5613215445],
  ];
  expect(ruler.axis).toHaveLength(7);
  for (const [index, [latitude, longitude]] of axis.entries()) {
    expect(ruler.axis[index]![0]).toBeCloseTo(latitude, 8);
    expect(ruler.axis[index]![1]).toBeCloseTo(longitude, 8);
  }
  expect(ruler.ticks).toHaveLength(6);
  for (const [index, tick] of ruler.ticks.entries()) {
    const mark = axis[index < 3 ? index : index + 1]!;
    expect(tick[1][0]).toBeCloseTo(mark[0], 8);
    expect(tick[1][1]).toBeCloseTo(mark[1], 8);
  }
  expect(ruler.ticks[0]![0][0]).toBeCloseTo(35.0997078305, 8);
  expect(ruler.ticks[0]![0][1]).toBeCloseTo(133.5340301424, 8);
  expect(checkPointRuler([34, 127], [34, 127], 0.37)).toBeNull();
  expect(checkPointRuler([34, 127], [36, 145], Number.NaN)).toBeNull();
});
