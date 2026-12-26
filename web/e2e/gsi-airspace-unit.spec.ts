import geographiclib from "geographiclib-geodesic";
import { tcaSectors } from "../src/tca";
import { expect, test } from "@playwright/test";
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
  expect(tcaSectors).toHaveLength(34);
  expect(new Set(tcaSectors.map(s => s.area)).size).toBe(10);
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
    ["5", 1500, 4999], ["11", 3000, 3999], ["12", 2200, 3999],
    ["15", 3000, 7000], ["16", 2200, 7000], ["25", 2000, 10000],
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
  expect(five).toEqual([p15, p14, [35.93333333, 140.79611111], [36.04722222, 140.63416667]]);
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
  expect(chitose).toHaveLength(1);
  expect(chitose[0]).toMatchObject({ lower: 8001, upper: 16000, hours: "月–金 08:00–20:00 JST" });
  expect(chitose[0]!.positions.map(point => point.map(v => Math.round(v * 3600)))).toEqual([
    [155654, 509828], [155643, 510207], [155455, 509819],
  ]);
  const sectors = tcaSectors.filter(s => s.area === "中部");
  expect(sectors.map(s => s.lower)).toEqual([3001, 4000, 3500, 4000, 6000, 6001, 4001, 5001, 5501, 7001, 5501, 7001, 7001]);
  expect(sectors.filter(s => s.below).map(s => [s.sector, s.below])).toEqual([
    ["PCA南P3上下", [1500, 1799]], ["PCA南P6上下", [2501, 2999]],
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
