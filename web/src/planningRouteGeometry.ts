import geographiclib from "geographiclib-geodesic";

type MapCoordinate = [latitude: number, longitude: number];

const { Geodesic } = geographiclib;
const positionMask = Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.LONG_UNROLL;
const radiansPerDegree = Math.PI / 180;
const maxMercatorLatitude = 85.0511287798; // Leaflet EPSG:3857 limit.

export const planningMapMaxZoom = 19;

// Use projected degrees (360 per world). Budget subpixel chord error even at
// maximum zoom, leaving room for Leaflet's pixel rounding and simplification.
const chordTolerance = 0.35 * 360 / (256 * 2 ** planningMapMaxZoom);

function mercatorY(latitude: number): number {
  const clamped = Math.min(maxMercatorLatitude, Math.max(-maxMercatorLatitude, latitude));
  return Math.asinh(Math.tan(clamped * radiansPerDegree)) / radiansPerDegree;
}

function chordContains(start: MapCoordinate, end: MapCoordinate, sample: MapCoordinate): boolean {
  const x = end[1] - start[1];
  const y = mercatorY(end[0]) - mercatorY(start[0]);
  const dx = sample[1] - start[1];
  const dy = mercatorY(sample[0]) - mercatorY(start[0]);
  const lengthSquared = x * x + y * y;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (dx * x + dy * y) / lengthSquared));
  return Math.hypot(dx - t * x, dy - t * y) <= chordTolerance;
}

/** Display-only tessellation. Route nodes, their order, and calculation inputs stay intact. */
export function planningRoutePaths(coordinates: MapCoordinate[]): MapCoordinate[][] {
  const first = coordinates[0];
  if (!first || coordinates.length < 2) return [];

  let path = [first];
  const paths = [path];
  let previous = first;
  let worldOffset = 0;
  function append(point: MapCoordinate) {
    const longitude = point[1] - worldOffset;
    if (longitude < -180 || longitude > 180) {
      const edge = longitude < -180 ? -180 : 180;
      const fraction = (edge + worldOffset - previous[1]) / (point[1] - previous[1]);
      const startY = mercatorY(previous[0]);
      const latitude = Math.atan(Math.sinh((startY + fraction * (mercatorY(point[0]) - startY))
        * radiansPerDegree)) / radiansPerDegree;
      path.push([latitude, edge]);
      path = [[latitude, -edge]];
      paths.push(path);
      worldOffset += 2 * edge;
    }
    path.push(worldOffset === 0 ? point : [point[0], point[1] - worldOffset]);
    previous = point;
  }

  for (let index = 1; index < coordinates.length; index += 1) {
    const end = coordinates[index]!;
    const start = previous;
    const line = Geodesic.WGS84.InverseLine(start[0], start[1], end[0], end[1]);
    const sample = (distance: number): MapCoordinate => {
      const { lat2, lon2 } = line.Position(distance, positionMask);
      return [lat2!, lon2!];
    };
    const endOffset = 360 * Math.round((sample(line.s13)[1] - end[1]) / 360);
    const unrolledEnd: MapCoordinate = endOffset === 0 ? end : [end[0], end[1] + endOffset];

    function appendLeg(a: MapCoordinate, b: MapCoordinate, from: number, to: number) {
      const span = to - from;
      const middle = from + span / 2;
      const midpoint = sample(middle);
      // Quarter points detect an inflection even when the midpoint lies on the chord.
      if (span > 1 && (span > 250_000 || !chordContains(a, b, midpoint)
        || !chordContains(a, b, sample(from + span / 4))
        || !chordContains(a, b, sample(to - span / 4)))) {
        appendLeg(a, midpoint, from, middle);
        appendLeg(midpoint, b, middle, to);
      } else {
        append(b);
      }
    }
    appendLeg(start, unrolledEnd, 0, line.s13);
  }
  return paths;
}
