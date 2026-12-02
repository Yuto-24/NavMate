import geographiclib from "geographiclib-geodesic";

type Coordinate = [latitude: number, longitude: number];

const { Geodesic } = geographiclib;
const metersPerNm = 1852;

function offset(origin: Coordinate, bearing: number, distanceNm: number) {
  const point = Geodesic.WGS84.Direct(...origin, bearing, distanceNm * metersPerNm);
  return {
    coordinate: [point.lat2!, point.lon2!] as Coordinate,
    bearing: point.azi2!,
  };
}

/** WGS84 ground geometry shared by Planning MAP and a calculation-snapshot export. */
export function checkPointRuler(start: Coordinate, end: Coordinate, alongTrackFraction: number) {
  if (!(alongTrackFraction >= 0 && alongTrackFraction <= 1)) return null;
  const leg = Geodesic.WGS84.InverseLine(...start, ...end);
  if (!(leg.s13 > 0)) return null;

  // The fraction uses physical geodesic distance, not the adopted NAV LOG DIST.
  const position = leg.Position(leg.s13 * alongTrackFraction);
  const center: Coordinate = [position.lat2!, position.lon2!];
  return checkPointRulerAt(center, position.azi2!);
}

/** Use a saved abeam and its physical Leg's local course for snapshot exports. */
export function checkPointRulerAt(center: Coordinate, localCourse: number) {
  const crossBearing = localCourse + 90;
  const axis: Coordinate[] = [];
  const ticks: [Coordinate, Coordinate, Coordinate][] = [];

  for (const signedNm of [-3, -2, -1, 0, 1, 2, 3]) {
    if (signedNm === 0) {
      axis.push(center);
      continue;
    }
    const mark = offset(center, crossBearing + (signedNm < 0 ? 180 : 0), Math.abs(signedNm));
    axis.push(mark.coordinate);
    // Draw end caps longer. Orient ticks along the Leg, perpendicular to
    // the ruler's local bearing at each mark, not along a screen axis.
    const halfTickNm = Math.abs(signedNm) === 3 ? 0.4 : 0.25;
    ticks.push([
      offset(mark.coordinate, mark.bearing - 90, halfTickNm).coordinate,
      mark.coordinate,
      offset(mark.coordinate, mark.bearing + 90, halfTickNm).coordinate,
    ]);
  }
  return { axis, ticks };
}
