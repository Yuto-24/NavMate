import { createHash } from "node:crypto";
import geographiclib from "geographiclib-geodesic";
import { tcaSectors, tcaOverview } from "../src/tca";
import { expect, test } from "@playwright/test";
import boundaries from "../src/tcaOverview.json" with { type: "json" };
import pcaAreas from "../src/data/gsi-pca.json" with { type: "json" };
import { parseGsiCivilTrainingAirspaceTile } from "../src/rjfmAirspace";
import { rjfmMapReferenceFixture, type GsiAirspaceCollectionFixture, gsiTile103PolygonNames, gsiTile103Ring, gsiTileBoundaryLatitude, gsiTile104BoundaryDefinitions, gsiAirspaceTile103Fixture, gsiAirspaceTile104Fixture, gsiTile103WithFirstPolygonRing, hasArtificialTileEdgeBoundary, gsiPayloadForMode } from "./helpers/gsiAirspace";

test("GSI live tile Polygon contract fails closed on payload drift", () => {
  const tile = rjfmMapReferenceFixture.civilTrainingTestAirspace.tiles[0];
  const parsed = parseGsiCivilTrainingAirspaceTile(
    gsiAirspaceTile103Fixture,
    tile,
  );
  expect(parsed.polygons.map((polygon) => polygon.name)).toEqual(gsiTile103PolygonNames);
  expect(parsed.boundaries).toHaveLength(10);
  expect(parsed.boundaries[0]?.positions).toEqual([
    [32.0198, 131.332425],
    [31.966921, 131.347334],
    [gsiTileBoundaryLatitude, 131.330727856],
  ]);
  const malformedNonKs4Lines: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: gsiAirspaceTile103Fixture.features.map((feature) => (
      feature.geometry.type === "LineString"
      && feature.properties["空域名称"]?.startsWith("KS3-")
        ? { ...feature, geometry: { ...feature.geometry, coordinates: [[0, 0]] } }
        : feature
    )),
  };
  expect(parseGsiCivilTrainingAirspaceTile(malformedNonKs4Lines, tile).boundaries)
    .toHaveLength(10);
  const missingBoundaryName: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: gsiAirspaceTile103Fixture.features.filter((feature) => (
      !(feature.geometry.type === "LineString"
        && feature.properties["空域名称"] === "KS4-5")
    )),
  };
  expect(() => parseGsiCivilTrainingAirspaceTile(missingBoundaryName, tile)).toThrow(
    "GSI tile is missing an expected KS4 LineString boundary name",
  );

  for (const rejectedMode of [
    "missing-polygon",
    "duplicate-polygon",
    "unexpected-polygon",
    "unexpected-geometry",
  ] as const) {
    expect(() => parseGsiCivilTrainingAirspaceTile(
      gsiPayloadForMode(gsiAirspaceTile103Fixture, rejectedMode, true),
      tile,
    )).toThrow();
  }
});

test("GSI live tile accepts 2D and finite 3D positions only", () => {
  const tile = rjfmMapReferenceFixture.civilTrainingTestAirspace.tiles[0];
  const twoDimensional = parseGsiCivilTrainingAirspaceTile(
    gsiAirspaceTile103Fixture,
    tile,
  );
  expect(twoDimensional.polygons[0]?.positions[0]?.[0]).toEqual([32.12, 131.25]);

  const threeDimensionalRing = gsiTile103Ring.map(
    ([longitude, latitude]) => [longitude, latitude, 0],
  );
  const threeDimensional = parseGsiCivilTrainingAirspaceTile(
    gsiTile103WithFirstPolygonRing(threeDimensionalRing),
    tile,
  );
  expect(threeDimensional.polygons[0]?.positions[0]?.[0]).toEqual([32.12, 131.25]);

  for (const invalidAltitude of ["0", Number.NaN, Number.POSITIVE_INFINITY]) {
    const invalidAltitudeRing = gsiTile103Ring.map(
      ([longitude, latitude]) => [longitude, latitude, invalidAltitude],
    );
    expect(() => parseGsiCivilTrainingAirspaceTile(
      gsiTile103WithFirstPolygonRing(invalidAltitudeRing),
      tile,
    )).toThrow("GSI Polygon coordinate altitude is not finite");
  }

  const extraElementRing = gsiTile103Ring.map(
    ([longitude, latitude]) => [longitude, latitude, 0, 1],
  );
  expect(() => parseGsiCivilTrainingAirspaceTile(
    gsiTile103WithFirstPolygonRing(extraElementRing),
    tile,
  )).toThrow(
    "GSI Polygon coordinate must contain longitude, latitude, and optional altitude",
  );
});

test("GSI live tile validates explicit LineString boundaries independently", () => {
  const tile = rjfmMapReferenceFixture.civilTrainingTestAirspace.tiles[0];
  const boundary = gsiAirspaceTile103Fixture.features.at(-1);
  if (boundary === undefined) throw new Error("boundary fixture is missing");

  const withDuplicateBoundary: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: [...gsiAirspaceTile103Fixture.features, {
      ...boundary,
      geometry: {
        ...boundary.geometry,
        coordinates: [[131.25, 32.13], [131.48, 32.13]],
      },
    }],
  };
  expect(parseGsiCivilTrainingAirspaceTile(withDuplicateBoundary, tile).boundaries)
    .toHaveLength(11);

  const threeDimensionalBoundary: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: [...gsiAirspaceTile103Fixture.features.slice(0, -1), {
      ...boundary,
      geometry: {
        ...boundary.geometry,
        coordinates: [[131.25, 32.12, 0], [131.48, 32.12, 0]],
      },
    }],
  };
  expect(parseGsiCivilTrainingAirspaceTile(threeDimensionalBoundary, tile)
    .boundaries.at(-1)?.positions).toEqual([[32.12, 131.25], [32.12, 131.48]]);

  const tile104 = rjfmMapReferenceFixture.civilTrainingTestAirspace.tiles[1];
  const parsedTile104 = parseGsiCivilTrainingAirspaceTile(gsiAirspaceTile104Fixture, tile104);
  expect(parsedTile104.boundaries).toHaveLength(9);
  expect(parsedTile104.boundaries.map((boundary) => boundary.name)).toEqual(
    gsiTile104BoundaryDefinitions.map(({ name }) => name),
  );
  expect(hasArtificialTileEdgeBoundary(parsedTile104.boundaries)).toBe(false);

  for (const coordinates of [
    [[131.25, 32.12]],
    [[131.25, 32.12], [132.3, 32.12]],
  ]) {
    const malformedBoundary: GsiAirspaceCollectionFixture = {
      ...gsiAirspaceTile103Fixture,
      features: [...gsiAirspaceTile103Fixture.features.slice(0, -1), {
        ...boundary,
        geometry: { ...boundary.geometry, coordinates },
      }],
    };
    expect(() => parseGsiCivilTrainingAirspaceTile(malformedBoundary, tile)).toThrow();
  }

  const missingDisplayMetadata: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: [...gsiAirspaceTile103Fixture.features.slice(0, -1), {
      ...boundary,
      properties: { "空域名称": "KS4-1" },
    }],
  };
  expect(() => parseGsiCivilTrainingAirspaceTile(missingDisplayMetadata, tile)).toThrow();

  const malformedBoundaryName: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: [...gsiAirspaceTile103Fixture.features.slice(0, -1), {
      ...boundary,
      properties: {
        "空域名称": "KS4-",
        "下限": "5500FT",
        "上限": "7000FT",
        "管轄機関": "航空交通管理センター",
      },
    }],
  };
  expect(() => parseGsiCivilTrainingAirspaceTile(malformedBoundaryName, tile)).toThrow();

  const unknownBoundaryName: GsiAirspaceCollectionFixture = {
    ...gsiAirspaceTile103Fixture,
    features: [...gsiAirspaceTile103Fixture.features.slice(0, -1), {
      ...boundary,
      properties: { ...boundary.properties, "空域名称": "KS4-9" },
    }],
  };
  expect(() => parseGsiCivilTrainingAirspaceTile(unknownBoundaryName, tile)).toThrow();
  expect(hasArtificialTileEdgeBoundary(parseGsiCivilTrainingAirspaceTile(
    gsiAirspaceTile103Fixture,
    tile,
  ).boundaries)).toBe(false);
});

test("bundled Naha PCA preserves the published surface-to-10000FT area", () => {
  expect(pcaAreas).toContainEqual(expect.objectContaining({
    name: "那覇特別管制区", kind: "Polygon", lower: "SFC", upper: "10000FT",
  }));
});

test("#504 AIP Japan AD 2.2 / 2.17", () => {
  expect(tcaSectors).toHaveLength(81);
  expect(new Set(tcaSectors.map(s => s.area)).size).toBe(13);
  expect(new Set(tcaSectors.map(s => JSON.stringify(s.positions))).size).toBe(tcaSectors.length);
  const circles = tcaSectors.filter(s => s.sector.endsWith(" CTR上空"));
  const expected = [
    ["RJFT", 32.83722222, 130.85527778, 3001, 10000, "福岡"],
    ["RJGG", 34.85833333, 136.80527778, 3001, 10000, "中部"],
    ["RJFK", 31.80333333, 130.71944444, 3001, 10000, "鹿児島"],
    ["RJFM", 31.87722222, 131.44861111, 3001, 10000, "鹿児島"],
    ["RJNH", 34.75027778, 137.70305556, 4001, 6000, "浜松"],
    ["RJNK", 36.39388889, 136.40750000, 6001, 7000, "小松"],
    ["RJSM", 40.70305556, 141.36833333, 6001, 10000, "三沢"],
    ["RJSH", 40.55194444, 141.46722222, 6001, 10000, "三沢"],
    ["RJFZ", 33.68500000, 131.04027778, 6001, 10000, "築城"],
    ["RJST", 38.40305556, 141.21194444, 5001, 10000, "松島"],
  ] as const;
  expect(circles).toHaveLength(expected.length);
  for (const [airport, lat, lon, lower, upper, area] of expected) {
    const sector = circles.find(s => s.sector.startsWith(airport))!;
    expect(sector).toMatchObject({ lower, upper, area });
    expect(sector.positions).toHaveLength(360);
    const errors = sector.positions.map(point =>
      Math.abs(geographiclib.Geodesic.WGS84.Inverse(lat, lon, ...point).s12! - 5 * 1852));
    expect(Math.max(...errors)).toBeLessThan(0.01);
  }
});

test("#504 RJAH AD2-10", () => {
  const sectors = tcaSectors.filter(s => s.area === "百里");
  expect(sectors.map(s => [s.sector, s.lower, s.upper])).toEqual([
    ["1", 1300, 1800], ["2", 1800, 2500], ["4", 1500, 3999],
    ["5", 1500, 4999], ["8", 1300, 5999], ["9", 1500, 8000],
    ["11", 3000, 3999], ["12", 2200, 3999], ["13", 1300, 8000],
    ["14", 4000, 7000], ["15", 3000, 7000], ["16", 2200, 7000], ["17", 1300, 7000],
    ["18", 1300, 10000], ["20", 3500, 7000], ["21", 2500, 7000],
    ["22", 1500, 7000], ["23", 2500, 10000], ["24", 1500, 10000], ["25", 2000, 10000],
  ]);
  const rings = sectors.map(s =>
    s.positions.map(point => point.map(n => Number(n.toFixed(8)))));
  const [one, two, four, five] = rings;
  const north = rings.at(-1);
  const p1 = [36.00638889, 140.28972222], p2 = [35.99166667, 140.28083333];
  const p3 = [35.94055556, 140.50055556], p4 = [35.95888889, 140.49416667];
  const p6 = [35.93333333, 140.59305556], p14 = [35.93333333, 140.64111111];
  const p15 = [36.06861111, 140.52];
  expect([one![0], ...one!.slice(-3)]).toEqual([p1, p2, p3, p4]);
  expect(two).toEqual([p4, p3, [35.93333333, 140.53166667], p6]);
  expect(four).toEqual([[36.08138889, 140.45083333], p4, p6, p14, p15]);
  expect(five).toEqual([p15, p14, [35.93333333, 140.79611111], [36.03156139, 140.6564819], [36.04722222, 140.63416667]]);
  const polar = north!.map(([lat, lon]) => {
    const v = geographiclib.Geodesic.WGS84.Inverse(36.18166667, 140.41472222, lat!, lon!);
    return [Math.round(v.azi1!), Number((v.s12! / 1852).toFixed(3))];
  });
  expect([polar[0], polar[30], polar[31], polar[41], polar[42], polar.at(-1)])
    .toEqual([[3, 24], [33, 24], [33, 30], [43, 30], [43, 14.8], [3, 14.8]]);
});

test("#504 RJFK AD2-11 / RJFK AD2-9 / RJFM AD2-7", () => {
  const sectors = tcaSectors.filter(s => s.area === "鹿児島");
  expect(sectors.map(s => [s.sector, s.lower, s.upper])).toEqual([
    ["RJFK CTR上空", 3001, 10000], ["RJFM CTR上空", 3001, 10000],
    ["鹿児島PCA直上", 5001, 10000], ["宮崎PCA直上", 2701, 10000],
  ]);
  const [west, east, kagoshima, miyazaki] = sectors;
  for (const s of sectors) expect(s).toMatchObject({ chart: "RJFK AD2-11", effective: "2021-09-09" });
  expect(kagoshima!.hours).toBe("毎日 08:00–19:30 JST");
  expect(miyazaki!.hours).toBe("毎日 08:30–20:00 JST");
  const rounded = (a: number[][]) => a.map(pair => pair.map(n => +n.toFixed(8)));
  const k = kagoshima!.positions, m = miyazaki!.positions;
  expect(rounded([k[0]!, ...k.slice(-7)])).toEqual([
    [31.72027778, 130.73027778], [31.75361111, 130.79805556], [31.72277778, 130.81888889],
    [31.69388889, 130.83833333], [31.65055556, 130.86777778], [31.61722222, 130.8],
    [31.66055556, 130.77083333], [31.68944444, 130.75111111],
  ]);
  expect(rounded([m[0]!, ...m.slice(-3)])).toEqual([
    [31.83444444, 131.53277778], [31.93444444, 131.52],
    [31.95166667, 131.73111111], [31.85166667, 131.74166667],
  ]);
  expect(k.slice(1, -7)).toEqual(west!.positions.slice(127, 174).reverse());
  expect(m.slice(1, -3)).toEqual(east!.positions.slice(47, 121).reverse());
});

test("#504 RJFM AD2-9 MZE / RJFK AD2-13 KGE / RJFK AD2-11", () => {
  const earth = geographiclib.Geodesic.WGS84;
  for (const [icao, arp, vor, offset] of [
    ["RJFM", [31 + 52/60 + 38/3600, 131 + 26/60 + 55/3600],
      [31 + 52/60 + 43.42/3600, 131 + 26/60 + 14.88/3600], 0.57645749],
    ["RJFK", [31 + 48/60 + 12/3600, 130 + 43/60 + 10/3600],
      [31 + 47/60 + 51.15/3600, 130 + 43/60 + 33.97/3600], 0.48595590],
  ] as const) {
    const ctr = tcaSectors.find(s => s.sector.startsWith(icao))!;
    expect(earth.Inverse(...arp, ...vor).s12! / 1852).toBeCloseTo(offset, 7);
    const distances = ctr.positions.map(p => earth.Inverse(...vor, ...p).s12! / 1852);
    expect(Math.min(...distances)).toBeCloseTo(5 - offset, 4);
    expect(Math.max(...distances)).toBeCloseTo(5 + offset, 4);
  }
});

test("#504 RJAH AD2-10 (10)–(13)", () => {
  const earth = geographiclib.Geodesic.WGS84;
  const a = [36 + 13/60 + 21/3600, 140 + 9/60 + 30/3600] as const;
  const b = [36 + 12/60 + 4/3600, 140 + 18/60 + 53/3600] as const;
  for (const [number, inner, outer, radial] of [[11, 9, 12, 253], [12, 6, 9, 253], [15, 9, 12, 323], [16, 6, 9, 323]] as const) {
    const ring = tcaSectors.find(s => s.area === "百里" && s.sector === String(number))!.positions;
    const endpoints = ring.filter(point => {
      const v = earth.Inverse(36.181666666667, 140.414722222222, ...point);
      const nm = v.s12! / 1852;
      expect(Math.min(Math.abs(nm - inner), Math.abs(nm - outer))).toBeLessThan(1e-8);
      return Math.abs(earth.Inverse(...a, ...point).azi1! - earth.Inverse(...a, ...b).azi1!) < 1e-8;
    });
    expect(endpoints).toHaveLength(2);
    expect(ring.filter(point =>
      Math.abs(earth.Inverse(36.181666666667, 140.414722222222, ...point).azi1! + 360 - radial) < 1e-8
    )).toHaveLength(2);
  }
});

test("#504 RJCC AD2-19 / RJGG AD2-28", () => {
  const chitose = tcaSectors.filter(s => s.area === "千歳");
  expect(chitose).toHaveLength(8);
  expect(chitose[0]).toMatchObject({ lower: 8001, upper: 16000, hours: "月–金 08:00–20:00 JST" });
  expect(chitose[0]!.positions.map(point => point.map(v => Math.round(v * 3600)))).toEqual([
    [155654, 509828], [155643, 510207], [155455, 509819],
  ]);
  const sectors = tcaSectors.filter(s => s.area === "中部");
  expect(sectors.map(s => s.lower)).toEqual([3001, 4000, 3500, 4000, 6000, 6001, 4001, 5001, 5501, 7001, 5501, 7001, 7001, 7001, 7001,
    7001, 7001, 7001, 7001, 7001, 3500]);
  expect(sectors.filter(s => s.below).map(s => [s.sector, s.below])).toEqual([
    ["PCA南P3上下", [1500, 1799]], ["PCA南P6上下", [2501, 2999]], ["PCA最北東P8上下", [2500, 2999]],
    ["PCA北P7上下", [1800, 2499]], ["PCA南P4上下", [1500, 2499]],
  ]);
  const earth = geographiclib.Geodesic.WGS84;
  for (const point of sectors.find(s => s.sector === "岐阜CTR直上")!.positions) {
    const gifu = earth.Inverse(35.394444444444, 136.869444444444, ...point).s12!;
    const nagoya = earth.Inverse(35.255, 136.924444444444, ...point).s12!;
    expect(gifu).toBeLessThanOrEqual(9260.01);
    expect(nagoya).toBeGreaterThanOrEqual(9259.99);
    expect(Math.min(Math.abs(gifu - 9260), Math.abs(nagoya - 9260))).toBeLessThan(0.01);
  }
});

test("#504 RJGG AD2-28 / AD2-30 / ENR 3.1-40", () => {
  const cbe = [34 + 51/60 + 28.82/3600, 136 + 48/60 + 11.41/3600] as const;
  const kcc = [35 + 15/60 + 54.96/3600, 136 + 54/60 + 53.73/3600] as const;
  for (const [name, center, edges] of [
    ["CBE 325°T–339°T", cbe, [[325, 339, 25], [339, 325, 20]]],
    ["KCC 063°T–126°T", kcc, [[63, 126, 15], [126, 63, 8]]],
    ["KCC 344°T–126°T", kcc, [[344, 423, 18], [63, 126, 20], [126, 63, 15], [423, 344, 14]]],
    ["KCC 344°T–106°T", kcc, [[344, 466, 25], [106, 63, 20], [423, 344, 18]]],
  ] as const) {
    const points = tcaSectors.find(s => s.sector === name)!.positions;
    const polar = points.map(point => {
      const v = geographiclib.Geodesic.WGS84.Inverse(...center, ...point);
      return [Math.round(v.azi1! + 360) % 360, Number((v.s12! / 1852).toFixed(6))];
    });
    expect(polar).toEqual(edges.flatMap(([start, end, radius]) =>
      Array.from({ length: Math.abs(end - start) + 1 }, (_, i) =>
        [(start + i * Math.sign(end - start)) % 360, radius])));
  }
});

test("#504 RJNA AD2-8 / RJGG AD2-23,24,26", () => {
  const dms = (v: number) => {
    const seconds = Math.round(v * 3600);
    return Math.floor(seconds / 3600) * 10000 + Math.floor(seconds / 60) % 60 * 100 + seconds % 60;
  };
  for (const [name, vertices] of [
    ["名古屋PCA P1直上", [[351103, 1370057], [350913, 1365637], [350633, 1365818], [350824, 1370238]]],
    ["名古屋PCA P9直上", [[350824, 1370238], [350633, 1365818], [350338, 1370008], [350531, 1370426]]],
    ["PCA北P2直上", [[350238, 1364810], [345942, 1364852], [345845, 1364256], [350138, 1364152]]],
    ["PCA北P5直上", [[350436, 1364742], [350238, 1364810], [350138, 1364152], [350333, 1364109]]],
    ["PCA南P2直上", [[344406, 1365234], [344109, 1365315], [344011, 1364710], [344310, 1364648]]],
    ["PCA南P3上下", [[344109, 1365315], [343911, 1365343], [343811, 1364726], [344011, 1364710]]],
    ["PCA南P6上下", [[343718, 1365410], [343420, 1365452], [343329, 1364801], [343629, 1364739]]],
  ] as const) {
    const ring = tcaSectors.find(s => s.sector === name)!.positions;
    const published = ring.filter(p => p.every(v => Math.abs(v * 3600 - Math.round(v * 3600)) < 1e-7));
    expect(published.map(p => p.map(dms))).toEqual(vertices);
    if (name === "名古屋PCA P9直上" || name === "PCA南P6上下") {
      const center: [number, number] = name === "名古屋PCA P9直上"
        ? [35 + 15/60 + 54.96/3600, 136 + 54/60 + 53.73/3600]
        : [34 + 51/60 + 28.82/3600, 136 + 48/60 + 11.41/3600];
      const radii = ring.filter(p => !published.includes(p)).map(p =>
        +(geographiclib.Geodesic.WGS84.Inverse(...center, ...p).s12! / 1852).toFixed(6));
      expect([...new Set(radii)]).toEqual(name === "名古屋PCA P9直上" ? [13] : [18, 15]);
    }
  }
});

test("#504 RJAH AD2-10 / AD2-8 CTZ", () => {
  const earth = geographiclib.Geodesic.WGS84;
  const arp = [36 + 10/60 + 54/3600, 140 + 24/60 + 53/3600] as const;
  const ring = (id: number) => tcaSectors.find(s => s.area === "百里" && s.sector === String(id))!.positions;
  const polar = (p: [number, number]) => earth.Inverse(...arp, ...p);
  const same = (id: number, other: number) => {
    const points = new Set(ring(other).map(p => JSON.stringify(p)));
    return ring(id).filter(p => points.has(JSON.stringify(p)));
  };
  for (const id of [8, 13, 17, 18]) {
    expect(Math.min(...ring(id).map(p => polar(p).s12!))).toBeCloseTo(5 * 1852, 5);
  }
  for (const [a, b, radius, count] of [
    [9, 13, 14.8, 55], [14, 15, 12, 13], [15, 20, 12, 31], [16, 17, 6, 42],
    [17, 22, 6, 22], [18, 24, 6, 51], [18, 25, 14.8, 11], [21, 22, 9, 30],
    [23, 24, 9, 13], [24, 25, 14.8, 31],
  ] as const) {
    const shared = same(a, b).filter(p => Math.abs(polar(p).s12! - radius * 1852) < 0.001);
    expect(shared, String(a) + "/" + b).toHaveLength(count);
  }
  const degrees = (dms: number) => Math.trunc(dms / 10000) + Math.trunc(dms / 100) % 100 / 60 + dms % 100 / 3600;
  for (const [id, fromLat, fromLon, toLat, toLon, radii] of [
    [8, 361053, 1402147, 360602, 1402056, [5]],
    [8, 360250, 1403803, 355600, 1404746, [14.8]],
    [13, 360500, 1403600, 360503, 1410017, [14.8]],
    [13, 360858, 1402626, 360500, 1403600, [5]],
    [17, 361321, 1400930, 361204, 1401853, [5, 6]],
    [18, 361152, 1402623, 361619, 1402619, [5]],
    [18, 361152, 1402623, 361630, 1403849, [5]],
    [18, 361630, 1403849, 361913, 1404125, [14.8]],
    [21, 361321, 1400930, 363429, 1401317, [19]],
    [22, 361628, 1402245, 364112, 1402654, [6, 9]],
    [23, 361628, 1402245, 364112, 1402654, [9, 19]],
  ] as const) {
    const a = [degrees(fromLat), degrees(fromLon)] as const;
    const b = [degrees(toLat), degrees(toLon)] as const;
    const line = earth.Inverse(...a, ...b);
    for (const radius of radii) {
      const hits = ring(id).filter(p => Math.abs(polar(p).s12! - radius * 1852) < 0.001 &&
        Math.abs(earth.Inverse(...a, ...p).azi1! - line.azi1!) < 1e-8);
      expect(hits, String(id) + "/" + radius).toHaveLength(1);
      expect(earth.Inverse(...a, ...hits[0]!).s12!).toBeLessThan(line.s12!);
    }
  }
  const west = ring(20).map(p => polar(p));
  expect(west.map(v => [Math.round(v.azi1! + 360), +(v.s12! / 1852).toFixed(6)])).toEqual([
    [293, 13.09771], [323, 17.808211], ...Array.from({ length: 31 }, (_, i) => [323 - i, 12]),
  ]);
});

test("#504 RJGG AD2-23 1a / AD2-28 CBE 349°T", () => {
  const cbe = [34 + 51/60 + 28.82/3600, 136 + 48/60 + 11.41/3600] as const;
  for (const [name, side, vertices] of [
    ["PCA最北西P5直上", -1, [[35, 8, 1, 136, 39, 29], [35, 5, 7, 136, 40, 34]]],
    ["PCA最北東P8上下", 1, [[35, 9, 26, 136, 46, 34], [35, 6, 28, 136, 47, 16]]],
  ] as const) {
    const sector = tcaSectors.find(s => s.sector === name)!;
    expect(sector).toMatchObject({ lower: 7001, upper: 10000, effective: "2024-03-21" });
    const ends = vertices.map(([a, b, c, d, e, f]) => [a * 3600 + b * 60 + c, d * 3600 + e * 60 + f]);
    const points = sector.positions.map(p => p.map(n => +(n * 3600).toFixed(6)));
    expect(points.filter(p => p.every(Number.isInteger))).toEqual(ends);
    const polar = sector.positions.map(p => geographiclib.Geodesic.WGS84.Inverse(...cbe, ...p));
    expect(polar.every(v => side * (v.azi1! + 11) >= -1e-8)).toBe(true);
    const radii = polar.filter((_, i) => !points[i]!.every(Number.isInteger)).map(v => +(v.s12! / 1852).toFixed(6));
    expect([...new Set(radii)]).toEqual([18, 15]);
    expect(polar.filter(v => Math.abs(v.azi1! + 11) < 1e-8).map(v => +(v.s12! / 1852).toFixed(6)))
      .toEqual([18, 15]);
  }
});

test("#504 RJCC AD2-17 / AD2-19 / RJCJ AD2-13 ZYT 18 NM", () => {
  const sector = tcaSectors.find(s => s.area === "千歳" && s.sector === "PCA南端直上")!;
  expect(sector).toMatchObject({ lower: 8001, hours: "月–金 08:00–20:00 JST", effective: "2023-06-15" });
  const points = sector.positions;
  expect([...points.slice(0, 3), points.at(-1)!].map(p => p.map(n => Math.round(n * 3600)))).toEqual([
    [153282, 509946], [153319, 510369], [152916, 510439], [152872, 510005],
  ]);
  const center = [42 + 45/60 + 52/3600, 141 + 40/60 + 25/3600] as const;
  const polar = points.slice(3, -1).map(p => geographiclib.Geodesic.WGS84.Inverse(...center, ...p));
  expect(polar.map(v => Math.round((v.azi1! + 360) % 360))).toEqual(Array.from({ length: 17 }, (_, i) => 164 + i));
  expect(Math.max(...polar.map(v => Math.abs(v.s12! - 18 * 1852)))).toBeLessThan(0.001);
});

test("#504 RJBB AD2-15/16/17/19", () => {
  const sectors = tcaSectors.filter(s => s.area === "関西").slice(0, 5);
  expect(sectors.map(s => [s.sector, s.lower])).toEqual([
    ["PCA1・2直上", 5001], ["PCA3直上", 4001], ["PCA5直上", 4001], ["PCA6直上", 5001], ["PCA7・8直上", 7001],
  ]);
  const published = [
    [343824, 1351215], [343815, 1351930], [343809, 1352433], [343520, 1352558],
    [343408, 1352524], [343147, 1352417], null, null, [342119, 1351202],
    [341943, 1350938], [341827, 1350745], [341653, 1350524], [341449, 1350219],
    [341853, 1345820], [342057, 1350125], [342231, 1350345], [342347, 1350538],
    [342520, 1350758], [343044, 1351603], [343313, 1351945], [343415, 1352014],
    [343047, 1351201], [343306, 1351206],
  ];
  const arp = [34 + 26/60 + 3/3600, 135 + 13/60 + 58/3600] as const;
  const order = [[1,2,3,4,5,21,20,19,22,23], [5,6,20,21], [10,17,18,9], [10,11,16,17], [11,12,13,14,15,16]];
  for (const [i, s] of sectors.entries()) {
    expect(s).toMatchObject({ chart: "RJBB AD2-19", effective: "2025-04-17", hours: "毎日 08:00–19:30 JST", upper: 10000 });
    const vertices = s.positions.filter(p => p.every(n => Math.abs(n * 3600 - Math.round(n * 3600)) < 1e-7));
    const seconds = (dms: number) => Math.trunc(dms / 10000) * 3600 + Math.trunc(dms / 100) % 100 * 60 + dms % 100;
    expect(vertices.map(p => p.map(n => Math.round(n * 3600)))).toEqual(order[i]!.map(n => published[n-1]!.map(seconds)));
    const arc = s.positions.filter(p => !vertices.includes(p)).map(p => geographiclib.Geodesic.WGS84.Inverse(...arp, ...p));
    if (i !== 0 && i !== 2) expect(arc).toHaveLength(0);
    else {
      const start = i === 0 ? 20 : -99;
      expect(arc.map(v => Math.round(v.azi1!))).toEqual(Array.from({ length: i === 0 ? 39 : 63 }, (_, j) => start - j));
      expect(Math.max(...arc.map(v => Math.abs(v.s12! - 9260)))).toBeLessThan(0.001);
    }
  }
});

test("#504 RJGG AD2-23 2a/2b / AD2-28 CBE 14 NM", () => {
  const earth = geographiclib.Geodesic.WGS84;
  const cbe = [34 + 51/60 + 28.82/3600, 136 + 48/60 + 11.41/3600] as const;
  const ring = (name: string) => tcaSectors.find(s => s.area === "中部" && s.sector === name)!.positions;
  const inner = (name: string) => ring(name).filter(p => Math.abs(earth.Inverse(...cbe, ...p).s12! - 14 * 1852) < 0.001);
  expect(inner("PCA北P7上下")).toEqual([...inner("PCA北P5西14–15NM直上").reverse(), ...inner("PCA北P5東14–15NM直上").slice(1)]);
  expect(inner("PCA南P4上下")).toEqual(inner("PCA南P5直上"));
  const bearings = (name: string) => inner(name).map(p => +(earth.Inverse(...cbe, ...p).azi1! + 360).toFixed(7) % 360);
  for (const [id, from, to] of [
    ["PCA北P5西14–15NM直上", 349, 334.7771099], ["PCA北P5東14–15NM直上", 349, 357.6584304], ["PCA南P4上下", 160.2198133, 182.2486984],
  ] as const) {
    const a = bearings(id);
    expect(a[0]).toBeCloseTo(from, 6);
    expect(a.at(-1)).toBeCloseTo(to, 6);
    expect(a.every((angle, i) => i === 0 || Math.abs(angle - a[i - 1]!) <= 1)).toBe(true);
  }
  for (const [a, b] of [["PCA北P5西14–15NM直上", "PCA最北西P5直上"], ["PCA北P5東14–15NM直上", "PCA最北東P8上下"], ["PCA南P5直上", "PCA南P6上下"]] as const) {
    const shared = inner(a);
    const edge = ring(a).filter(p => !shared.includes(p));
    const outer = ring(b).map(p => JSON.stringify(p));
    expect(edge.length).toBeGreaterThan(5);
    expect(edge.every(p => outer.includes(JSON.stringify(p)))).toBe(true);
  }
});

test("#504 RJCC AD2-16/17/19 / RJCJ AD2-1", () => {
  const sectors = tcaSectors.filter(s => s.area === "千歳").slice(2, 5);
  expect(sectors.map(s => [s.sector, s.lower, s.upper, s.below])).toEqual([
    ["PCA北西②直上", 8001, 16000, undefined], ["PCA北西中段直上", 8001, 20000, undefined], ["PCA北西①上下", 6001, 20000, [2001, 2999]],
  ]);
  const [north, middle, south] = sectors.map(s => s.positions);
  expect(north!.slice(-2).reverse()).toEqual(middle!.slice(0, 2));
  expect(south!.slice(0, 2).reverse()).toEqual(middle!.slice(-2));
  const earth = geographiclib.Geodesic.WGS84;
  const e = [43 + 3/60 + 21/3600, 141 + 32/60 + 34/3600] as const;
  const f = [43 + 55/3600, 142 + 45/60 + 35/3600] as const;
  for (const [a, x, d] of [[north![0]!, middle![0]!, middle![3]!], [north!.at(-3)!, middle![1]!, middle![2]!]] as const) {
    expect(earth.Inverse(...e, ...x).azi1!).toBeCloseTo(earth.Inverse(...e, ...f).azi1!, 8);
    expect(earth.Inverse(...a, ...x).azi1!).toBeCloseTo(earth.Inverse(...a, ...d).azi1!, 8);
    expect(earth.Inverse(...a, ...x).s12!).toBeLessThan(earth.Inverse(...a, ...d).s12!);
  }
  const zyt = [42 + 45/60 + 52/3600, 141 + 40/60 + 25/3600] as const;
  const cj = [42 + 47/60 + 40/3600, 141 + 39/60 + 59/3600] as const;
  const cc = [42 + 46/60 + 31/3600, 141 + 41/60 + 33/3600] as const;
  expect(north!.length).toBeGreaterThan(10);
  expect(north!.slice(1, -3).every(p => Math.abs(earth.Inverse(...zyt, ...p).s12! - 18 * 1852) < 0.001)).toBe(true);
  const arc = south!.slice(2).map(p => earth.Inverse(...cj, ...p));
  expect(arc[0]!.azi1!).toBeCloseTo(28.20679189, 7);
  expect(arc.at(-1)!.azi1!).toBeCloseTo(-29.60963004, 7);
  expect(arc.every(v => Math.abs(v.s12! - 9260) < 0.001 && Math.abs(v.azi1!) < 30)).toBe(true);
  expect(south!.every(p => earth.Inverse(...cc, ...p).s12! > 9260)).toBe(true);
});

type TcaPoint = [number, number];
const sectorPoints = (area: string, sector: string) =>
  tcaSectors.find(s => s.area === area && s.sector === sector)!.positions;

function polarFrom(center: TcaPoint, point: TcaPoint) {
  const v = geographiclib.Geodesic.WGS84.Inverse(...center, ...point);
  return { bearing: (v.azi1! + 360) % 360, nm: v.s12! / 1852 };
}

test("#504 RJTT AD2-26/28/29, RJAA AD2-31", () => {
  const sectors = tcaSectors.filter(s => s.area === "東京");
  expect(sectors.map(s => s.lower)).toEqual([4001, 5001, 6001, 5001, 6001, 4001, 5001, 6001]);
  for (const [i, sector] of sectors.entries()) {
    expect(sector).toMatchObject({ chart: "RJTT AD2-28", upper: 10000, effective: "2025-10-02",
      pca: i < 5
        ? { chart: "RJTT AD2-26", effective: "2026-04-16" }
        : { chart: "RJAA AD2-31", effective: "2026-11-26" },
      hours: i < 5 ? "毎日 08:00–21:00 JST" : "毎日 08:00–19:30 JST" });
  }
  const [central, east, outer, south, far, near, middle, end] = sectors.map(s => s.positions);
  const dms = (p: TcaPoint) => p.map(v => Math.round(v * 3600));
  expect(dms(central![0]!)).toEqual([35*3600 + 38*60 + 11, 139*3600 + 47*60 + 11]);
  expect(central!.slice(1, 5)).toEqual([east![0], ...east!.slice(5).reverse()]);
  expect(outer!.slice(-3).reverse()).toEqual(east!.slice(2, 5));
  expect(outer!).toHaveLength(16);
  expect(dms(outer![4]!)).toEqual([35*3600 + 48*60 + 57, 139*3600 + 56*60 + 29]);
  expect(far!.slice(0, 2).reverse()).toEqual(south!.slice(-2));
  expect(near!.slice(-2).reverse()).toEqual(middle!.slice(0, 2));
  expect(middle!.slice(-2).reverse()).toEqual(end!.slice(0, 2));
  const hnd: TcaPoint = [35 + 33/60 + 12/3600, 139 + 46/60 + 52/3600];
  const nrt: TcaPoint = [35 + 45/60 + 55/3600, 140 + 23/60 + 8/3600];
  const west = central!.slice(-185).map(p => polarFrom(hnd, p));
  expect(west.every((v, i) => Math.abs(v.nm - 5) < 1e-8 && Math.round(v.bearing) === (178 + i) % 360)).toBe(true);
  expect(near!.slice(1, -3).every(p => Math.abs(polarFrom(nrt, p).nm - 5) < 1e-8)).toBe(true);
});

test("#504 ROAH AD2-24, RODN AD2-7, ROTM AD2-6, ENR 5.1-9/10", () => {
  const sectors = tcaSectors.filter(s => s.area === "那覇");
  expect(sectors.map(s => [s.lower, s.upper])).toEqual([[2000,10000],[4000,10000],[3000,3999],[2000,3999]]);
  for (const sector of sectors) expect(sector).toMatchObject({
    chart: "ROAH AD2-24", effective: "2026-02-19", hours: "毎日 07:30–20:30 JST",
  });
  const [nw, outside, band, inside] = sectors.map(s => s.positions);
  const nhc: TcaPoint = [26 + 12/60 + 30.71/3600, 127 + 38/60 + 34.32/3600];
  const kadena: TcaPoint = [26 + 21/60 + 20.20/3600, 127 + 46/60 + 3.48/3600];
  const azimuths = (points: TcaPoint[], nm: number) => points.map(p => polarFrom(nhc, p))
    .filter(v => Math.abs(v.nm - nm) < 1e-8).map(v => v.bearing);
  const west = azimuths(nw!, 30);
  expect(west[0]).toBeCloseTo(293.62580624, 7);
  expect(west.at(-1)).toBeCloseTo(353.69696470, 7);
  expect(azimuths(nw!, 38)[0]).toBeCloseTo(350.29694747, 7);
  const edge = azimuths(outside!, 30);
  expect(edge[0]).toBeCloseTo(269.59606933, 7);
  expect(edge.at(-1)).toBeCloseTo(19.87487919, 7);
  expect(azimuths(outside!, 38).at(-1)).toBeCloseTo(269.74683266, 7);
  expect(azimuths(band!, 30).map(Math.round)).toEqual(Array.from({ length: 126 }, (_, i) => 45 + i));
  const start = outside!.findIndex(p => Math.abs(polarFrom(nhc, p).bearing - 170) < 1e-8);
  expect(outside!.slice(start, start + 126).reverse()).toEqual(band!.slice(0, 126));
  expect(band!.slice(126).reverse()).toEqual(inside!.slice(0, 126));
  expect(polarFrom(nhc, inside!.at(-1)!).nm).toBeCloseTo(15.75812119, 7);
  expect(polarFrom(nhc, inside!.at(-1)!).bearing).toBeCloseTo(45, 7);
  expect(inside!.slice(-82).every(p => Math.abs(polarFrom(kadena, p).nm - 5) < 1e-8)).toBe(true);
  expect(inside!.slice(-84, -82).map(p => p.map(v => Math.round(v * 36000)))).toEqual([
    [26*36000 + 16*600 + 337, 127*36000 + 48*600 + 450],
    [26*36000 + 17*600 + 169, 127*36000 + 49*600 + 201],
  ]);
});

test("#504 RJCC AD2-19, RJST AD2-10, RJSU AD2-6, RJSS AD2-12", () => {
  expect(tcaSectors.some(s => s.area === "仙台")).toBe(false);
  const su: TcaPoint = [38 + 14/60 + 8/3600, 140 + 55/60 + 23/3600];
  const arc = sectorPoints("松島", "霞目CTR直上").map(p => polarFrom(su, p));
  expect(arc.every(p => Math.abs(p.nm - 5) < 1e-8)).toBe(true);
  expect(arc[0]!.bearing).toBeCloseTo(252.28978615, 7);
  expect(arc.at(-1)!.bearing).toBeCloseTo(112.04354718, 7);
  const cj: TcaPoint = [42 + 47/60 + 40/3600, 141 + 39/60 + 59/3600];
  const west = sectorPoints("千歳", "西部");
  const sw = sectorPoints("千歳", "南西④");
  expect(west.slice(1, 6).reverse()).toEqual(sw.slice(-5));
  expect(polarFrom(cj, west.at(-1)!).bearing).toBeCloseTo(272.49743918, 7);
  expect(polarFrom(cj, sw[0]!).bearing).toBeCloseTo(228.86895921, 7);
  const hwe: TcaPoint = [41 + 46/60 + 26.51/3600, 140 + 49/60 + 55.98/3600];
  expect(polarFrom(hwe, west[5]!).nm).toBeCloseTo(45, 7);
  expect(polarFrom(cj, west[5]!).nm).toBeCloseTo(30, 7);
  expect(sectorPoints("千歳", "CTR西側").slice(-59).reverse()).toEqual(sectorPoints("千歳", "PCA北西①上下").slice(2));
});

test("#504 RJFF AD2-22/24, RJOO AD2-19, RJGG AD2-28", () => {
  const fuk = sectorPoints("福岡", "PCA直上");
  expect(fuk).toHaveLength(56);
  const ff: TcaPoint = [33 + 35/60 + 4/3600, 130 + 27/60 + 6/3600];
  expect(fuk.slice(5, -3).every(p => Math.abs(polarFrom(ff, p).nm - 5) < 1e-8)).toBe(true);
  const osaka = sectorPoints("関西", "大阪PCA3・4直上");
  expect(osaka.slice(0, 2).reverse()).toEqual(sectorPoints("関西", "大阪PCA2直上").slice(-2));
  const center: TcaPoint = [34 + 41/60 + 12/3600, 135 + 33/60 + 4/3600];
  expect(osaka.slice(5, -2).every(p => Math.abs(polarFrom(center, p).nm - 9) < 1e-8)).toBe(true);
  const nw = sectorPoints("中部", "CBE・KCC北西");
  const cbe: TcaPoint = [34 + 51/60 + 28.82/3600, 136 + 48/60 + 11.41/3600];
  expect(polarFrom(cbe, nw[23]!).nm).toBeCloseTo(32.28397882, 7);
  expect(polarFrom(cbe, nw[23]!).bearing).toBeCloseTo(339, 7);
  expect(nw.some(p => Math.abs(polarFrom(cbe, p).nm - 32.6549055673) < 1e-8)).toBe(true);
});


test("TCA overview preserves the approved paths, exclusions and frequency boundaries", () => {
  expect(tcaOverview).toHaveLength(170);
  expect(tcaOverview).toEqual(boundaries.map(line => line.positions));
  expect(tcaOverview.reduce((sum, line) => sum + line.length, 0)).toBe(26796);
  expect(createHash("sha256").update(JSON.stringify(boundaries)).digest("hex"))
    .toBe("09ba07286ffc3db7bf25cfb85646202f7dd02875811f44dd1c3f76b0dcc43bf3");
  const regions = boundaries.map(line => line.region);
  expect(new Set(regions).size).toBe(14);
  const regionsFor = (role: string) => boundaries.filter(line => line.role === role).map(line => line.region);
  expect(regionsFor("exclusion")).toEqual(["三沢", "百里"]);
  expect(regionsFor("frequency")).toEqual(["鹿児島・宮崎", "那覇", "那覇"]);
  expect(regionsFor("sector")).toEqual([...Array(6).fill("福岡"), "東京", "東京"]);
});

test("TCA paths have no loose ends or duplicate edges within a region", () => {
  const degree = new Map<string, number>();
  const edges = new Map<string, string>();
  const shared: string[][] = [];
  for (const { region, positions } of boundaries) {
    expect(positions.length).toBeGreaterThanOrEqual(2);
    expect(positions.every(([lat, lon]) => lat >= 20 && lat <= 46 && lon >= 120 && lon <= 150)).toBe(true);
    for (let i = 1; i < positions.length; i++) {
      const ends = [String(positions[i - 1]), String(positions[i])].sort();
      if (ends[0] === ends[1]) throw new Error("Zero-length TCA edge");
      for (const end of ends) {
        const vertex = region + end;
        degree.set(vertex, (degree.get(vertex) ?? 0) + 1);
      }
      const edge = ends.join("/");
      const other = edges.get(edge);
      if (other) shared.push([other, region]);
      edges.set(edge, region);
    }
  }
  expect([...degree].filter(([, count]) => count < 2)).toEqual([]);
  expect(shared).toEqual(Array(15).fill(["仙台", "松島"]));
});
