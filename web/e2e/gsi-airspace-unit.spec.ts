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
  expect(new Set(tcaSectors.map(s => JSON.stringify(s.positions))).size).toBe(15);
  const circles = tcaSectors.filter(s => s.area !== "百里");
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
    ["5", 1500, 4999], ["25", 2000, 10000],
  ]);
  const [one, two, four, five, north] = sectors.map(s =>
    s.positions.map(point => point.map(n => Number(n.toFixed(8)))));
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
