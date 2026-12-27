import { expect, test } from "@playwright/test";
import { WxTerrainEnvelope } from "../src/wxTerrainEnvelope";
import { projectTerrainCoordinate, type TileInput } from "../src/terrain";
import type { AltitudeGuidance, NavSection, ProfilePoint, RouteNode, VerticalProfile } from "../src/types";
import { moistureField, wxDewPointField } from "../src/wxDewPointPreview";
import {
  calculatedWxRouteProfile, previewWxRouteProfile, wxElapsedSecondsAtDistance, wxFtdWindAtAltitude, wxWindMidpoints,
} from "../src/wxRouteProfile";

function node(id: string, sequence: number, longitude: number): RouteNode {
  return {
    id, sequence, name: id, latitude_deg: 0, longitude_deg: longitude,
    role: "WAYPOINT", name_source: "USER", source: "USER",
  };
}

function section(from: string, to: string, phase: NavSection["phase"] = "CRUISE"): NavSection {
  return {
    id: from, sequence: 1, from_node_id: from, to_node_id: to, phase, planned_altitude_ft_msl: 6500,
    manual_wind_direction_deg: null, manual_wind_speed_kt: null, manual_temperature_c: null, manual_tas_kt: null,
  };
}

const route = { route_nodes: [node("B", 2, 1), node("A", 1, 0), node("C", 3, 2)],
  sections: [section("A", "B"), section("B", "C")] };
const inputs = { project: route, guidance: [], altitudeInputs: {}, flightDate: "2026-12-02", departureTimeJst: "09:00" };

test("WX feed draws the +5 C isotherm only across available temperature levels", () => {
  const level = (height_gpm: number, temperature_k: number | null) =>
    ({ height_gpm, temperature_k, rh: 80, reason: null });
  const levels = [level(300, 279.15), level(600, 277.15)];
  const feed = { model: "MSM" as const, run: "test", sources: [], errors: [] };
  const field = moistureField({ ...feed, stations: [{ levels }, { levels }] });
  expect(field.temperatureContour).toHaveLength(2);
  for (const point of field.temperatureContour.flat()) {
    expect(point.spread).toBe(5);
    expect(point.altitude).toBeCloseTo(450 / 0.3048);
  }
  const gap = [level(300, 279.15), level(450, null), level(600, 277.15)];
  expect(moistureField({ ...feed, stations: [{ levels: gap }, { levels: gap }] }).temperatureContour).toEqual([]);
});

test("WX dew point shading and the 3 C contour use the same mesh without bridging missing levels", () => {
  const level = (height_ft_msl: number, spread_c: number | null) => ({ height_ft_msl, spread_c });
  const left = { levels: [level(1000, 2), level(2000, 4), level(3000, null), level(4000, 2)] };
  const right = { levels: [level(1100, 2), level(2100, 4), level(3100, 4), level(4100, 4)] };
  const { shading, contour } = wxDewPointField([left, right]);
  expect(shading.length).toBeGreaterThan(2);
  expect(shading.flatMap(b => b.points).every(p => p.altitude <= 2100)).toBe(true);
  expect(contour).toHaveLength(2);
  expect(contour.flat().every(p => p.spread === 3)).toBe(true);
  expect(contour.flat()).toEqual(expect.arrayContaining([
    { station: 0, altitude: 1500, spread: 3 }, { station: 1, altitude: 1600, spread: 3 },
  ]));
  expect(wxDewPointField([left]).shading).toEqual([]);
});

test("WX wind stations retain interval centers within the forecast query limit", () => {
  const profile = { ...previewWxRouteProfile(inputs)!, distanceNm: 2600, waypoints: [] };
  const single = wxWindMidpoints(profile);
  expect(single).toHaveLength(127);
  expect(single).toContain(1300);
  const divided = { ...profile, waypoints: [{ label: "CP", distanceNm: 1200 }] };
  const stations = wxWindMidpoints(divided);
  expect(stations).toHaveLength(128);
  expect(stations).toEqual(expect.arrayContaining([600, 1900]));
  const crowded = { ...profile, distanceNm: 150, waypoints: Array.from({ length: 149 },
    (_, i) => ({ label: String(i), distanceNm: i + 1 })) };
  const centers = wxWindMidpoints(crowded);
  expect(centers).toHaveLength(128);
  expect(centers).toEqual(wxWindMidpoints(crowded, true));
  expect(centers[0]).toBe(0.5);
  expect(centers.at(-1)).toBe(149.5);
});

test("WX preview uses physical WGS84 distance and 150 kt JST timing without calculating", () => {
  const profile = previewWxRouteProfile(inputs)!;
  expect(profile.kind).toBe("preview");
  expect(profile.distanceNm).toBeCloseTo(120.2154, 3);
  expect(profile.departureMs).toBe(Date.UTC(2026, 11, 2));
  expect(profile.elapsedSeconds).toBeCloseTo(120.2154 * 24, 2);
  expect(wxElapsedSecondsAtDistance(profile, 50)).toBe(1200);
  const changed = previewWxRouteProfile({ ...inputs, flightDate: "2026-12-03", departureTimeJst: "12:30" })!;
  expect(changed.departureMs).toBe(Date.UTC(2026, 11, 3, 3, 30));
  expect(changed.lines).toEqual(profile.lines);
  expect(previewWxRouteProfile({ ...inputs, departureTimeJst: "" })!.departureMs).toBeNull();
  expect(previewWxRouteProfile({ ...inputs, flightDate: "2026-02-29" })!.departureMs).toBeNull();
});

test("WX preview uses live altitude, leaves missing inputs blank and does not fabricate arrival paths", () => {
  const changed = previewWxRouteProfile({ ...inputs,
    project: { ...route, sections: [section("A", "B"), section("B", "C", "VISUAL_ARRIVAL")] },
    altitudeInputs: { A: "", B: "1500" },
  })!;
  expect(changed.lines).toHaveLength(1);
  expect(changed.lines[0]).toEqual([{
    distanceNm: expect.closeTo(60.1077, 3), altitudeFtMsl: 1500, elapsedSeconds: expect.closeTo(1442.585, 2),
  }]);
  expect(changed).not.toHaveProperty("markers");
  expect(previewWxRouteProfile({ ...inputs, altitudeInputs: { A: "4321", B: " " } })!.lines).toEqual([]);
  expect(previewWxRouteProfile({ ...inputs, altitudeInputs: { A: "4400" } })!.lines[0]![0]!.altitudeFtMsl).toBe(4400);
});

test("WX preview distinguishes fixed level and boundary-only guidance", () => {
  const guidance = [
    { sectionId: "A", inputMode: "RJFM_PARENT_CONTAINS_UMK_FIXED", fixedAltitudeFtMsl: 4500 },
    { sectionId: "B", inputMode: "RJFM_UMK_TO_OMARU_FIXED", fixedAltitudeFtMsl: 4500 },
  ] as AltitudeGuidance["sections"];
  const value = previewWxRouteProfile({ ...inputs, altitudeInputs: { A: "6700", B: "6700" }, guidance })!;
  expect(value.lines).toHaveLength(1);
  expect(value.lines[0]![0]).toMatchObject({ distanceNm: expect.closeTo(60.1077, 3), altitudeFtMsl: 4500 });
  expect(value.lines[0]![1]).toMatchObject({ distanceNm: expect.closeTo(120.2154, 3), altitudeFtMsl: 4500 });
});

function projected(distance_nm: number, elapsed_seconds: number, altitude_ft_msl = 4500): ProfilePoint {
  return { distance_nm, elapsed_seconds, altitude_ft_msl, latitude_deg: 0, longitude_deg: 0 };
}

test("calculated WX only uses the canonical path, timing and selected Forecast Run", () => {
  const visual: VerticalProfile = {
    project_name: "test", departure_time: "2026-12-02T12:30:00+09:00",
    segments: [
      { section_id: "A", sequence: 1, phase: "CLIMB", points: [projected(0, 0, 50), projected(50, 900)] },
      { section_id: "B", sequence: 2, phase: "DESCENT", points: [projected(60, 1000), projected(105, 2000, 250)] },
    ],
    markers: ["RCA", "EOC", "CHECK_POINT"].map(kind => ({
      kind, name: kind, point: projected(50, 900), reference_latitude_deg: null, reference_longitude_deg: null,
    })),
  };
  const run = { selected_forecast_model: "GSM" as const, selected_forecast_run_id: "20261202000000" };
  const profile = calculatedWxRouteProfile(visual, run, "FORECAST");
  expect(profile).toMatchObject({
    kind: "calculated", forecast: { model: "GSM", runId: "20261202000000" },
    distanceNm: 105, elapsedSeconds: 2000, departureMs: Date.UTC(2026, 11, 2, 3, 30),
    markers: [{ kind: "RCA" }, { kind: "EOC" }],
  });
  expect(wxElapsedSecondsAtDistance(profile!, 25)).toBe(450);
  expect(wxElapsedSecondsAtDistance(profile!, 55)).toBeNull();
  expect(wxElapsedSecondsAtDistance(profile!, 105)).toBe(2000);
  expect(calculatedWxRouteProfile(visual, { ...run, selected_forecast_run_id: null }, "FORECAST")).toBeNull();
  expect(calculatedWxRouteProfile(visual, run, "FTD")).toMatchObject({ kind: "calculated", forecast: null });
});

test("FTD wind interpolates vectors instead of bearings, clamps, and preserves calm", () => {
  const settings = {
    surface_wind: { direction_deg_from: 360, speed_kt: 20 },
    wind_at_5000_ft: { direction_deg_from: 270, speed_kt: 20 },
  };
  const middle = wxFtdWindAtAltitude(settings, 2500);
  expect(middle.directionFrom).toBeCloseTo(315, 8);
  expect(middle.speedKt).toBeCloseTo(Math.sqrt(200), 8);
  expect(wxFtdWindAtAltitude(settings, -200).speedKt).toBeCloseTo(20, 8);
  expect(wxFtdWindAtAltitude(settings, 9000).directionFrom).toBeCloseTo(270, 8);
  expect(wxFtdWindAtAltitude({ ...settings, wind_at_5000_ft: { direction_deg_from: 180, speed_kt: 20 } }, 2500))
    .toMatchObject({ directionFrom: null, speedKt: expect.closeTo(0, 9) });
});

test("#55 plots_3nm_dem_corridor_sector_gaps_and_overflow", () => {
  const nodes = [[129.9, 32], [130, 32], [130, 31.9]];
  const points = nodes.map(([longitude_deg, latitude_deg], i) => ({
    longitude_deg, latitude_deg, distance_nm: [0, 4, 12][i],
  }));
  const profile = { segments: [{ points: points.slice(0, 2) }, { points: points.slice(1) }] } as VerticalProfile;
  const ridge = new WxTerrainEnvelope(JSON.stringify(nodes));
  expect(ridge.profile(profile).every(p => p === null)).toBeTruthy();
  const pixel = (lon: number, lat: number) => {
    const [x, y] = projectTerrainCoordinate([lon, lat]).map(Math.floor) as [number, number];
    return { x: x >> 8, y: y >> 8, index: (y % 256) * 256 + x % 256 };
  };
  const corner = pixel(130.03, 32.024);
  const left = pixel(129.9, 32.045);
  const outside = pixel(129.9, 32.054);
  const tile = (elevations: (number | null)[]) => ({ status: "available", elevations }) as TileInput;
  const base = new Array(65536).fill(-2);
  for (let x = corner.x - 13; x <= corner.x + 9; x++) {
    for (let y = corner.y - 8; y <= corner.y + 10; y++) {
      const values = [...base];
      for (const [point, height] of [[corner, 3200], [left, 0], [outside, 9900]] as const) {
        if (x === point.x && y === point.y) values[point.index] = height;
      }
      ridge.observe(x, y, tile(values));
    }
  }
  const samples = ridge.profile(profile);
  expect(samples[0]?.feet).toBe(0);
  expect(samples.at(-1)?.feet).toBeCloseTo(-2 / 0.3048);
  const turn = samples.findIndex(p => p?.fraction === 1 / 3);
  expect(samples[turn]?.feet).toBeCloseTo(3200 / 0.3048);
  ridge.observe(corner.x, corner.y, { status: "not-acquired", reason: "transport-failed" });
  expect(ridge.profile(profile)[turn]?.feet).toBeCloseTo(3200 / 0.3048);
  const invalid = [...base];
  invalid[corner.index] = null;
  ridge.observe(corner.x, corner.y, tile(invalid));
  expect(ridge.profile(profile)[turn]).toBeNull();
  ridge.observe(left.x, left.y, { status: "missing", reason: "http-404" });
  expect(ridge.profile(profile)[0]).toBeNull();
});

test("#55 fetches only missing DEM10B tiles for 3NM corridor using existing cache", async () => {
  const geometry = JSON.stringify([[130, 32], [130.05, 32]]);
  const [x, y] = projectTerrainCoordinate([130, 32]).map(value => Math.floor(value / 256)) as [number, number];
  const tile = { status: "available", elevations: Array(65536).fill(30.48) } as TileInput;
  const calls: string[] = [];
  const source = { tile: async (x: number, y: number) => { calls.push(`${x}/${y}`); return tile; } };
  const signal = new AbortController().signal;
  const envelope = new WxTerrainEnvelope(geometry);
  envelope.observe(x, y, tile);
  envelope.observe(x, y + 1, { status: "missing", reason: "http-404" });
  await envelope.fillMissing(signal, source);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls).not.toContain(`${x}/${y}`);
  expect(calls).not.toContain(`${x}/${y + 1}`);
  const fetched = [...calls];
  await envelope.fillMissing(signal, source);
  expect(calls).toEqual(fetched);
  expect(new Set(calls).size).toBe(calls.length);

  const cold = new WxTerrainEnvelope(geometry);
  calls.length = 0;
  await cold.fillMissing(signal, source);
  expect(new Set(calls)).toEqual(new Set([...fetched, `${x}/${y}`, `${x}/${y + 1}`]));
  const profile = { segments: [{ points: [
    { longitude_deg: 130, latitude_deg: 32, distance_nm: 0 },
    { longitude_deg: 130.05, latitude_deg: 32, distance_nm: 3 },
  ] }] } as VerticalProfile;
  expect(envelope.profile(profile)[0]).toBeNull();
  expect(envelope.profile(profile, true)[0]?.feet).toBeCloseTo(100);
  expect(cold.profile(profile).every(point => point?.feet === 100)).toBeTruthy();
});

test("#55 reevaluates corridor DEM on reload or route change without polling timers", async () => {
  const previous = new WxTerrainEnvelope("[[130,32],[130.05,32]]");
  const current = new WxTerrainEnvelope("[[131,32],[131.05,32]]");
  const old = new AbortController();
  const coordinates = new Set<string>();
  const pending = previous.fillMissing(old.signal, { tile: async (x, y) => {
    coordinates.add(`${x}/${y}`);
    return { status: "available", elevations: Array(65536).fill(900) } as TileInput;
  } });
  old.abort();
  await pending;
  expect(previous.version()).toBe(0);
  const signal = new AbortController().signal;
  let attempts = 0;
  const transient = { tile: async (x: number, y: number): Promise<TileInput> => {
    expect(coordinates.has(`${x}/${y}`)).toBe(false);
    return ++attempts === 1 ? { status: "not-acquired", reason: "offline" }
      : { status: "available", elevations: Array(65536).fill(5) } as TileInput;
  } };
  await current.fillMissing(signal, transient);
  const first = attempts;
  await current.fillMissing(signal, transient);
  expect(attempts).toBe(first + 1);
  attempts = 0;
  await new WxTerrainEnvelope("[[179,35],[-179,35]]").fillMissing(signal, transient);
  await new WxTerrainEnvelope("[[132,75],[132,76]]").fillMissing(signal, transient);
  expect(attempts).toBe(0);
});
