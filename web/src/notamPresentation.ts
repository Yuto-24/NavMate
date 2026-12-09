import geographiclib from "geographiclib-geodesic";
import { outsideTime, samePoint, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamGeometry, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
  textLine: "本文の座標線（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2}(?:\\.\\d{1,6})?)?)([NS])[ \\t]*(\\d{5}(?:\\d{2}(?:\\.\\d{1,6})?)?)([EW])";
const areaStart = /^\s*(?:(?:\(\d+\)|\d+\.)\s*)?(?:(?:(?:EXP\s+)?FLT\s+)?AREA|AIRSPACE)(?:\s*:\s*|\s+(?=BOUNDED BY )|\s*$)/i;
const geometryQualifier = /\b(?:EXC|EXCEPT|EXCLUD\w*|NOT|ALONG|ARC|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)\b/i;
const danglingQualifier = /^\s*\(?\s*(?:EXC|EXCEPT|EXCLUDING|EXCLUDED|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)[\s.:;)]*$/i;
const isGeometryMetadata = (line: string) =>
  /^\s*(?:\d+\.\s*)?(?:WT|NUMBER|FLT TIME|CONTACT INFORMATION|WX COND)\s*:/i.test(line)
  || /^\s*\(APRX QTE\/\d{1,3}DEG\s+\d+(?:\.\d+)?NM\s+FM\s+[A-Z]{4}\s+ARP\)\s*$/i.test(line)
  || (!geometryQualifier.test(line) && /^\s*\([A-Z0-9 ,.-]+(?:(?:-SHI|-GUN|-CHO|-MACHI|-MURA|-KEN)[A-Z0-9 ,.-]*|FACILITY IN [A-Z -]+)\)\s*$/i.test(line));
const coordinateToken = new RegExp(`^${coordinatePattern}$`, "i");
const tokens = () => new RegExp(`(?<![\\w.+])${coordinatePattern}(?![\\w.])`, "gi");
const wgs84 = geographiclib.Geodesic.WGS84;

export type NotamPlace = {
  areas: { rings: readonly (readonly NotamCoordinate[])[]; source: "aixm" | "text"; union?: true }[];
  points: { at: NotamCoordinate; original?: string }[];
  lines: { coordinates: readonly NotamCoordinate[]; source: "aixm" | "text" }[];
};

export type NotamExportEntry = { notice: NotamCandidate; place: NotamPlace; retrieved: string; expires: string; partial: boolean };

export function notamProjectScope(project: Project | null | undefined): string {
  if (!project) return "";
  return JSON.stringify([project.id, project.departure_airport_id, project.destination_airport_id,
    project.planned_departure_time_jst, project.route_nodes.map(node => [node.latitude_deg, node.longitude_deg])]);
}

export function outsideAirportTimes(validity: NotamValidity, planned: readonly string[]): boolean {
  return planned.length > 0 && planned.every(time => outsideTime(validity, { fromUtc: time, toUtc: time }));
}

function dms(value: string, width: number, limit: number, direction: string) {
  const degrees = Number(value.slice(0, width));
  const minutes = Number(value.slice(width, width + 2));
  const seconds = Number(value.slice(width + 2));
  if (degrees > limit || minutes >= 60 || seconds >= 60 || (degrees === limit && (minutes || seconds))) return null;
  return ("SW".includes(direction.toUpperCase()) ? -1 : 1) * (degrees + minutes / 60 + seconds / 3600);
}

function position(match: RegExpMatchArray): NotamCoordinate | null {
  const lat = dms(match[1]!, 2, 90, match[2]!);
  const lon = dms(match[3]!, 3, 180, match[4]!);
  return lat === null || lon === null ? null : [lat, lon];
}

type TextPosition = { at: NotamCoordinate; offset: number };
type TextFootprint =
  | { kind: "boundary"; positions: TextPosition[]; excluded: boolean }
  | { kind: "band" | "circle"; positions: TextPosition[]; radiusM: number };

function coordinateList(text: string, offset: number): TextPosition[] | null {
  const positions: TextPosition[] = [];
  let end = 0;
  for (const match of text.matchAll(new RegExp(coordinatePattern, "gi"))) {
    const between = text.slice(end, match.index);
    if (!(positions.length ? /^(?:\s*[-,]\s*|\s+)$/ : /^\s*$/).test(between)) return null;
    const at = position(match);
    if (!at || positions.length >= 64) return null;
    positions.push({ at, offset: offset + match.index });
    end = match.index + match[0].length;
  }
  return positions.length && /^\s*\.?\s*$/.test(text.slice(end)) ? positions : null;
}

const boundaryHead = /^BOUNDED BY (?:FLW|FOLLOWING) POINTS\s*:?\s*/i;
const circleHead = /^RADIUS\s+(\d+(?:\.\d+)?)\s*(NM|M)\s+CENTER\s+(?:(THE (?:FLW|FOLLOWING) POINTS)\s*:?\s*)?/i;
const bandHead = /^(\d+(?:\.\d+)?)\s*(NM|M)\s+EITHER SIDE OF (?:A )?LINE\s*:?\s*/i;

function textFootprints(text: string): TextFootprint[] {
  const lines = [...text.matchAll(/[^\r\n]+/g)];
  const starts = lines.flatMap((line, i) => areaStart.test(line[0]) ? [i] : []);
  // Inside an explicit area a bare RADIUS line may qualify or exclude part
  // of that area. Treat it as standalone only when there is no area heading.
  if (!starts.length) {
    const standalone = lines.findIndex(line => /^\s*RADIUS\s+/i.test(line[0]));
    if (standalone >= 0) starts.push(standalone);
  }
  if (!starts.length || lines.some(line => danglingQualifier.test(line[0]))
    || lines.slice(0, starts[0]).some(line => geometryQualifier.test(line[0]))) return [];
  return starts.slice(0, 64).flatMap((start, i): TextFootprint[] => {
    const clause = lines.slice(start, starts[i + 1]);
    const first = clause[0]!;
    const firstOffset = first.index!;
    const metadataAt = clause.findIndex((line, j) => j > 0 && isGeometryMetadata(line[0]));
    if (metadataAt >= 0 && !clause.slice(metadataAt).every(line => !line[0].trim() || isGeometryMetadata(line[0]))) return [];
    const last = clause[metadataAt < 0 ? clause.length - 1 : metadataAt - 1]!;
    const bodyOffset = firstOffset + (areaStart.exec(first[0])?.[0].length ?? first[0].match(/^\s*/)?.[0].length ?? 0);
    const raw = text.slice(bodyOffset, last.index! + last[0].length);
    const body = raw.trimStart();
    const contentOffset = bodyOffset + raw.length - body.length;
    const boundary = boundaryHead.exec(body);
    const circle = circleHead.exec(body);
    const band = bandHead.exec(body);
    const head = boundary ?? circle ?? band;
    if (!head) return [];
    const positions = coordinateList(body.slice(head[0].length), contentOffset + head[0].length);
    if (!positions) return [];
    if (boundary) return positions.length >= 2 ? [{ kind: "boundary", positions,
      excluded: start > 0 && geometryQualifier.test(lines[start - 1]![0]) && /\b(?:FLW|FOLLOWING|BELOW)\b/i.test(lines[start - 1]![0]) }] : [];
    if ((band || circle?.[3]) ? positions.length < 2 : positions.length !== 1) return [];
    const radiusM = Number(head[1]) * (head[2]?.toUpperCase() === "NM" ? 1852 : 1);
    return radiusM > 0 && radiusM <= 500_000 ? [{ kind: band ? "band" : "circle", positions, radiusM }] : [];
  });
}

function closedBoundary(path: readonly NotamCoordinate[]): NotamCoordinate[] | null {
  if (path.length < 3) return null;
  const ring = [...path];
  const first = ring[0]!;
  const last = ring.at(-1)!;
  if (samePoint(first, last)) ring[ring.length - 1] = first;
  else ring.push(first);
  return validNotamRings([ring]) ? ring : null;
}

export function notamTextBoundaries(text: string): NotamCoordinate[][] {
  return textFootprints(text).flatMap(footprint => {
    const ring = footprint.kind === "boundary" && !footprint.excluded && closedBoundary(footprint.positions.map(({ at }) => at));
    return ring ? [ring] : [];
  });
}

/** Only an explicit, fully parsed wide-area description can exclude a notice.
 * Incidental coordinates are useful for display but never establish absence.
 */
export function notamTextRouteLocation(notice: NotamCandidate): NotamCandidate["location"] {
  if (notice.location.kind !== "unresolved") return notice.location;
  const footprints = textFootprints(notice.text);
  const geometries = footprints.flatMap((footprint): NotamGeometry[] => {
    const coordinates = footprint.positions.map(({ at }) => at);
    if (footprint.kind === "circle") {
      return coordinates.map(at => ({ kind: "point", at, radiusM: footprint.radiusM }));
    }
    if (footprint.kind !== "boundary" || footprint.excluded) return [];
    const ring = closedBoundary(coordinates);
    if (ring) return [{ kind: "polygon", rings: [ring] }];
    return coordinates.length === 2 && !samePoint(coordinates[0]!, coordinates[1]!)
      ? [{ kind: "line", coordinates }] : [];
  });
  if (!geometries.length) return notice.location;
  // A single AREA clause at the beginning, with no discarded AREA clauses,
  // describes the footprint. Preambles and other clauses are not exhaustive.
  const complete = notice.location.reason === "wide-area"
    && /^\s*AREA(?:\s*:|\s+BOUNDED BY)/i.test(notice.text)
    && (notice.text.match(/[^\r\n]+/g) ?? []).filter(line => areaStart.test(line)).length === 1
    && footprints.length === 1
    && (footprints[0]?.kind !== "boundary" || geometries.every(geometry => geometry.kind === "polygon"));
  return { kind: "geographic", geometries, positiveOnly: !complete };
}

function direct([lat, lon]: NotamCoordinate, azimuth: number, meters: number): NotamCoordinate {
  const point = wgs84.Direct(lat, lon, azimuth, meters);
  return [point.lat2!, point.lon2!];
}

function rangeCircle(at: NotamCoordinate, radiusM: number, steps = 144): NotamCoordinate[] {
  const ring = Array.from({ length: steps }, (_, i) => direct(at, -i * 360 / steps, radiusM));
  return [...ring, ring[0]!];
}

// Flat ends at the first and last fixes. Each turn adds only the outer
// sector between the two strips. All parts wind the same way for map fill.
function rangeBand(path: NotamCoordinate[], radiusM: number, budget: number): NotamCoordinate[][] {
  const rings: NotamCoordinate[][] = [];
  const segments = path.slice(1).map((end, i) => wgs84.Inverse(path[i]![0], path[i]![1], end[0], end[1]));
  if (segments.some(edge => !edge.s12 || edge.s12 > 1_000_000)) return [];
  const steps = segments.map(edge => Math.ceil(edge.s12! / 10_000));
  const turns = segments.slice(1).flatMap((next, i) => {
    const incoming = segments[i]!.azi2!;
    const delta = ((next.azi1! - incoming + 540) % 360) - 180;
    return Math.abs(delta) < 1e-5 ? [] : [{ at: path[i + 1]!, delta,
      first: incoming - Math.sign(delta) * 90, steps: Math.ceil(Math.abs(delta) / 10) }];
  });
  if (steps.reduce((sum, n) => sum + 2 * n + 3, 0) + turns.reduce((sum, turn) => sum + turn.steps + 3, 0) > budget) return [];
  for (const [i, edge] of segments.entries()) {
    const [lat, lon] = path[i]!;
    const n = steps[i]!;
    const left: NotamCoordinate[] = [], right: NotamCoordinate[] = [];
    for (let j = 0; j <= n; j++) {
      const step = wgs84.Direct(lat, lon, edge.azi1!, j / n * edge.s12!);
      const at = [step.lat2!, step.lon2!] as const;
      left.push(direct(at, step.azi2! - 90, radiusM));
      right.push(direct(at, step.azi2! + 90, radiusM));
    }
    rings.push([...right, ...left.reverse(), right[0]!]);
  }
  for (const turn of turns) {
    const arc = Array.from({ length: turn.steps + 1 }, (_, i) =>
      direct(turn.at, turn.first + turn.delta * i / turn.steps, radiusM));
    rings.push([turn.at, ...(turn.delta > 0 ? arc.reverse() : arc), turn.at]);
  }
  return rings;
}

export function hasNotamLocation(place: NotamPlace): boolean {
  return place.areas.length > 0 || place.points.length > 0 || place.lines.length > 0;
}

export function notamPlace(notice: NotamCandidate): NotamPlace {
  const points: (NotamPlace["points"][number] & { offset: number })[] = [];
  for (const match of notice.text.matchAll(tokens())) {
    const at = coordinateToken.test(match[0]) && position(match);
    if (at) points.push({ at, original: match[0], offset: match.index });
  }
  const areas: NotamPlace["areas"] = [];
  const feedPoints: NotamPlace["points"] = [];
  const lines: NotamPlace["lines"] = [];
  const officialCircles: { at: NotamCoordinate; radiusM: number }[] = [];
  let hasOfficialPolygon = false;
  if (notice.location.kind === "geographic") for (const geometry of notice.location.geometries) {
    if (geometry.kind === "point" && geometry.radiusM === 0) feedPoints.push({ at: geometry.at });
    if (geometry.kind === "line" && geometry.coordinates.length >= 2)
      lines.push({ coordinates: geometry.coordinates, source: "aixm" });
    if (geometry.kind === "polygon" && validNotamRings(geometry.rings)) {
      areas.push({ rings: geometry.rings, source: "aixm" });
      hasOfficialPolygon = true;
    }
    if (geometry.kind === "point" && geometry.radiusM > 0 && geometry.radiusM <= 500_000) {
      areas.push({ rings: [rangeCircle(geometry.at, geometry.radiusM)], source: "aixm" });
      officialCircles.push(geometry);
    }
  }
  const drawn = new Set<number>();
  let textVertexBudget = 10_000;
  if (!hasOfficialPolygon) for (const footprint of textFootprints(notice.text)) {
    const path = footprint.positions.map(({ at }) => at);
    if (footprint.kind === "circle") {
      if (path.length * 145 > textVertexBudget) continue;
      textVertexBudget -= path.length * 145;
      for (const at of path) {
        const duplicate = officialCircles.some(official => Math.abs(official.radiusM - footprint.radiusM) <= 1
          && wgs84.Inverse(official.at[0], official.at[1], at[0], at[1]).s12! <= 1);
        if (!duplicate) areas.push({ rings: [rangeCircle(at, footprint.radiusM)], source: "text" });
      }
    } else if (officialCircles.length) continue;
    else if (footprint.kind === "band") {
      const rings = rangeBand(path, footprint.radiusM, textVertexBudget);
      if (!rings.length) continue;
      textVertexBudget -= rings.reduce((sum, ring) => sum + ring.length, 0);
      areas.push({ rings, source: "text", union: true });
    } else {
      if (path.length + 1 > textVertexBudget) continue;
      textVertexBudget -= path.length + 1;
      if (!path.some(([lat, lon]) => lat !== path[0]![0] || lon !== path[0]![1])) continue;
      const ring = closedBoundary(path);
      if (ring) areas.push({ rings: [ring], source: "text" });
      else lines.push({ coordinates: path, source: "text" });
    }
    for (const { offset } of footprint.positions) drawn.add(offset);
  }
  return { areas, lines, points: [...feedPoints, ...points.filter(({ offset }) => !drawn.has(offset)).map(({ at, original }) => ({ at, original }))] };
}

const runway = "(?:0[1-9]|[12]\\d|3[0-6])[LRC]?";
const runwayLabel = `(${runway}(?:/${runway})?)`;
const summaries: ReadonlyArray<readonly [RegExp, (match: RegExpMatchArray) => string]> = [
  [/^AD CLSD\.?$/, () => "空港は閉鎖"],
  [new RegExp(`^RWY ${runwayLabel} CLSD\\.?$`), m => `滑走路 ${m[1]} は閉鎖`],
  [/^TWY ([A-Z][0-9]{0,2}) CLSD\.?$/, m => `誘導路 ${m[1]} は閉鎖`],
  [new RegExp(`^RWY ${runwayLabel} (EDGE|CL) LGT U/S\\.?$`),
    m => `滑走路 ${m[1]} の${m[2] === "EDGE" ? "滑走路灯" : "中心線灯"}は使用不可`],
];

const explanationCopy = {
  unmanned: "無人航空機の飛行",
  bvlos: "無人航空機の目視外飛行（固定翼）",
  gliding: "パラグライダー・ハンググライダーの飛行",
  vmc: "有視界気象状態（VMC）のみ",
  marking: "障害物の昼間標識が消失",
  obstacleLight: "障害物灯は使用不可",
  spot: (id: string) => `駐機スポット ${id} の閉鎖通知`,
  avoid: "小型VFR機に空域の回避を強く要請",
  schedule: "時間指定あり（D項）",
  medevac: "医療搬送便を除く",
  separator: " ／ ",
} as const;

// A line can be a known notification heading without making the remaining
// free text, applicability or time schedule eligible for automatic interpretation.
export function explainNotam(notice: NotamCandidate): string | null {
  if (/(?:^|\s)NOTAMC(?:\s|$)/i.test(notice.source?.header ?? "")) return null;
  const lines = notice.text.trim().toUpperCase().split(/\r?\n/)
    .map(line => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const [heading = "", ...body] = lines;
  const qualifier = /\b(?:EXC|EXCEPT\w*|EXCLUD\w*|EXEMPT\w*|UNLESS|PPR|OTHER THAN|SUBJECT TO|PROVIDED THAT)\b/;
  const qualifiedLines = lines.filter(line => qualifier.test(line));
  const inlineMedevac = !body.length && / EXC MEDEVAC\.?$/.test(heading);
  const remarkMedevac = body.some(line => /^(?:RMK\s*:\s*)?EXC MEDEVAC\.?$/.test(line));
  if (qualifiedLines.length && (qualifiedLines.length !== 1 || !(inlineMedevac || remarkMedevac))) return null;
  let summary: string | undefined;
  let closure = false;
  const conditions: string[] = [];
  if (heading === "UNMANNED ACFT:") summary = explanationCopy.unmanned;
  else if (heading === "BEYOND VISUAL LINE OF SIGHT UNMANNED ACFT(FIXED WING):") summary = explanationCopy.bvlos;
  else if (heading === "PARA-GLD AND HANG-GLD FLT:") {
    summary = explanationCopy.gliding;
    const weather = /^(?:\d+\.\s*)?WX COND\s*:/;
    const weatherIndex = body.findIndex(line => weather.test(line));
    if (weatherIndex >= 0) {
      const vmcOnly = /^(?:\d+\.\s*)?WX COND\s*:\s*VMC ONLY\.?$/;
      const contact = /^(?:\d+\.\s*)?RMK\s*:\s*CTC (?:TWR|ATC)\.?$/;
      if (!vmcOnly.test(body[weatherIndex]!) || !body.slice(weatherIndex + 1).every(line => contact.test(line))) return null;
      conditions.push(explanationCopy.vmc);
    }
  } else if (/^OBST DAY MARKING ERASED\.?$/.test(heading)) summary = explanationCopy.marking;
  else if (/^OBST LGT U\/S\.?$/.test(heading)) summary = explanationCopy.obstacleLight;
  else if (heading === "ALL SMALL VFR ACFT ARE STRONGLY REQUESTED TO AVOID FLYING THE AIRSPACE") summary = explanationCopy.avoid;
  else {
    const statement = inlineMedevac ? heading.replace(/ EXC MEDEVAC\.?$/, "") : heading;
    const spot = /^SPOT ([A-Z]?[0-9]{1,3}[A-Z]?) CLSD\.?$/.exec(statement);
    if (spot && (!body.length || (body.length === 1 && remarkMedevac))) {
      summary = explanationCopy.spot(spot[1]!);
      closure = true;
    } else if (!body.length) {
      for (const [pattern, render] of summaries) {
        const match = pattern.exec(statement);
        if (match) {
          summary = render(match);
          closure = statement.replace(/\.$/, "").endsWith(" CLSD");
          break;
        }
      }
    }
  }
  if (!summary || (qualifiedLines.length && !closure)) return null;
  if (qualifiedLines.length) conditions.push(explanationCopy.medevac);
  if (notice.validity.schedule || notice.source?.d) conditions.push(explanationCopy.schedule);
  return [summary, ...conditions].join(explanationCopy.separator);
}

const time = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function notamJst(value: string) {
  return `${time.format(new Date(value))} ${notamPeriodCopy.zone}`;
}

export function notamValidityText(notice: NotamCandidate) {
  const { startUtc, end } = notice.validity;
  return `${startUtc ? notamJst(startUtc) : "不明"} ～ ${
    end.kind === "fixed" || end.kind === "estimated" ? notamJst(end.utc) + (end.kind === "estimated" ? "（EST）" : "")
      : end.kind === "permanent" ? "PERM" : "不明"}`;
}

export const notamPeriodCopy = {
  from: "FROM:",
  to: "TO  :",
  zone: "JST",
} as const;

// Use normalized validity only. Raw UTC values in B/C stay separate.
export function notamDisplayValidity(notice: NotamCandidate): string | null {
  const { startUtc, end } = notice.validity;
  if (!startUtc && end.kind === "unknown") return null;
  const from = startUtc ? notamJst(startUtc) : "—";
  const to = end.kind === "permanent" ? "PERM" : "utc" in end
    ? notamJst(end.utc) + (end.kind === "estimated" ? " (EST)" : "") : "—";
  return `${notamPeriodCopy.from} ${from}\n${notamPeriodCopy.to} ${to}`;
}
