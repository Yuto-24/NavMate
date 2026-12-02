import type { VerticalProfile } from "./types";

const playbackSeconds = 120;
const eyeHeightMeters = 1.2;
const mix = (from: number, to: number, fraction: number) => from + (to - from) * fraction;
const shortestTurn = (degrees: number) => ((degrees % 360 + 540) % 360) - 180;
const smooth = (u: number) => u * u * (3 - 2 * u);

export function verticalProfileTour(profile: VerticalProfile, escapedName: string): string {
  const points = profile.segments.flatMap(segment => segment.points)
    .filter((point, i, all) => !i || point.elapsed_seconds > all[i - 1]!.elapsed_seconds);
  if (points.length < 2) return "";
  const first = points[0]!.elapsed_seconds;
  const duration = points[points.length - 1]!.elapsed_seconds - first;
  const times = points.map(p => (p.elapsed_seconds - first) / duration * playbackSeconds);
  const heights = points.map(p => p.altitude_ft_msl * 0.3048);
  const pitches: number[] = [];
  const courses: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!, to = points[i]!;
    const east = shortestTurn(to.longitude_deg - from.longitude_deg) *
      Math.cos((from.latitude_deg + to.latitude_deg) * Math.PI / 360);
    const north = to.latitude_deg - from.latitude_deg;
    const course = east || north ? Math.atan2(east, north) * 180 / Math.PI : courses[i - 2] ?? 0;
    courses.push(course);
    const rise = heights[i]! - heights[i - 1]!;
    pitches.push(Math.abs(rise) < 0.000001 ? 0 : rise > 0 ? 7.5 : -2);
  }
  const headings = points.map((_, i) => {
    const incoming = courses[Math.max(0, i - 1)]!;
    return incoming + shortestTurn((courses[i] ?? incoming) - incoming) / 2;
  });
  const boundaries = pitches.flatMap((pitch, i) => i && pitch !== pitches[i - 1]! ? [i] : []);
  const transitions = boundaries.map((index, n) => {
    const time = times[index]!;
    const width = Math.min(1.8, (time - times[boundaries[n - 1] ?? 0]!) / 2,
      (times[boundaries[n + 1] ?? times.length - 1]! - time) / 2);
    let start = index - 1;
    while (start > 0 && times[start]! > time - width) start--;
    const fraction = (time - width - times[start]!) / (times[start + 1]! - times[start]!);
    return { index, time, width, startHeight: mix(heights[start]!, heights[start + 1]!, fraction) };
  });

  const frames: string[] = [];
  let transitionIndex = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]!, to = points[i + 1]!;
    const span = times[i + 1]! - times[i]!;
    const steps = Math.ceil(span / 0.2);
    for (let step = i === 0 ? 0 : 1; step <= steps; step++) {
      const u = step / steps;
      const time = mix(times[i]!, times[i + 1]!, u);
      while (transitionIndex < transitions.length &&
        time > transitions[transitionIndex]!.time + transitions[transitionIndex]!.width) transitionIndex++;
      let height = mix(heights[i]!, heights[i + 1]!, u);
      let pitch = pitches[i]!;
      const transition = transitions[transitionIndex];
      if (transition && time >= transition.time - transition.width) {
        const { index, width, startHeight } = transition;
        const progress = (time - transition.time + width) / (2 * width);
        pitch = mix(pitches[index - 1]!, pitches[index]!, smooth(progress));
        if (pitches[index - 1]! > 0 && pitches[index]! === 0) {
          // Integral of the easing climb rate. Reach the plateau without a height or pitch step.
          height = mix(startHeight, heights[index]!, 2 * progress - 2 * progress ** 3 + progress ** 4);
        }
      }
      const lon = shortestTurn(from.longitude_deg + shortestTurn(to.longitude_deg - from.longitude_deg) * u);
      const heading = shortestTurn(headings[i]! + shortestTurn(headings[i + 1]! - headings[i]!) * smooth(u));
      frames.push(`<gx:FlyTo><gx:duration>${step ? span / steps : 0}</gx:duration><gx:flyToMode>${step ? "smooth" : "bounce"}</gx:flyToMode><Camera><longitude>${lon}</longitude><latitude>${mix(from.latitude_deg, to.latitude_deg, u)}</latitude><altitude>${height + eyeHeightMeters}</altitude><heading>${heading}</heading><tilt>${90 + pitch}</tilt><roll>0</roll><altitudeMode>absolute</altitudeMode></Camera></gx:FlyTo>`);
    }
  }
  // Hide the extruded path and icons during playback. Earth restores them when the tour exits.
  const hideLayers = '<gx:AnimatedUpdate><gx:duration>0</gx:duration><Update><targetHref/><Change>' +
    ["flightPath", "routePoints", "checkPoints"].map(id => `<Folder targetId="${id}"><visibility>0</visibility></Folder>`).join("") +
    '</Change></Update></gx:AnimatedUpdate>';
  return `<gx:Tour><name>${escapedName}</name><gx:Playlist>${hideLayers}${frames.join("")}</gx:Playlist></gx:Tour>`;
}
