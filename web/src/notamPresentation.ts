import geographiclib from "geographiclib-geodesic";
import { outsideTime, samePoint, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamGeometry, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
  inferredArea: "共有頂点から方位記号を補った参考区域",
  textLine: "本文の座標線（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2}(?:\\.\\d{1,6})?)?)([NS])[ \\t]*(\\d{5}(?:\\d{2}(?:\\.\\d{1,6})?)?)([EW])";
const areaStart = /^\s*(?:(?:\(\d+\)|\d+\.|\d+[ \t]+)\s*)?(?:(?:(?:EXP\s+)?FLT\s+|HLDG\s+)?AREA|AIRSPACE|PLACE|PSN(?=\s*:\s*BOUNDED BY\b))\b\s*:?\s*/i;
const geometryQualifier = /\b(?:EXC|EXCEPT|EXCLUD\w*|NOT|ALONG|ARC|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)\b/i;
const danglingQualifier = /^\s*\(?\s*(?:EXC|EXCEPT|EXCLUDING|EXCLUDED|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)[\s.:;)]*$/i;
const isGeometryMetadata = (line: string) =>
  /^\s*(?:\d+[. ]\s*)?HGT\s*:\s*\d+(?:\.\d+)?\s*FT(?: (?:AGL|AMSL))?\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?(?:NUMBER|NR)\s*:\s*\d+(?:\/EACH)?\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?WT\s*:\s*\d+(?:\.\d+)?\s*KG\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?FLT TIME\s*:\s*(?:HJ|\d{4}\/(?:\d{4}|SS))\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?CHARACTERISTICS\s*:\s*DIAMETER\/\d+(?:\.\d+)?M(?: \(TEAR DROP TYPE\))?\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?WX COND\s*:\s*VMC ONLY\s*$/i.test(line)
  || /^\s*USING ACFT\s*:\s*[A-Z][A-Z0-9-]*(?:[ \t]*,[ \t]*[A-Z][A-Z0-9-]*)*\s*$/i.test(line)
  || /^\s*SFC\s*\/\s*\d+\s*FT\s+(?:AMSL|AGL)\s*$/i.test(line)
  || /^\s*TOTAL-WT\s*\/\s*APRX\s+\d+(?:\s*-\s*\d+)?KG(?:\s+COLOR\/[A-Z ,./-]+)?\s*$/i.test(line)
  || /^\s*\(APRX QTE\/\d{1,3}DEG\s+\d+(?:\.\d+)?(?:NM|KM|M)\s+FM\s+[A-Z]{4}\s+ARP\)\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?RMK\s*:\s*(?:\(1\)\s*)?WX MNM,\s*INSTRUMENT APCH PROC,\s*SID,\s*STAR NO CHANGE\s*$/i.test(line)
  || /^\s*\(\d+\)\s*OBST (?:LGT(?: AND OBST DAY MARKING)?|DAY MARKING) INSTL\s*$/i.test(line)
  || /^\s*RMK\s*:\s*THIS AREA IS INCLUDED IN [A-Z]{1,4}\d+(?:-\d+)?(?:\s*,\s*[A-Z]{1,4}\d+(?:-\d+)?)*\s*$/i.test(line)
  || /^\s*(?:RMK\s*:\s*|\(\d+\)\s*)?THIS NOTAM WILL BE INCORPORATED IN SUP\s*$/i.test(line)
  || (!geometryQualifier.test(line) && /^\s*\([A-Z0-9 ,.-]+(?:(?:-SHI|-GUN|-CHO|-MACHI|-MURA|-KEN|-KU)[A-Z0-9 ,.-]*|FACILITY IN [A-Z -]+)\)\s*$/i.test(line))
  || /^\s*\([0-9 A-Z.-]*(?:BFR|BEYOND|AFT) RWY [0-9]{2}[LRC]? THR AND [0-9 A-Z.-]*(?:LEFT|RIGHT)[0-9 A-Z.-]* RCL\)\s*$/i.test(line);

// Wrapped rows are metadata only when the complete parenthetical is recognized.
function geometryMetadataLength(lines: readonly RegExpMatchArray[], start: number): number {
  const safeMetadata = (text: string) => /^\s*CONTACT INFORMATION\s*:\s*NOT AVBL\s*$/i.test(text)
    || (!geometryQualifier.test(text) && !tokens().test(text) && isGeometryMetadata(text));
  if (safeMetadata(lines[start]![0])) return 1;
  const first = lines[start]![0].trim();
  const second = lines[start + 1]?.[0].trim() ?? "";
  const third = lines[start + 2]?.[0].trim() ?? "";
  const aircraftWithCount = "[A-Z][A-Z0-9-]*[ \\t]+X[ \\t]+[1-9]\\d*";
  const manifest = new RegExp("^USING ACFT\\s*:\\s*" + aircraftWithCount
    + "(?:\\s*,\\s*" + aircraftWithCount + ")*$", "i");
  if (manifest.test(first)) return 1;
  if (first.endsWith(",") && manifest.test(first + " " + second)) return 2;
  if (/^(?:\d+\.\s*)?COOR\s*:\s*[A-Z0-9 -]+$/i.test(first) && !geometryQualifier.test(first)
    && /^\(TEL\s*:?\s*[\d -]+(?:\s+EXTEN(?:SION|SHION)\s+\d+)?\)$/i.test(second)) return 2;
  if (/^FLT ALT\s*:\s*SFC\/BLW \d+FT AMSL WITHIN [A-Z]+\d+, OTHER AREA SFC\/\d+FT AMSL$/i.test(first)) return 1;
  if (/^RMK\s*:\s*\(1\)WX MNM,\s*INSTRUMENT APCH PROC,\s*SID CHANGE,\s*SEE NOTAM [A-Z]{8}$/i.test(first)
    && /^[A-Z]\d+\/\d{2}(?:\s*-\s*[A-Z]\d+\/\d{2})?$/i.test(second)
    && /^\(2\)STAR NO CHANGE$/i.test(third)) return 3;
  if (/^OBST ID\s*:\s*[A-Z0-9]+$/i.test(first)) return 1;
  // This line divides vertical limits inside the stated outer boundary.
  const divider = /^BDRY LINE\s*:\s*A LINE CONNECTING\s+(.+)$/i.exec(second);
  if (/^FLT ALT\s*:\s*\(1\)AT OR BLW \d+FT (?:AMSL|AGL) \((?:WEST|EAST|NORTH|SOUTH) SIDE OF BLW BDRY LINE\)$/i.test(first)
    && divider && coordinateList(divider[1]!, 0)?.length === 2
    && /^\(2\)AT OR BLW \d+FT (?:AMSL|AGL)\s*\(OTHER AREA\)$/i.test(third)) return 3;
  if (!first.startsWith("(") || first.includes(")")) return 0;
  let joined = first;
  for (let i = start + 1; i < Math.min(start + 8, lines.length); i++) {
    joined += " " + lines[i]![0].trim();
    if (joined.includes(")")) return safeMetadata(joined) ? i - start + 1 : 0;
  }
  return 0;
}
const coordinateToken = new RegExp(`^${coordinatePattern}$`, "i");
const tokens = () => new RegExp(`(?<![\\w.+])${coordinatePattern}(?![\\w.])`, "gi");
const wgs84 = geographiclib.Geodesic.WGS84;

export type NotamPlace = {
  areas: { rings: readonly (readonly NotamCoordinate[])[]; source: "aixm" | "text"; union?: true; inferred?: true }[];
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
  | { kind: "reference-line"; positions: TextPosition[] }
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

const boundaryHead = /^BOUNDED BY (?:FLW|FOLLOWING) POINTS?\b\s*:?\s*/i;
const circleHead = /^RADIUS\s+(\d+(?:\.\d+)?)\s*(NM|KM|M)\s+CENTER\s+(?:(THE (?:FLW|FOLLOWING) POINTS)\s*:?\s*)?/i;
const withinCircleHead = /^WI\s+A\s+RADIUS\s+OF\s+(\d+(?:\.\d+)?)\s*(NM|KM|M)\s+OF\s+/i;
const bandHead = /^(\d+(?:\.\d+)?)\s*(NM|M)\s+EITHER SIDE OF (?:A )?LINE\s*:?\s*/i;

const shapeDeclaration = /\b(?:BOUNDED BY|RADIUS|AROUND|EITHER SIDE OF|(?:NORTH|EAST|SOUTH|WEST) OF|WITHIN \d+(?:\.\d+)?\s*(?:NM|KM|M)|ARC (?:OF|FROM))\b/i;
// Each numbered block under an explicit AREA declaration has its own
// boundary and altitude. Never connect one block's vertices to the next.
function numberedBoundaries(text: string): TextFootprint[] | null {
  const head = /^[ \t]*(?:\d+\.[ \t]*)?(?:EXP[ \t]+)?FLT[ \t]+AREA:[ \t]*BOUNDED BY (?:FLW|FOLLOWING) POINTS[ \t]*\r?\n/im.exec(text);
  if (!head || geometryQualifier.test(text)) return null;
  const prefix = text.slice(0, head.index);
  if (shapeDeclaration.test(prefix) || prefix.split(/\r?\n/).some(line => areaStart.test(line))) return null;
  const bodyStart = head.index + head[0].length;
  const pattern = /[ \t\r\n]*\((\d{1,2})\)[ \t]*([0-9NSEW. ,\t\r\n-]+?)\r?\n[ \t]*SFC[ \t]*\/[ \t]*\d+[ \t]*FT[ \t]+(?:AMSL|AGL)[ \t]*(?=\r?$)/iym;
  pattern.lastIndex = bodyStart;
  const out: TextFootprint[] = [];
  let end = bodyStart;
  for (let i = 1; i <= 16; i++) {
    const block = pattern.exec(text);
    if (!block) break;
    if (Number(block[1]) !== i) return null;
    const offset = block.index + block[0].indexOf(block[2]!);
    const positions = coordinateList(block[2]!, offset);
    if (!positions || positions.length < 4 || !samePoint(positions[0]!.at, positions.at(-1)!.at)
      || !validNotamRings([positions.map(p => p.at)])) return null;
    out.push({ kind: "boundary", positions, excluded: false });
    end = pattern.lastIndex;
  }
  // Accept only the explicit form. Another unparsed sub-area is not a
  // complete geometry and must remain for manual review.
  if (!out.length) return null;
  const tail = [...text.slice(end).matchAll(/[^\r\n]+/g)];
  for (let i = 0; i < tail.length;) {
    const length = geometryMetadataLength(tail, i);
    if (!length) return null;
    i += length;
  }
  return out;
}

function textFootprints(text: string): (TextFootprint | "unsupported")[] {
  const numbered = numberedBoundaries(text);
  if (numbered) return numbered;
  const lines = [...text.matchAll(/[^\r\n]+/g)];
  const starts = lines.flatMap((line, i) => areaStart.test(line[0]) ? [i] : []);
  const numberedHead = /^\s*(?:(?:\d+\.?\s*)?PSN\s*:\s*)?\((\d{1,2})\)\s*(?=BOUNDED BY\b)/i;
  const numberedMarkers = lines.flatMap((line, i) => {
    const match = numberedHead.exec(line[0]);
    return match ? [{ i, ordinal: Number(match[1]), length: match[0].length }] : [];
  });
  const numberedStart = numberedMarkers[0]?.i;
  const numberedParts = new Map<number, number>();
  const sectionHead = /^\s*(?:\d+\.?\s*)?(?:PSN|(?:EXP\s+)?FLT\s+AREA)\s*:\s*$/i;
  const standaloneHead = numberedStart !== undefined && sectionHead.test(lines[numberedStart - 1]?.[0] ?? "");
  if (numberedStart !== undefined && (standaloneHead || /\bPSN\s*:/i.test(lines[numberedStart]![0]))) {
    if (numberedMarkers.some((part, i) => part.ordinal !== i + 1)) return ["unsupported"];
    const emptyStart = standaloneHead ? starts.indexOf(numberedStart - 1) : -1;
    if (emptyStart >= 0) starts.splice(emptyStart, 1);
    for (const part of numberedMarkers) {
      numberedParts.set(part.i, part.length);
      if (!starts.includes(part.i)) starts.push(part.i);
    }
    starts.sort((a, b) => a - b);
  }
  // Inside an explicit area a bare RADIUS line may qualify or exclude part
  // of that area. Treat it as standalone only when there is no area heading.
  if (!starts.length) {
    const standalone = lines.findIndex(line => /^\s*RADIUS\s+/i.test(line[0]));
    if (standalone >= 0) starts.push(standalone);
  }
  if (!starts.length || lines.some(line => danglingQualifier.test(line[0]))
    || lines.slice(0, starts[0]).some(line => geometryQualifier.test(line[0]))) {
    return shapeDeclaration.test(text) ? ["unsupported"] : [];
  }
  const footprints = starts.slice(0, 64).flatMap((start, i): (TextFootprint | "unsupported")[] => {
    const clause = lines.slice(start, starts[i + 1]);
    const first = clause[0]!;
    const firstOffset = first.index!;
    const metadataAt = clause.findIndex((_, j) => j > 0 && geometryMetadataLength(clause, j) > 0);
    if (metadataAt >= 0) {
      for (let j = metadataAt; j < clause.length;) {
        const n = !clause[j]![0].trim() ? 1 : geometryMetadataLength(clause, j);
        if (!n) return ["unsupported"];
        j += n;
      }
    }
    const last = clause[metadataAt < 0 ? clause.length - 1 : metadataAt - 1]!;
    const bodyOffset = firstOffset + (numberedParts.get(start) ?? areaStart.exec(first[0])?.[0].length ?? first[0].match(/^\s*/)?.[0].length ?? 0);
    const raw = text.slice(bodyOffset, last.index! + last[0].length);
    const body = raw.trimStart();
    const contentOffset = bodyOffset + raw.length - body.length;
    const boundary = boundaryHead.exec(body);
    const circle = circleHead.exec(body) ?? withinCircleHead.exec(body);
    const band = bandHead.exec(body);
    const head = boundary ?? circle ?? band;
    if (!head) return coordinateList(body.replace(/^PSN\s*:\s*/i, ""), contentOffset) ? [] : ["unsupported"];
    const shapeText = body.slice(head[0].length);
    const positions = coordinateList(circle ? shapeText.replace(/[ \t]*\([A-Z]{4} ARP\)[ \t]*$/i, "") : shapeText,
      contentOffset + head[0].length);
    if (!positions) return ["unsupported"];
    if (numberedParts.has(start) && (!boundary || positions.length < 4 || !samePoint(positions[0]!.at, positions.at(-1)!.at)))
      return ["unsupported"];
    if (boundary && /\bPSN\s*:/i.test(first[0]) && !validNotamRings([positions.map(p => p.at)]))
      return positions.length >= 2 ? [{ kind: "reference-line", positions }] : ["unsupported"];
    if (boundary) return positions.length >= 2 ? [{ kind: "boundary", positions,
      excluded: start > 0 && geometryQualifier.test(lines[start - 1]![0]) && /\b(?:FLW|FOLLOWING|BELOW)\b/i.test(lines[start - 1]![0]) }] : ["unsupported"];
    if ((band || circle?.[3]) ? positions.length < 2 : positions.length !== 1) return ["unsupported"];
    const unit = head[2]?.toUpperCase();
    const radiusM = Number(head[1]) * (unit === "NM" ? 1852 : unit === "KM" ? 1000 : 1);
    return radiusM > 0 && radiusM <= 500_000 ? [{ kind: band ? "band" : "circle", positions, radiusM }] : ["unsupported"];
  });
  if (starts.length > 64) footprints.push("unsupported");
  return footprints;
}

function closedBoundary(path: readonly NotamCoordinate[]): NotamCoordinate[] | null {
  if (path.length < 3) return null;
  const ring = path.filter((point, i) => i === 0 || !samePoint(point, path[i - 1]!));
  if (ring.length < 3) return null;
  const first = ring[0]!;
  const last = ring.at(-1)!;
  if (samePoint(first, last)) ring[ring.length - 1] = first;
  else ring.push(first);
  return validNotamRings([ring]) ? ring : null;
}

function* textPoints(text: string) {
  // Keep offsets intact when a release list is followed by a separate area.
  const source = balloonReleaseHeader.test(text) ? text.replace(/^([ \t]*[A-Z])\.(?=\d)/gim, "$1 ") : text;
  for (const match of source.matchAll(tokens())) {
    const at = coordinateToken.test(match[0]) && position(match);
    if (at) yield { at, original: match[0], offset: match.index };
  }
}

function boundaryGeometry(path: NotamCoordinate[]): NotamGeometry | null {
  if (path.every(at => samePoint(at, path[0]!))) return null;
  const ring = closedBoundary(path);
  return ring ? { kind: "polygon", rings: [ring] } : { kind: "line", coordinates: path };
}

// A stated circle minus a directional cut is bounded by the full circle.
// Use it only to establish that the route is certainly outside.
export function notamCircleExclusionEnvelope(text: string): NotamGeometry | null {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!/^AEROBATICS\s*:$/i.test(lines[0] ?? "")) return null;
  const area = /^AREA\s*:\s*WI A RADIUS OF (\d+(?:\.\d+)?)\s*NM OF (\S+?)(?:\s*\([A-Z]{4} ARP\))?$/i.exec(lines[1] ?? "");
  const exclusion = /^EXC (?:EAST|WEST|NORTH|SOUTH) SIDE FM (\S+)$/i.exec(lines[2] ?? "");
  if (!area || !exclusion) return null;
  const center = coordinateToken.exec(area[2]!);
  const edge = coordinateToken.exec(exclusion[1]!);
  const radiusM = Number(area[1]) * 1852;
  const at = center && position(center);
  if (!at || !edge || !position(edge) || radiusM <= 0 || radiusM > 500_000) return null;
  const knownTail = (line: string) => !tokens().test(line) && !geometryQualifier.test(line)
    && !shapeDeclaration.test(line) && (isGeometryMetadata(line)
    || /^(?:USING ACFT|COOR)\s*:[ A-Z0-9.,/-]+$/i.test(line)
    || /^\(TEL\s+[0-9-]+(?:\s+EXTENSION\s+\d+)?\)$/i.test(line));
  return lines.slice(3).every(knownTail) ? { kind: "point", at, radiusM } : null;
}

// Only complete, consecutively numbered position lists count as point-only.
function numberedPositions(rows: readonly string[], annotate: boolean): NotamCoordinate[] | null {
  const pattern = new RegExp("^\\((\\d{1,2})\\)\\s*(" + coordinatePattern + ")$", "i");
  const points: NotamCoordinate[] = [];
  let i = 0;
  for (; i < rows.length;) {
    const row = pattern.exec(rows[i]!);
    if (!row) break;
    const match = coordinateToken.exec(row[2]!);
    const at = match && position(match);
    if (!at || Number(row[1]) !== points.length + 1 || points.length >= 64) return null;
    points.push(at);
    i++;
    if (annotate) {
      if (!rows[i] || !isGeometryMetadata(rows[i]!) || !/\bRWY\b.*\bRCL\)$/i.test(rows[i]!)) return null;
      i++;
    }
  }
  const tail = [...rows.slice(i).join("\n").matchAll(/[^\n]+/g)];
  for (let j = 0; j < tail.length;) {
    const length = geometryMetadataLength(tail, j);
    if (!length) return null;
    j += length;
  }
  return points.length > 1 ? points : null;
}

export function notamObstacleExclusionEnvelope(text: string): NotamGeometry | null {
  const rows = text.trim().split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const start = rows.findIndex(row => /^(?:1[. ]+)?PSN\s*:\s*BOUNDED BY (?:FLW|FOLLOWING) POINTS?\s*:?$/i.test(row));
  if (start < 1 || !/^CRANE EXIST (?:ABV|BLW) (?:APCH|TRANSITIONAL) SFC\b/i.test(rows[0]!)
    || !rows.slice(1, start).every(row => /^\d{2}[LRC]?\/\d{2}[LRC]?$/.test(row))) return null;
  const positions = numberedPositions(rows.slice(start + 1), true);
  if (!positions || positions.length < 3 || !closedBoundary(positions)) return null;
  const at = positions[0]!;
  // Every edge of the closed chain is within half its perimeter of any
  // vertex. Use the resulting outer bound, never a guessed polygon.
  const perimeter = positions.reduce((sum, [lat, lon], i) => {
    const [nextLat, nextLon] = positions[(i + 1) % positions.length]!;
    return sum + wgs84.Inverse(lat, lon, nextLat, nextLon).s12!;
  }, 0);
  const radiusM = perimeter / 2;
  return radiusM > 0 && radiusM <= 500_000 ? { kind: "point", at, radiusM } : null;
}

// A clipped or vertically subdivided horizontal envelope is evidence only
// for exclusion. Do not present it as the actual area on the map.
export function notamPolygonExclusionEnvelopes(text: string): NotamGeometry[] | null {
  const rows = text.trim().split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (!/^(?:BALLOON|MAX \d+ HOT[- ]AIR BALLOONS|HANG-GLD AND PARA-GLD FLT)\s*:$/i.test(rows[0] ?? "")) return null;
  const area = rows.findIndex(row => /^(?:\d+\.\s*)?(?:EXP\s+)?FLT AREA\s*:/i.test(row));
  if (area < 1) return null;
  const points: NotamGeometry[] = [];
  const point = (token: string) => {
    const m = coordinateToken.exec(token);
    const at = m && position(m);
    if (!at) return false;
    points.push({ kind: "point", at, radiusM: 0 });
    return true;
  };
  const cutoff = rows.slice(1, area);
  if (cutoff.length) {
    const takeoff = /^1\.\s*TKOF POINT\s*:\s*(\S+)\s+OR\s+(\S+)$/i.exec(cutoff[0]!);
    if (takeoff && /^HANG-GLD/i.test(rows[0]!)) {
      if (!point(takeoff[1]!) || !point(takeoff[2]!) || cutoff.length !== 2
        || !/^\(APRX QTE\/\d{1,3}DEG \d+(?:\.\d+)?NM FM [A-Z]{4} ARP\)$/i.test(cutoff[1]!)) return null;
    } else if (/^BALLOON\s*:/i.test(rows[0]!) && /^1\.\s*RELEASING POINT\s*:$/i.test(cutoff[0]!)) {
      if (!/^2\.\s*RELEASING TIME\s*:\s*\d{4}\/\d{4}$/i.test(cutoff.at(-2) ?? "")
        || !/^3\.\s*FLOATING TIME\s*:\s*\d+MIN\/EACH$/i.test(cutoff.at(-1) ?? "")) return null;
      const releases = numberedPositions(cutoff.slice(1, -2), false);
      if (!releases) return null;
      for (const at of releases) points.push({ kind: "point", at, radiusM: 0 });
    } else return null;
  }
  const head = rows[area]!.replace(/^(?:\d+\.\s*)?(?:EXP\s+)?FLT AREA\s*:\s*/i, "");
  const declaration = /^BOUNDED BY (?:FLW|FOLLOWING) POINTS?\s*(?:\((EXC [A-Z]{4}(?:\s*,\s*[A-Z]{4})* CTR)\))?$/i;
  if (!declaration.test(head || rows[area + 1] || "")) return null;
  const rings: NotamCoordinate[][] = [];
  let pending: string[] = [];
  let numbered = false;
  let i = area + (head ? 1 : 2);
  const close = () => {
    if (!pending.length) return true;
    const list = coordinateList(pending.join(" "), 0);
    if (!list || list.length < 4 || !samePoint(list[0]!.at, list.at(-1)!.at)) return false;
    const ring = closedBoundary(list.map(p => p.at));
    if (!ring) return false;
    rings.push(ring);
    pending = [];
    return true;
  };
  for (; i < rows.length;) {
    const row = rows[i]!;
    const part = /^\((\d{1,2})\)\s*(?=\d)/.exec(row);
    if (part && /^\d{4}(?:\d{2}(?:\.\d{1,6})?)?[NS]/i.test(row.slice(part[0].length))) {
      if (!close() || rings.length >= 16 || Number(part[1]) !== rings.length + 1) return null;
      numbered = true;
      pending.push(row.slice(part[0].length));
      i++;
    } else if (/^\d{4}(?:\d{2}(?:\.\d{1,6})?)?[NS]/i.test(row)) {
      if (!pending.length && rings.length) return null;
      pending.push(row);
      i++;
    } else if (row.startsWith("(") && !/^\(\d+\)/.test(row)) {
      if (!close() || !rings.length) return null;
      let note = row;
      let count = 1;
      while (!note.endsWith(")") && count < 8 && i + count < rows.length) {
        note += " " + rows[i + count]!;
        count++;
      }
      if (!/^\((?:EXC [A-Z]{4}(?:\s*,\s*[A-Z]{4})* CTR|EXCLUDING [A-Z]+ PREFECTURE(?:\s*,\s*[A-Z]+ PREFECTURE)*|APRX (?:QTE\/\d{1,3}DEG \d+(?:\.\d+)?NM FM|\d+(?:\.\d+)?NM [NSEW] OF) [A-Z]{4} ARP|[A-Z ,.-]+ IN [A-Z]+(?:,\s*THE-HIGH-SEAS)?)\)$/i.test(note)) return null;
      i += count;
    } else break;
  }
  if (!close() || !rings.length || (!numbered && rings.length !== 1)) return null;
  for (; i < rows.length; i++) {
    const row = rows[i]!.replace(/^\d+\.\s*/, "");
    const next = (delta: number) => rows[i + delta] ?? "";
    if (/^FLT ALT\s*:\s*\(1\)WI A RADIUS OF \d+NM OF [A-Z]{4} ARP$/i.test(row)
      && /^SR\/\d{4} AT OR BLW \d+FT AMSL$/.test(next(1))
      && /^\(2\)WI A RADIUS OF BTN \d+NM AND \d+NM OF [A-Z]{4} ARP$/.test(next(2))
      && /^SR\/\d{4} AT OR BLW \d+FT AMSL$/.test(next(3))
      && /^\d{4}\/SS AT OR BLW \d+FT AMSL$/.test(next(4))
      && /^\(3\)OTHER AREA$/.test(next(5)) && /^AT OR BLW \d+FT AMSL$/.test(next(6))) { i += 6; continue; }
    if (/^FLT ALT\s*:\s*\(1\)SFC\/\d+FT AMSL$/i.test(row)) {
      for (let n = 2; n <= rings.length; n++)
        if (!new RegExp("^\\(" + n + "\\)SFC/\\d+FT AMSL$").test(next(n - 1))) return null;
      i += rings.length - 1;
      continue;
    }
    if (/^(?:NUMBER\s*:\s*(?:\d+|HANG GLD X MAX \d+, PARA GLD X MAX \d+)|FLT TIME\s*:\s*(?:HJ|\d{4}\/SS)|WX COND\s*:\s*VMC ONLY|EXP TIME OF \d+FT\/ALT IN (?:ASC|DES)\s*:\s*AFT RELEASING \d+MIN|CHARACTERISTICS?\s*:\s*(?:DIAMETER\/[0-9A-Z /.,()-]+)?|DIAMETER\/[0-9A-Z /.,()-]+|(?:TOTAL[- ]WT|WT)\/(?:MAX )?\d+KG COLOR\/[A-Z ,.-]+)$/i.test(row)
      && !tokens().test(row) && !geometryQualifier.test(row)) continue;
    return null;
  }
  return [...rings.map((ring): NotamGeometry => ({ kind: "polygon", rings: [ring] })), ...points];
}


const balloonReleaseHeader = /^\s*BALLOONS?\s*:\s*\r?\n[ \t]*RELEASING POINTS?\s*:[ \t]*(?:\r?\n|$)/i;

export function balloonReleasePoints(text: string) {
  const header = balloonReleaseHeader.exec(text);
  if (!header) return null;
  const rows = text.slice(header[0].length).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const pointRow = new RegExp("^([A-Z])\\.[ \\t]*(" + coordinatePattern + ")(?:[ \\t]+\\(([A-Z ,.-]+)\\))?$", "i");
  const points: NotamPlace["points"] = [];
  let i = 0;
  for (; i < rows.length; i++) {
    const m = pointRow.exec(rows[i]!);
    if (!m) break;
    const parts = coordinateToken.exec(m[2]!);
    const at = parts && position(parts);
    if (!at || m[1]!.toUpperCase() !== String.fromCharCode(65 + i)
      || (m[7] && geometryQualifier.test(m[7]))) return null;
    points.push({ at, original: m[2]! });
  }
  // Use only complete point lists without a separate flight area or boundary.
  if (!points.length || !rows.slice(i).every(line =>
    /^RELEASING TIME\s*:\s*FM \d{4} TO \d{4}\/EACH DAY$/i.test(line)
    || /^FLOATING TIME\s*:\s*\d{1,2}HR(?:\d{1,2}MIN)?\/EACH$/i.test(line))) return null;
  return points;
}

/** Keep exact radii for screening. A band's component rings are a union, not holes. */
export function* notamTextGeometries(text: string): Generator<NotamGeometry | "unsupported"> {
  const releases = balloonReleasePoints(text);
  if (releases) {
    for (const { at } of releases) yield { kind: "point", at, radiusM: 0 };
    return;
  }
  const footprints = textFootprints(text);
  if (balloonReleaseHeader.test(text)) {
    const area = [...text.matchAll(/[^\r\n]+/g)].find(line => areaStart.test(line[0]))?.index;
    if (area === undefined || !balloonReleasePoints(text.slice(0, area))) yield "unsupported";
  }
  for (const footprint of footprints) {
    if (footprint === "unsupported" || footprint.kind === "reference-line") { yield "unsupported"; continue; }
    const path = footprint.positions.map(({ at }) => at);
    if (footprint.kind === "circle") {
      for (const at of path) yield { kind: "point", at, radiusM: footprint.radiusM };
    } else if (footprint.kind === "band") {
      const rings = rangeBand(path, footprint.radiusM, 10_000);
      if (!rings.length) yield "unsupported";
      for (const ring of rings) yield { kind: "polygon", rings: [ring] };
    } else if (footprint.kind === "boundary" && !footprint.excluded) {
      const geometry = boundaryGeometry(path);
      if (geometry) yield geometry;
      if (path.length >= 3 && geometry?.kind !== "polygon") yield "unsupported";
    }
  }
  for (const { at } of textPoints(text)) yield { kind: "point", at, radiusM: 0 };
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

// Repair a repeated shared vertex only for an explicitly numbered map
// preview, never for exclusion, original text, or exported geometry.
function referencedNumberedAreas(text: string): NotamPlace["areas"] | null {
  if (!/^\s*MAX \d+ HOT[- ]AIR BALLOONS\s*:/i.test(text) || geometryQualifier.test(text)) return null;
  const masks = [...text.matchAll(/^([ \t]*\(\d{1,2}\))[ \t]*(?=\d{4,6}[NS]\s*\d{5,7}[A-Z])/gim)];
  if (masks.length < 2 || masks.length > 16) return null;
  const cut = masks[1]!.index;
  const prefix = text.slice(0, cut);
  const coordinates = new Map<string, Set<string>>();
  for (const match of prefix.matchAll(tokens())) {
    const sign = match[4]!.toUpperCase();
    const key = match[0].slice(0, -1).replace(/[ \t]/g, "").toUpperCase();
    const available = coordinates.get(key) ?? new Set<string>();
    available.add(sign);
    coordinates.set(key, available);
  }
  const inferredParts = new Set<number>();
  let ambiguous = false;
  const suffix = text.slice(cut).replace(/(?<![\w.])(\d{4,6}[NS][ \t]*\d{5,7})[NS](?![\w.])/gi, (original, stem: string, offset: number) => {
    const signs = coordinates.get(stem.replace(/[ \t]/g, "").toUpperCase());
    if (signs?.size !== 1) { ambiguous = true; return original; }
    inferredParts.add(masks.filter(part => part.index <= cut + offset).length - 1);
    return stem + [...signs][0];
  });
  if (ambiguous) return null;
  const shapes = notamPolygonExclusionEnvelopes(prefix + suffix);
  if (!shapes || shapes.length !== masks.length || shapes.some(shape => shape.kind !== "polygon")) return null;
  return shapes.flatMap((shape, i) => shape.kind === "polygon"
    ? [{ rings: shape.rings, source: "text", ...(inferredParts.has(i) ? { inferred: true } : {}) }] : []);
}

// A final token with only its east/west suffix missing can be rendered as
// the closing vertex only if its numerical position matches the first token.
function referencedObstacleRing(text: string): NotamPlace["areas"] | null {
  if (!/^TREES EXIST (?:ABV|BLW) (?:APCH|TRANSITIONAL) SFC\b/i.test(text.trim()) || geometryQualifier.test(text)) return null;
  const starts = [...text.matchAll(/^[ \t]*PSN\s*:\s*BOUNDED BY (?:FLW|FOLLOWING) POINTS?\s*:?\s*/gim)];
  if (starts.length !== 1 || [...text.matchAll(/\bBOUNDED BY\b/gi)].length !== 1) return null;
  const start = starts[0]!.index + starts[0]![0].length;
  const body = /^[0-9NSEW. ,\t\r\n-]+/i.exec(text.slice(start))?.[0].trim();
  if (!body) return null;
  const opening = new RegExp("^" + coordinatePattern, "i").exec(body);
  const last = /\s*-\s*(\d{4,6}[NS][ \t]*\d{5,7})$/i.exec(body);
  if (!opening || !last
    || opening[0].slice(0, -1).replace(/[ \t]/g, "").toUpperCase() !== last[1]!.replace(/[ \t]/g, "").toUpperCase()) return null;
  const complete = body + opening[4];
  const list = coordinateList(complete, start);
  if (!list || list.length < 4 || !samePoint(list[0]!.at, list.at(-1)!.at)) return null;
  const ring = closedBoundary(list.map(p => p.at));
  return ring ? [{ rings: [ring], source: "text", inferred: true }] : null;
}

// This is a map reference only: the recorded points do not establish an area.
export function notamReferencePlace(text: string): NotamPlace {
  const areas = referencedNumberedAreas(text) ?? referencedObstacleRing(text);
  if (areas) return { areas, lines: [], points: [] };
  const points = new Map<string, NotamPlace["points"][number]>();
  const add = (at: NotamCoordinate, original: string) => {
    const key = JSON.stringify(at);
    if (!points.has(key)) points.set(key, { at, original });
  };
  for (const { at, original } of textPoints(text)) add(at, original);
  // Lettered point lists can use a dot without a space before the coordinate.
  const labeled = new RegExp("^[ \\t]*[A-Z]\\.[ \\t]*(" + coordinatePattern + ")(?![\\w.])", "gim");
  for (const match of text.matchAll(labeled)) {
    const parts = coordinateToken.exec(match[1]!);
    const at = parts && position(parts);
    if (at) add(at, match[1]!);
  }
  return { areas: [], lines: [], points: [...points.values()] };
}

export function hasNotamLocation(place: NotamPlace): boolean {
  return place.areas.length > 0 || place.points.length > 0 || place.lines.length > 0;
}

export function notamPlace(notice: NotamCandidate): NotamPlace {
  const releases = balloonReleasePoints(notice.text);
  const points = releases ? [] : [...textPoints(notice.text)];
  const areas: NotamPlace["areas"] = [];
  const feedPoints: NotamPlace["points"] = [];
  const lines: NotamPlace["lines"] = [];
  const officialCircles: { at: NotamCoordinate; radiusM: number }[] = [];
  if (notice.location.kind === "geographic") for (const geometry of notice.location.geometries) {
    if (geometry.kind === "point" && geometry.radiusM === 0) feedPoints.push({ at: geometry.at });
    if (geometry.kind === "line" && geometry.coordinates.length >= 2)
      lines.push({ coordinates: geometry.coordinates, source: "aixm" });
    if (geometry.kind === "polygon" && validNotamRings(geometry.rings)) {
      areas.push({ rings: geometry.rings, source: "aixm" });
    }
    if (geometry.kind === "point" && geometry.radiusM > 0 && geometry.radiusM <= 500_000) {
      areas.push({ rings: [rangeCircle(geometry.at, geometry.radiusM)], source: "aixm" });
      officialCircles.push(geometry);
    }
  }
  const drawn = new Set<number>();
  let textVertexBudget = 10_000;
  for (const footprint of textFootprints(notice.text)) {
    if (footprint === "unsupported") continue;
    const path = footprint.positions.map(({ at }) => at);
    if (footprint.kind === "circle") {
      if (path.length * 145 > textVertexBudget) continue;
      textVertexBudget -= path.length * 145;
      for (const at of path) {
        const duplicate = officialCircles.some(official => Math.abs(official.radiusM - footprint.radiusM) <= 1
          && wgs84.Inverse(official.at[0], official.at[1], at[0], at[1]).s12! <= 1);
        if (!duplicate) areas.push({ rings: [rangeCircle(at, footprint.radiusM)], source: "text" });
      }
    } else if (footprint.kind === "band") {
      const rings = rangeBand(path, footprint.radiusM, textVertexBudget);
      if (!rings.length) continue;
      textVertexBudget -= rings.reduce((sum, ring) => sum + ring.length, 0);
      areas.push({ rings, source: "text", union: true });
    } else {
      if (path.length + 1 > textVertexBudget) continue;
      textVertexBudget -= path.length + 1;
      const geometry: NotamGeometry | null = footprint.kind === "reference-line"
        ? { kind: "line", coordinates: path } : boundaryGeometry(path);
      if (!geometry) continue;
      if (geometry.kind === "polygon") areas.push({ rings: geometry.rings, source: "text" });
      else lines.push({ coordinates: path, source: "text" });
    }
    for (const { offset } of footprint.positions) drawn.add(offset);
  }
  return { areas, lines, points: [...feedPoints, ...(releases ?? []), ...points.filter(({ offset }) => !drawn.has(offset)).map(({ at, original }) => ({ at, original }))] };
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
// ICAO APAC OPADD §2.3.9: A is aerodrome scope; AE/AW also affect en-route operations.
export function isUnrelatedAerodromeNotice(
  notice: NotamCandidate, routeAirports: readonly (string | undefined)[],
): boolean {
  const airport = notice.source?.a?.trim().toUpperCase() ?? "";
  const q = notice.source?.q?.trim().toUpperCase().split("/");
  if (!/^R[JO][A-Z]{2}$/.test(airport) || airport === "RJJJ" ||
      routeAirports.length !== 2 || routeAirports.some(code => !code || !/^[A-Z]{4}$/.test(code)) ||
      routeAirports.includes(airport) || notice.location.kind === "geographic" ||
      !q || q.length !== 8 || !/^[A-Z]{4}$/.test(q[0]!) ||
      !/^Q[A-Z]{4}$/.test(q[1]!) || q[4] !== "A") return false;
  // Keep contradictory airspace warnings or explicit locations for manual review.
  return !/^Q[RW]/.test(q[1]!) &&
    !/\b(?:AIRSPACE|FLT\s+AREA|FLIGHT\s+AREA|EN[\s-]?ROUTE)\b/i.test(notice.text) &&
    !/\bAREA\s*:/i.test(notice.text) && !tokens().test(notice.text);
}

export function notamBulletinKey({ id, source, text, validity, altitudeText, areaText }: NotamCandidate): string {
  const compact = (value?: string) => value?.trim().replace(/\s+/g, " ") ?? "";
  const { startUtc, end, schedule } = validity;
  return JSON.stringify([
    compact(id).toUpperCase(), compact(source?.a), compact(text), compact(schedule),
    compact(source?.q), compact(source?.f), compact(source?.g), compact(altitudeText), compact(areaText),
    startUtc ? Date.parse(startUtc) : null, end.kind, "utc" in end ? Date.parse(end.utc) : null,
  ]);
}

export function notamShortEnglishHeading(notice: NotamCandidate): string | null {
  if (/(?:^|\s)NOTAMC(?:\s|$)/i.test(notice.source?.header ?? "")) return null;
  const [first = "", ...rest] = notice.text.trim().split(/\r?\n/);
  const heading = first.trim();
  // Keep the original scope and wording through the last time condition.
  // Returning null here would leave only the first line in the collapsed row.
  if (rest.length && /\b(?:U\/S|OPERATION SUSPENDED)\b/i.test(heading)) {
    const timeCondition = /\b(?:UNTIL|TIL|DAILY|H24|HJ|HN|SR|SS|SUNRISE|SUNSET)\b/i;
    const timeStart = /^(?:(?:FM|FROM|TO|BTN)\s+)?(?:(?:[01]\d|2[0-3])[0-5]\d|2400)(?:Z|UTC)?(?:$|[ .-]|\/\d{4}\b)/i;
    for (let i = rest.length - 1; i >= 0; i--) {
      const line = rest[i]!.trim();
      if (timeCondition.test(line) || timeStart.test(line)) {
        return [heading, ...rest.slice(0, i + 1)].join(" ").replace(/\s+/g, " ").trim();
      }
    }
  }
  if (/\b(?:EXC|EXCEPT\w*|EXCLUD\w*|UNLESS|ONLY)\b/i.test(heading)) return null;
  const balloon = /^(MAX[ \t]+[1-9]\d*[ \t]+HOT-AIR BALLOONS?)[ \t]*:[ \t]*(?:$|(?:\d+\.[ \t]*)?(?:EXP[ \t]+)?FLT[ \t]+AREA[ \t]*:)/i.exec(heading);
  if (balloon) return balloon[1]!;
  const equipment = /^(TWY-(?:CL|EDGE)-LGT|STOP-BAR-LGT|VISUAL-DOCKING-GUIDANCE-SYSTEM|SEQUENCED-FLG-LGT|PALS) FOR (.+?) ((?:PARTLY )?U\/S)(?: DUE TO (?:CONST|MAINT|TROUBLE))?\.?$/i.exec(heading);
  if (equipment) {
    const [, name, target = "", state] = equipment;
    const shortTarget = /^(?:RWY [0-9]{2}[LRC]?|TWY [A-Z0-9, ]{1,19}|(?:WEST|EAST|NORTH|SOUTH) APN)$/i.test(target);
    return shortTarget ? name + " FOR " + target + " " + state : name + " " + state;
  }
  const equipmentList = /^(FLW LGT (?:PARTLY )?U\/S|RWY INCURSION WARNING OPERATION SUSPENDED)(?: DUE TO (?:CONST|MAINT|TROUBLE))?\.?$/i.exec(heading);
  if (equipmentList) return equipmentList[1]!;
  if (/^SPOT [A-Z]?[0-9]{1,3}[A-Z]? CLSD$/i.test(heading)
    && /^\s*RMK\s*:\s*\(1\)REF AIP SUP [0-9]+\/[0-9]+ ITEM APRON:[A-Z]+\s*$/i.test(rest[0] ?? "")
    && rest.slice(1).every(line => !line.trim() ||
      /^\s*\(2\)THE EXACT TIME OF NEXT PERIOD WILL BE NOTIFIED BY FURTHER NOTAM\s*$/i.test(line))) return heading;
  return null;
}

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
      const contact = /^(?:\d+[. ]\s*)?RMK\s*:\s*CTC (?:TWR|ATC)\.?$/;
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
