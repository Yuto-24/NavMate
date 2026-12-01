import { CRS, latLng, point } from "leaflet";
import geographiclib from "geographiclib-geodesic";
import polygonClipping, { type Pair } from "polygon-clipping";
import type { RjfmMapReference } from "./types";

const projection = CRS.EPSG3857;

function project(latitude: number, longitude: number): Pair {
  const { x, y } = projection.project(latLng(latitude, longitude));
  return [x, y];
}

export function rjfmPcaMapPositions(pca: RjfmMapReference["pca"]): [number, number][][][] {
  if (pca.polygonVertices.length < 3) return [];
  const outline = pca.polygonVertices.map(({ latitudeDeg, longitudeDeg }) => project(latitudeDeg, longitudeDeg));
  const { latitudeDeg, longitudeDeg } = pca.exclusionCenter;
  // WGS84 destinations at 1° intervals keep the 9 km arc's chord error below 0.4 m.
  const exclusion = Array.from({ length: 360 }, (_, bearing) => {
    const { lat2, lon2 } = geographiclib.Geodesic.WGS84.Direct(
      latitudeDeg, longitudeDeg, bearing, pca.exclusionRadiusKm * 1000,
    );
    return project(lat2!, lon2!);
  });

  // Clip in the same plane Leaflet uses to draw the straight edges.
  return polygonClipping.difference([outline], [exclusion]).map((polygon) =>
    polygon.map((ring) => ring.slice(0, -1).map(([x, y]) => {
      const { lat, lng } = projection.unproject(point(x, y));
      return [lat, lng];
    })),
  );
}
