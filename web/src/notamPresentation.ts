import { difference, union } from "polyclip-ts";
import geographiclib from "geographiclib-geodesic";
import { outsideTime, samePoint, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamGeometry, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
  completedArea: "補完区域（参考）",
  inferredArea: "共有頂点から方位記号を補った参考区域",
  textLine: "本文の座標線（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2}(?:\\.\\d{1,6})?)?)([NS])[ \\t]*(\\d{5}(?:\\d{2}(?:\\.\\d{1,6})?)?)([EW])";
const areaStart = /^\s*(?:(?:\(\d+\)|\d+\.|\d+[ \t]+)\s*)?(?:(?:(?:EXP\s+)?FLT\s+|HLDG\s+)?AREA|AIRSPACE|PLACE|PSN(?=\s*:\s*BOUNDED BY\b))\b\s*:?\s*/i;
const geometryQualifier = /\b(?:EXC|EXCEPT|EXCLUD\w*|NOT|ALONG|ARC|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)\b/i;
const danglingQualifier = /^\s*\(?\s*(?:EXC|EXCEPT|EXCLUDING|EXCLUDED|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)[\s.:;)]*$/i;

function physicalAttributes(line: string): boolean {
  const fields = line.trim().replace(/^(?:\d+[. ]\s*)?CHARACTERISTICS(?:\(MAX\))?\s*:\s*/i, "")
    .replace(/^TOTAL-WT\s*\/\s*/i, "TOTAL-WT/")
    .replace(/(\d)\s*-\s*(?=\d)/g, "$1-")
    .split(/[\s,](?=[A-Z-]+\/)/i);
  return fields.map(field => field.trim()).every(field =>
    /^(?:DIAMETER|HGT)\/(?:(?:APRX|MAX)\s+)?\d+(?:\.\d+)?(?:M?-\d+(?:\.\d+)?)?M(?: \(TEAR DROP TYPE\))?$/i.test(field)
    || /^(?:TOTAL-)?WT\/(?:(?:APRX|MAX)\s+)?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?K?G$/i.test(field)
    || /^SHAPE\/(?:TEAR[- ]DROP(?: TYPE)?(?: OR (?:PUMPKIN(?: TYPE)?|FIG)|,OTHER)?|PUMPKIN|SPHERICAL)$/i.test(field)
    || (/^COLOR\//i.test(field) && field.slice(6).split(",").every(color =>
      /^(?:VARIOUS|BLUE|WHITE|RED|YELLOW|GREEN|BLACK|ORANGE)$/i.test(color))));
}

function contactNumbers(line: string): boolean {
  const match = /^\s*CONTACT INFORMATION\s*:\s*(.+)$/i.exec(line);
  return !!match && match[1]!.split(",").every(number =>
    /^0\d{1,4}-\d{1,4}-\d{4,5}(?:\s*\(EXTENSION \d+\))?$/.test(number.trim()));
}

const isGeometryMetadata = (line: string) =>
  /^\s*(?:\d+[. ]\s*)?HGT\s*:\s*\d+(?:\.\d+)?\s*FT(?: (?:AGL|AMSL))?\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?(?:NUMBER|NR)\s*:\s*(?:NUMEROUSNESS|(?:MAX\s+)?\d+(?:\/EACH)?)\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?WT\s*:\s*\d+(?:\.\d+)?\s*K?G\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?(?:FLT )?TIME\s*:\s*(?:HJ|(?:SR|\d{4})\/(?:\d{4}|SS))\s*$/i.test(line)
  || /^\s*\(AROUND LAKE [A-Z-]+ IN [A-Z-]+\)\s*$/i.test(line)
  || /^\s*\(TEAR DROP TYPE(?: OR PUMPKIN TYPE)?\)\s*$/i.test(line)
  || /^\s*USING ACFT\s*:\s*[A-Z]{1,4}\d{1,4}(?:\s+[A-Z]{1,4}\d{1,4})+\s*$/i.test(line)
  || /^\s*\([A-Z-]+ MANEUVERING AREA\)\s*$/i.test(line)
  || /^\s*(?:\d+\.\s*)?RMK\s*:\s*SOURCE\/JSDF-[AGM]\(R[JO][A-Z]{2}\)\s*$/i.test(line)
  || physicalAttributes(line) || contactNumbers(line)
  || /^\s*(?:\d+[. ]\s*)?WX COND\s*:\s*VMC ONLY(?: AND FLT VIS AT OR ABV \d+M)?\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?USING ACFT\s*:\s*[A-Z0-9][A-Z0-9-]*(?:[ \t]*,[ \t]*[A-Z0-9][A-Z0-9-]*)*\s*$/i.test(line)
  || /^\s*SFC\s*\/\s*\d+\s*FT\s+(?:AMSL|AGL)\s*$/i.test(line)
  || /^\s*\((?:APRX )?QTE\/\d{1,3}DEG\s+\d+(?:\.\d+)?(?:NM|KM|M)\s+FM\s+[A-Z]{4}\s+ARP\)\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?RMK\s*:\s*(?:\(1\)\s*)?WX MNM,\s*INSTRUMENT APCH PROC,\s*SID,\s*STAR NO (?:CHANGE|CHG)\s*$/i.test(line)
  || /^\s*\(\d+\)\s*OBST (?:LGT(?: AND OBST DAY MARKING)?|DAY MARKING) INSTL\s*$/i.test(line)
  || /^\s*\((?:THE-HIGH-SEAS|OVER R[JO][A-Z]{2})\)\s*$/i.test(line)
  || /^\s*(?:\d+[. ]\s*)?RMK\s*:\s*(?:\(1\)\s*)?THIS AREA IS INCLUDED IN [A-Z]{1,4}\d+(?:-\d+)?(?:\s*,\s*[A-Z]{1,4}\d+(?:-\d+)?)*\s*$/i.test(line)
  || /^\s*(?:RMK\s*:\s*|\(\d+\)\s*)?THIS NOTAM WILL BE INCORPORATED IN SUP\s*$/i.test(line)
  || (!geometryQualifier.test(line) && /^\s*\([A-Z0-9 ,.-]+(?:(?:-SHI|-GUN|-CHO|-MACHI|-MURA|-KEN|-KU)[A-Z0-9 ,.-]*|FACILITY IN [A-Z -]+)\)\s*$/i.test(line))
  || /^\s*\([0-9 A-Z.-]*(?:BFR|BEYOND|AFT) RWY [0-9]{2}[LRC]? THR AND [0-9 A-Z.-]*(?:LEFT|RIGHT)[0-9 A-Z.-]* RCL\)\s*$/i.test(line);

function aircraftException(line: string): boolean {
  return /^\(\d+\)\s*EXC ACFT IN AIC \d+\/\d{2} ITEM \d+$/i.test(line)
    || /^\(\d+\)\s*EXC EMERG ACFT WITH PRIOR PERMISSION AT LEAST \d+HR BFR$/i.test(line);
}

function hasAreaExclusion(text: string): boolean {
  const exclusion = /\b(?:EXC|EXCEPT|EXCLUD\w*)\b/i;
  return exclusion.test(text) && text.split(/[\r\n]+/).some(line => exclusion.test(line) && !aircraftException(line.trim()));
}

// Wrapped rows are metadata only when the complete parenthetical is recognized.
function geometryMetadataLength(lines: readonly RegExpMatchArray[], start: number): number {
  const safeMetadata = (text: string) => /^\s*CONTACT INFORMATION\s*:\s*NOT AVBL\s*$/i.test(text)
    || (!geometryQualifier.test(text) && !tokens().test(text) && isGeometryMetadata(text));
  if (safeMetadata(lines[start]![0])) return 1;
  const first = lines[start]![0].trim();
  const second = lines[start + 1]?.[0].trim() ?? "";
  const third = lines[start + 2]?.[0].trim() ?? "";
  if (/^ATC WILL NOT CLEAR NON-PARTICIPATI?NG IFR FLT THRU THIS AREA\.$/i.test(first)
    && /^RMK:\s*MISSION NAME\s*:?\s+[A-Z]+(?:-[A-Z]+)*(?: \d+)?$/i.test(second)
    && !/\b(?:AREA|AIRSPACE|RADIUS|EXC|ARC|ALONG|WITHIN|OUTSIDE)\b/i.test(second)) return 2;
  if (/^CHARACTERISTICS\s*:$/i.test(first) && physicalAttributes(second)) return 2;
  // These exceptions apply to aircraft, not to the reported footprint.
  if (aircraftException(first)) return 1;
  const aircraftWithCount = "[A-Z][A-Z0-9-]*[ \\t]+X[ \\t]+[1-9]\\d*";
  const manifest = new RegExp("^(?:\\d+\\.\\s*)?(?:USING )?ACFT\\s*:\\s*" + aircraftWithCount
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
  const altitude = /^(?:\d+\.\s*)?FLT ALT\s*:\s*(.*)$/i.exec(first);
  if (altitude) {
    const split = !altitude[1];
    const a = split ? second : altitude[1]!;
    const b = split ? third : second;
    const dividerLine = split ? lines[start + 3]?.[0].trim() ?? "" : third;
    const side = /^AT OR BLW\s+\d+FT (?:AMSL|AGL)\s*\((NORTH|SOUTH|WEST|EAST) SIDE OF BLW BDRY LINE\)$/i;
    const pair = [side.exec(a.replace(/^\(1\)/, ""))?.[1], side.exec(b.replace(/^\(2\)/, ""))?.[1]]
      .join("/").toUpperCase();
    const segment = /^BDRY LINE\s*:\s*A LINE CONNECTING\s+(.+)$/i.exec(dividerLine);
    if (["NORTH/SOUTH", "SOUTH/NORTH", "EAST/WEST", "WEST/EAST"].includes(pair)
      && segment && coordinateList(segment[1]!, 0)?.length === 2) return split ? 4 : 3;
  }
  const divider = /^BDRY LINE\s*:\s*A LINE CONNECTING\s+(.+)$/i.exec(second);
  if (/^FLT ALT\s*:\s*\(1\)AT OR BLW \d+FT (?:AMSL|AGL) \((?:WEST|EAST|NORTH|SOUTH) SIDE OF BLW BDRY LINE\)$/i.test(first)
    && divider && coordinateList(divider[1]!, 0)?.length === 2
    && /^\(2\)AT OR BLW \d+FT (?:AMSL|AGL)\s*\(OTHER AREA\)$/i.test(third)) return 3;
  if (!first.startsWith("(") || first.includes(")")) return 0;
  let joined = first;
  for (let i = start + 1; i < Math.min(start + 16, lines.length); i++) {
    joined += " " + lines[i]![0].trim();
    if (joined.includes(")")) return safeMetadata(joined) ? i - start + 1 : 0;
  }
  return 0;
}
const coordinateToken = new RegExp(`^${coordinatePattern}$`, "i");
const tokens = () => new RegExp(`(?<![\\w.+])${coordinatePattern}(?![\\w.])`, "gi");
const wgs84 = geographiclib.Geodesic.WGS84;

export type NotamPlace = {
  areas: { rings: readonly (readonly NotamCoordinate[])[]; source: "aixm" | "text"; union?: true; inferred?: true; outline?: true }[];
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
  | { kind: "boundary"; positions: TextPosition[]; excluded: boolean; inferred?: true }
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
  const head = /^[ \t]*(?:\d+\.[ \t]*)?(?:EXP[ \t]+)?FLT[ \t]+AREA(?:(?:\/ALT)?[ \t]*:[ \t]*BOUNDED BY (?:FLW|FOLLOWING) POINTS|( AND ALT)[ \t]*:)[ \t]*\r?\n/im.exec(text);
  if (!head || geometryQualifier.test(text)) return null;
  const prefix = text.slice(0, head.index);
  if (shapeDeclaration.test(prefix) || prefix.split(/\r?\n/).some(line => areaStart.test(line))) return null;
  const bodyStart = head.index + head[0].length;
  let pattern: RegExp;
  if (head[1]) {
    pattern = /\s*\((\d{1,2})\)[ \t]*(?:AREA[ \t]*:[ \t]*)?BOUNDED BY (?:FLW|FOLLOWING) POINTS[ \t]*\r?\n([0-9NSEW. ,\t\r\n-]+?)\r?\n[ \t]*(?:ALT[ \t]*:[ \t]*)?AT OR BLW[ \t]+\d+FT (?:AMSL|AGL)[ \t]*(?=\r?$)/iym;
  } else if (/^\s*\(\d+\)AREA\b/i.test(text.slice(bodyStart))) {
    pattern = /\s*\((\d{1,2})\)AREA[ \t]+\1[ \t]*\/[ \t]*ALT[ \t]*:[ \t]*\d+FT (?:AMSL|AGL)[ \t]*\r?\n([0-9NSEW. ,\t\r\n-]+)(?=\r?$)/iym;
  } else {
    pattern = /\s*\((\d{1,2})\)[ \t]*([0-9NSEW. ,\t\r\n-]+?)\r?\n[ \t]*(?:SFC[ \t]*\/|\/[ \t]*AT OR BLW)[ \t]*\d+[ \t]*FT[ \t]+(?:AMSL|AGL)[ \t]*(?=\r?$)/iym;
  }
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
  return onlyGeometryMetadata(text.slice(end)) ? out : null;
}

function onlyGeometryMetadata(text: string): boolean {
  const tail = [...text.matchAll(/[^\r\n]+/g)];
  for (let i = 0; i < tail.length;) {
    const length = geometryMetadataLength(tail, i);
    if (!length) return false;
    i += length;
  }
  return true;
}

function inferredClosingBoundary(text: string): TextPosition[] | null {
  const last = /[\s,-](\d{4,6}(?:\.\d+)?[NS][ \t]*\d{5,7}(?:\.\d+)?)[ \t]*$/im.exec(text);
  if (!last) return null;
  const end = last.index + last[0].length;
  const tail = text.slice(end);
  if (tokens().test(tail) || !onlyGeometryMetadata(tail) || geometryQualifier.test(text.slice(0, end))) return null;

  const start = new RegExp(areaStart.source, "im").exec(text.slice(0, last.index));
  if (!start) return null;
  const header = text.slice(0, start.index).trim().replace(/\s+/g, " ");
  const title = /^[A-Z][A-Z0-9 ()\/-]*:$/i;
  const obstacle = /^[A-Z -]+ EXIST (?:ABV|BLW) (?:APCH|TRANSITIONAL) SFC FOR RWY \d{2}[LRC]?(?: AND TRANSITIONAL SFC FOR RWY \d{2}[LRC]?\/\d{2}[LRC]?)?$/i;
  if (header && ((!title.test(header) && !obstacle.test(header)) || shapeDeclaration.test(header)
    || tokens().test(header) || /\b(?:TOKYO DATUM|RELEASING POINTS?|INCLUD\w*|AREA|AIRSPACE|PSN)\b/i.test(header))) return null;

  const offset = start.index + start[0].length;
  const head = boundaryHead.exec(text.slice(offset));
  if (!head) return null;
  const first = offset + head[0].length;
  const body = text.slice(first, end).trimEnd();
  const opening = new RegExp("^" + coordinatePattern, "i").exec(body);
  const compact = (value: string) => value.replace(/[ \t]/g, "").toUpperCase();
  if (!opening || compact(opening[0].slice(0, -1)) !== compact(last[1]!)) return null;
  const positions = coordinateList(body + opening[4], first);
  return positions && validNotamRings([positions.map(p => p.at)]) ? positions : null;
}

function textFootprints(text: string): (TextFootprint | "unsupported")[] {
  const inferred = inferredClosingBoundary(text);
  if (inferred) return [{ kind: "boundary", positions: inferred, excluded: false, inferred: true }];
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
    const atcArea = clause.some(line => /^\s*ATC WILL NOT CLEAR\b/i.test(line[0]));
    if ((numberedParts.has(start) || atcArea) && (!boundary || positions.length < 4 || !samePoint(positions[0]!.at, positions.at(-1)!.at)))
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

// Only the uncut perimeter is useful here. Never draw a coastal or CTR
// exclusion as though it were part of the reported activity.
function activityEnvelope(rows: string[], rescue: boolean): NotamGeometry[] | null {
  if (!/^(?:1\.\s*)?AREA\s*:\s*BOUNDED BY FLW POINTS$/i.test(rows[1] ?? "")) return null;
  let end = 2;
  while (end < rows.length && /^(?:-\s*)?\d{4,6}N/i.test(rows[end]!)) end++;
  const ring = coordinateList(rows.slice(2, end).join(" "), 0)?.map(p => p.at);
  if (!ring || ring.length < 4 || !samePoint(ring[0]!, ring.at(-1)!) || !validNotamRings([ring])) return null;
  const notes = rows.slice(end);
  if (rescue) {
    if (/^\(EXCLUDE AREA WI \d+NM FM COAST LINE\)$/i.test(notes[0] ?? "")) notes.shift();
    if (!/^\((?:[A-Z-]+-SHI IN [A-Z-]+,)?THE-HIGH-SEAS AROUND [A-Z-]+\)$/i.test(notes.shift() ?? "")) return null;
    const aircraft = notes.shift() ?? "";
    if (!/^2\.ACFT\s*:/i.test(aircraft) || !onlyGeometryMetadata(aircraft)) return null;
    if (!/^3\.DROPPING\s*:/i.test(notes[0] ?? "")) return null;
    notes[0] = notes[0]!.replace(/^3\.DROPPING\s*:\s*(?:DROPPING )?/i, "");
    const contact = notes.pop() ?? "";
    const source = notes.pop() ?? "";
    if (!/^[A-Z-]+ RESCUE TEL \d{2,5}-\d{1,4}-\d{4}\s*\(EXTENSION:\d+\)$/i.test(contact)
      || !/^4\.RMK\s*:\s*SOURCE\/JSDF-[AGM]\(R[JO][A-Z]{2}\)$/i.test(source)
      || !notes.length || !notes.every(note =>
        /^(?:ACFT (?:PARACHUTE FLARE|FLARE|SMOKE AND ILLUMINATION SIGNAL)|MARINE LOCATION MARKER|SEA MARKER|MARKER FLOAT) X \d+$/i.test(note))) return null;
  } else {
    const cut = notes.findIndex(note => /^\(EXC (?:[A-Z-]+ CTR|[A-Z-]+-GUN(?:, *[A-Z-]+-GUN)* IN [A-Z-]+)\)$/i.test(note));
    if (cut < 0 || !onlyGeometryMetadata(notes.slice(0, cut).join("\n"))
      || !onlyGeometryMetadata(notes.slice(cut + 1).join("\n"))) return null;
  }
  return [{ kind: "polygon", rings: [ring] }];
}

function arpAltitudeBoundary(text: string): string | null {
  const header = /^[ \t]*(?:\d+\.\s*)?FLT ALT\s*:\s*(?=\(1\)\s*WI A RADIUS OF\b)/im.exec(text);
  if (!header) return null;
  const parts = text.slice(header.index + header[0].length).trim().replace(/\s+/g, " ").split(/(?=\(\d+\))/);
  if (parts.length < 2) return null;
  let airport = "", radius = 0;
  for (const [i, part] of parts.entries()) {
    const number = "(" + (i + 1) + ")";
    if (!part.startsWith(number)) return null;
    const body = part.slice(number.length).trim();
    const last = i === parts.length - 1;
    const heading = last ? /^OTHER AREA /i.exec(body)
      : /^WI A RADIUS OF (?:BTN (\d+(?:\.\d+)?)\s*NM AND )?(\d+(?:\.\d+)?)\s*NM OF ([A-Z]{4}) ARP /i.exec(body);
    if (!heading) return null;
    if (!last) {
      if (i === 0) airport = heading[3]!.toUpperCase();
      if (airport !== heading[3]!.toUpperCase() || (i === 0 ? !!heading[1] : Number(heading[1]) !== radius)
        || !(Number(heading[2]) > radius) || !Number.isFinite(Number(heading[2]))) return null;
      radius = Number(heading[2]);
    }
    const limit = /(?:(?:SR|\d{4})\/(?:\d{4}|SS) )?AT OR BLW \d+\s*FT (?:AMSL|AGL)(?: |$)/iy;
    limit.lastIndex = heading[0].length;
    do {
      if (!limit.test(body)) return null;
    } while (limit.lastIndex < body.length);
  }
  return text.slice(0, header.index).trim();
}

// A clipped or vertically subdivided horizontal envelope is evidence only
// for exclusion. Do not present it as the actual area on the map.
export function notamPolygonExclusionEnvelopes(text: string): NotamGeometry[] | null {
  const rows = text.trim().split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (/^SAR TRNG\s*:$/i.test(rows[0] ?? "")) return activityEnvelope(rows, true);
  if (/^(?:BEYOND VISUAL LINE OF SIGHT )?UNMANNED ACFT\s*:$/i.test(rows[0] ?? "")) return activityEnvelope(rows, false);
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
    if (physicalAttributes(row)) continue;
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


// A release area bounds the launch, not subsequent drift. Do not feed these
// polygons to the route exclusion or export paths.
export function balloonReleaseRings(text: string): NotamCoordinate[][] | null {
  const rows = text.trim().split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (!/^BALLOONS?\s*:$/i.test(rows[0] ?? "") || !/^RELEASING POINTS?\s*:/i.test(rows[1] ?? "")) return null;
  rows[1] = rows[1]!.replace(/^RELEASING POINTS?\s*:\s*/i, "");
  let i = rows[1] ? 1 : 2;
  const rings: NotamCoordinate[][] = [];
  while (i < rows.length && rows[i]!.startsWith("(")) {
    const head = /^\((\d+)\)\s*BOUNDED BY (?:FLW|FOLLOWING) POINTS$/i.exec(rows[i++]!);
    if (!head || Number(head[1]) !== rings.length + 1 || rings.length >= 16) return null;
    const start = i;
    while (/^[-\d]/.test(rows[i] ?? "")) i++;
    const ring = coordinateList(rows.slice(start, i).join(" "), 0)?.map(p => p.at);
    if (!ring || !validNotamRings([ring])) return null;
    rings.push(ring);
    if (/^\(THE-HIGH-SEAS\)$/i.test(rows[i] ?? "")) i++;
  }
  if (!rings.length || !/^RELEASING TIME\s*:/i.test(rows[i] ?? "")
    || !/^FLOATING TIME\s*:\s*(?:APRX )?\d+(?:\.\d+)?(?:HR|MIN)\/EACH$/i.test(rows.at(-1)!)) return null;
  const times = rows.slice(i,-1).join(" ").replace(/^RELEASING TIME\s*:\s*/i, "");
  const schedule = /^(?:[A-Z]{3} \d{1,2}(?:ST|ND|RD|TH)(?:-[A-Z]{3} \d{1,2}(?:ST|ND|RD|TH))? )?\d{4}-\d{4}$/i;
  const slots = times.replace(/\s+/g," ").split(/(?<=\d{4}-\d{4}) /);
  return slots.every(slot => schedule.test(slot)) ? rings : null;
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

export function textFitsQCircle(text: string, center: NotamCoordinate, radiusM: number,
  isDistantCenter: (at: NotamCoordinate, radiusM: number) => boolean,
  distantVor: (name: string, id: string | undefined, meters: number) => NotamCoordinate | null): boolean {
  const withinHalfMinute = (a: number, b: number) => Math.abs(a - b) * 3600 <= 30 + 1e-8;
  const inside = ([lat, lon]: NotamCoordinate, extra = 0) => {
    const distance = wgs84.Inverse(center[0], center[1], lat, lon).s12;
    if (distance == null || !Number.isFinite(distance)) return false;
    if (distance + extra <= radiusM) return true;
    // Q only records whole minutes. Check the shifted circle separately
    // with the full Q radius, even if the text radius is smaller.
    return extra > 0 && extra <= radiusM
      && withinHalfMinute(lat, center[0]) && withinHalfMinute(lon, center[1])
      && isDistantCenter([lat, lon], radiusM);
  };
  if (/^[ \t]*ALT\/FLT AREA\s*:/im.test(text)) {
    const sections = altitudeSections(text);
    return !!sections && sections.every(({ ring, masks }) => ring.every(at => inside(at))
      && masks.every(mask => "ring" in mask ? mask.ring.every(at => inside(at))
        : inside(mask.at, mask.radiusM)));
  }
  if (/\(TOKYO DATUM\)/i.test(text)) {
    const circle = dualDatumAirspace(text);
    return !!circle && inside(circle.alternate) && inside(circle.at, circle.radiusM);
  }
  const compound = compoundReference(text);
  if (compound) {
    const { first, centers, radius } = compound;
    const fits = (at: NotamCoordinate, size: number) => {
      const distance = wgs84.Inverse(...center, ...at).s12;
      return distance != null && distance + size <= radiusM;
    };
    return centers.every(at => fits(at, radius)) && ("ring" in first
      ? first.ring.every(at => inside(at))
      : first.path.every(at => fits(at, first.width)));
  }
  if (/\bMINOR ARC\b/i.test(text)) {
    const arc = minorArcBoundary(text);
    return !!arc && arc.ring.every(at => inside(at)) && inside(arc.center)
      && isDistantCenter(arc.center, arc.radius);
  }
  const exclusion = overlapExclusion(text);
  if (exclusion && referenceBoundaries(text)?.length === 1) {
    if (!isDistantCenter(exclusion.at, exclusion.radius)) return false;
    text = exclusion.rest;
  }
  let coordinateCount = 0;
  // Check coordinate-like tokens before the normal extractor drops malformed ones.
  for (const match of text.matchAll(/(?<!\d)\d{3,}(?:\.\d+)?[NS]\s*\d{4,}(?:\.\d+)?[A-Z]?/gi)) {
    coordinateCount++;
    const parts = coordinateToken.exec(match[0]);
    const at = parts && position(parts);
    if (!at || !inside(at)) return false;
  }
  // Even if a later clause prevented parsing the footprint, a stated
  // radius can contradict Q. Require a verifiable center for each radius.
  const circle = new RegExp("^RADIUS\\s+(?:OF\\s+)?(\\d+(?:\\.\\d+)?)\\s*(NM|KM|M)\\s+(?:CENTER|OF|FM)\\s+("
    + coordinatePattern + ")(?![A-Z0-9])", "i");
  let primary: { at: NotamCoordinate, meters: number, end: number } | undefined;
  for (const match of text.matchAll(/\bRADIUS\b/gi)) {
    // A single radius may apply to several listed centers.
    if (coordinateCount !== 1) return false;
    const declaration = circle.exec(text.slice(match.index));
    if (!declaration) {
      // A height limit or exclusion can refer to a second circle larger
      // than Q. Require an explicit secondary clause and overlapping areas.
      if (!primary) return false;
      const clause = text.slice(primary.end, match.index);
      const field = clause.split(/\r?\n/).filter(line => line.includes(":")).at(-1);
      if (!field || !/^\s*(?:FLT\s+ALT|EXC\s+FLW\s+AREA)\s*:/i.test(field)) return false;
      const vor = /^RADIUS[ \t]+(\d+(?:\.\d+)?)\s*NM[ \t]+CENTER[ \t]+([A-Z0-9 -]+?)[ \t]+VOR\/DME(?:\/([A-Z]{2,4}))?[ \t]*(?:\r?\n|$)/i.exec(text.slice(match.index));
      if (!vor) return false;
      const meters = Number(vor[1]) * 1852;
      if (!Number.isFinite(meters) || meters <= 0) return false;
      const at = distantVor(vor[2]!.toUpperCase(), vor[3]?.toUpperCase(), meters);
      if (!at) return false;
      const gap = wgs84.Inverse(primary.at[0], primary.at[1], at[0], at[1]).s12;
      if (gap == null || !Number.isFinite(gap) || gap > primary.meters + meters) return false;
      continue;
    }
    const coordinate = coordinateToken.exec(declaration[3]!);
    const at = coordinate && position(coordinate);
    const unit = declaration[2]!.toUpperCase();
    const meters = Number(declaration[1]) * (unit === "NM" ? 1852 : unit === "KM" ? 1000 : 1);
    if (!at || meters <= 0 || !inside(at, meters)) return false;
    if (/(?:^|\n)\s*(?:FLT\s+)?AREA\s*:\s*$/i.test(text.slice(0, match.index))) {
      primary = { at, meters, end: match.index + declaration[0].length };
    }
  }
  const shapes = [...notamTextGeometries(text)];
  if (shapes.includes("unsupported")
    && /\b(?:EITHER SIDE|WITHIN\s+\d+|ARC|\d+(?:\.\d+)?\s*(?:NM|KM|M)\s+AROUND)\b/i.test(text)) return false;
  for (const shape of shapes) {
    if (shape === "unsupported") continue;
    if (shape.kind === "point" && !inside(shape.at, shape.radiusM)) return false;
    if (shape.kind === "line" && !shape.coordinates.every(at => inside(at))) return false;
    if (shape.kind === "polygon" && !shape.rings.every(ring => ring.every(at => inside(at)))) return false;
  }
  return true;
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

// Explicit bounds in an otherwise unparsed bulletin are useful on the map.
// Never supply them to the primary screening or KML geometry extractors.
type CompoundArea = { ring: NotamCoordinate[] } | { path: NotamCoordinate[], width: number };
type CompoundReference = { first: CompoundArea, centers: NotamCoordinate[], radius: number };

function compoundReference(text: string): CompoundReference | null {
  const start = /^[ \t]*(?:\(1\)\s*AREA\s*:\s*(?=\d)|AREA\s*:\s*BOUNDED BY (?:FLW|FOLLOWING) POINTS\s*\(1\)\s*)/im.exec(text);
  if (!start || tokens().test(text.slice(0, start.index)) || shapeDeclaration.test(text.slice(0, start.index))) return null;
  const body = text.slice(start.index + start[0].length).trim();
  const second = /^[ \t]*\(2\)\s*(?:AREA\s*:\s*)?/im.exec(body);
  if (!second || geometryQualifier.test(text)) return null;
  const stripPlace = (s: string) => s.trim().replace(/\s*\([A-Z ,\r\n-]+ IN [A-Z ,\r\n-]+\)$/i, "");
  const first = stripPlace(body.slice(0, second.index));
  const band = bandHead.exec(first);
  const path = coordinateList(first.slice(band?.[0].length ?? 0), 0)?.map(p => p.at);
  if (!path || (band ? path.length < 2 : !validNotamRings([path]))) return null;
  const tail = body.slice(second.index + second[0].length);
  const circle = circleHead.exec(tail) ?? withinCircleHead.exec(tail);
  if (!circle) return null;
  const positions = tail.slice(circle[0].length);
  const list = /^(?:THE )?(?:FLW|FOLLOWING) POINTS\s*:?\s*/i.exec(positions);
  const rows = positions.slice(list?.[0].length ?? 0).split(/\r?\n/);
  let end = rows.length;
  while (end && isGeometryMetadata(rows[end - 1]!)) end--;
  const centers = coordinateList(stripPlace(rows.slice(0, end).join(" ")), 0)?.map(p => p.at);
  if (!centers || (list || circle[3] ? centers.length < 2 : centers.length !== 1)) return null;
  const meters = (match: RegExpExecArray) => Number(match[1]) * ({ NM: 1852, KM: 1000, M: 1 }[match[2]!.toUpperCase()] ?? 0);
  const radius = meters(circle);
  const width = band && meters(band);
  if (!(radius > 0 && radius <= 500_000) || (band && !(width && width > 0 && width <= 500_000))) return null;
  return { first: width ? { path, width } : { ring: path }, centers, radius };
}

// A minor arc replaces one stated edge. The reported endpoints are rounded
// to seconds, so accept at most 0.02 NM of radial error and keep both fixes.
function minorArcBoundary(text: string) {
  const head = /^[ \t]*AREA\s*:\s*BOUNDED BY FLW POINTS\s*/im.exec(text);
  if (!head || tokens().test(text.slice(0, head.index)) || geometryQualifier.test(text.replace(/MINOR ARC/i, "").replace(/^ATC WILL NOT CLEAR NON-PARTICIPATING IFR FLT THRU THIS AREA\./im, ""))) return null;
  const body = text.slice(head.index + head[0].length);
  const arc = /^THE LINE CONNECTING (\w+) TO (\w+) IS THE MINOR ARC WITH A RADIUS OF (\d+(?:\.\d+)?)NM FM (\w+)\.?[ \t]*\r?$/im.exec(body);
  if (!arc) return null;
  const rest = body.slice(arc.index + arc[0].length);
  if (tokens().test(rest) || shapeDeclaration.test(rest) || /\bAREA\s*:/i.test(rest)) return null;
  const ring = coordinateList(body.slice(0, arc.index).trim().replace(/,$/, ""), 0)?.map(p => p.at);
  const read = (raw: string) => {
    const token = coordinateToken.exec(raw);
    return token && position(token);
  };
  const start = read(arc[1]!), finish = read(arc[2]!), center = read(arc[4]!);
  const radius = Number(arc[3]) * 1852;
  if (!ring || !start || !finish || !center || !(radius > 0 && radius <= 500_000)) return null;
  const edge = ring.findIndex((at, i) => samePoint(at, start) && i + 1 < ring.length && samePoint(ring[i + 1]!, finish));
  if (edge < 0) return null;
  const a = wgs84.Inverse(...center, ...start), b = wgs84.Inverse(...center, ...finish);
  if (![a, b].every(v => Math.abs(v.s12! - radius) <= 0.02 * 1852)) return null;
  const sweep = ((b.azi1! - a.azi1! + 540) % 360) - 180;
  if (!(Math.abs(sweep) > 0 && Math.abs(sweep) < 180)) return null;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / 2));
  ring.splice(edge + 1, 0, ...Array.from({ length: steps - 1 }, (_, j) =>
    direct(center, a.azi1! + sweep * (j + 1) / steps, radius)));
  return validNotamRings([ring]) ? { ring, center, radius } : null;
}

function polygon(ring: readonly NotamCoordinate[]) {
  return [ring.map(([lat, lon]): [number, number] => [lat, lon])];
}

function referenceBoundaries(text: string): NotamPlace["areas"] | null {
  if (/\b(?:ARC|ALONG|EITHER SIDE|ALT\/FLT AREA)\b/i.test(text)) return null;
  // Repeated numbered AIRSPACE headings and BLOCK labels use the same
  // closed-ring syntax, sometimes with the boundary heading only once.
  text = text.replace(/^[ \t]*\((\d+)\)(?:AREA|AIRSPACE)\s*:\s*(?:\(BLOCK\1\)\s*(?:BOUNDED BY FLW POINTS?\s*)?|BOUNDED BY FLW POINTS?\s*)/gim,
    (_, number) => (number === "1" ? "AREA: " : "") + "(" + number + ")BOUNDED BY FLW POINTS ")
    .replace(/(\d[EW])\s+\([A-Z-]+\)[ \t]*$/gim, "$1")
    .replace(/^([ \t]*AREA\s*:\s*)(?=\d{6}[NS]\d{7}[EW]\s*-)/im, "$1BOUNDED BY FLW POINTS ");
  const header = /^[ \t]*(?:\d+\.\s*)?(?:(?:EXP\s+)?FLT\s+)?(?:AREA|AIRSPACE)\s*:\s*(?=\(1\)\s*BOUNDED|BOUNDED BY|WI THE COORD)/im;
  const start = header.exec(text);
  if (!start || geometryQualifier.test(text.slice(0, start.index)) || tokens().test(text.slice(0, start.index))) return null;
  const outer = hasAreaExclusion(text);
  const out: NotamPlace["areas"] = [];
  const lines = text.slice(start.index + start[0].length).trim().split(/\r?\n/).map(s => s.trim());
  let i = 0;
  while (i < lines.length) {
    const head = /^(?:\((\d+)\)\s*)?(?:BOUNDED BY (?:THE|FLW|FOLLOWING) POINTS?|WI THE COORD (?:AS FLW|OF))\s*:?\s*/i.exec(lines[i]!);
    if (!head || out.length >= 16 || (head[1] && Number(head[1]) !== out.length + 1)) return null;
    lines[i] = lines[i]!.slice(head[0].length);
    const from = i;
    while (i < lines.length && (!lines[i] || /^[-\d]/.test(lines[i]!) && !/^\d+\./.test(lines[i]!))) i++;
    const ring = coordinateList(lines.slice(from, i).join(" "), 0)?.map(p => p.at);
    if (!ring || !validNotamRings([ring])) return null;
    out.push({ rings: [ring], source: "text", ...(outer && { outline: true }) });
    if (head[1] && /^\(THE-HIGH-SEAS\)$/i.test(lines[i] ?? "")) i++;
    if (!head[1] || !/^\(\d+\)/.test(lines[i] ?? "")) break;
  }
  const tail = lines.slice(i).join("\n");
  if (/\b(?:INCLUD\w*|ADDITIONAL AREA)\b/i.test(tail)) return null;
  if (/^\d+\.FLT ALT\s*:\s*\n\(1\)BOUNDED BY/im.test(tail)) {
    // Altitude subdivisions share the outer area. Validate every sub-ring
    // and the remainder before showing only that common footprint.
    if (out.length !== 1) return null;
    const perimeter = polygon(out[0]!.rings[0]!);
    const lines = tail.split("\n");
    let row = lines.findIndex(line => /^\d+\.FLT ALT\s*:$/i.test(line));
    if (row < 0 || !/^[A-Z ,()\n-]*$/i.test(lines.slice(0, row).join("\n"))) return null;
    row++;
    for (let n = 1; ; n++) {
      const part = /^\((\d+)\)(BOUNDED BY FLW POINTS|OTHER AREA)$/i.exec(lines[row++] ?? "");
      if (!part || n > 16 || Number(part[1]) !== n) return null;
      const other = part[2]!.toUpperCase() === "OTHER AREA";
      if (!other) {
        const first = row;
        while (/^[-\d]/.test(lines[row] ?? "")) row++;
        const ring = coordinateList(lines.slice(first, row).join(" "), 0)?.map(p => p.at);
        if (!ring || !validNotamRings([ring])) return null;
        try {
          if (difference(polygon(ring), perimeter).length) return null;
        } catch {
          return null;
        }
      }
      if (!/^SFC\/\d+FT AMSL$/i.test(lines[row++] ?? "")) return null;
      if (other) break;
    }
    if (!onlyGeometryMetadata(lines.slice(row).join("\n"))) return null;
  } else if (tokens().test(tail) || /\b(?:BOUNDED BY|RADIUS)\b/i.test(tail)) {
    const exclusion = overlapExclusion(tail);
    if (!exclusion || tokens().test(exclusion.rest) || /\b(?:BOUNDED BY|RADIUS)\b/i.test(exclusion.rest)) return null;
  }
  return out.length ? out : null;
}

function overlapExclusion(text: string) {
  const pattern = /^EXCLUDING THE OVERLAPPING AIRSPACE BLW \d+FT WI (\d+(?:\.\d+)?)NM RADIUS OF (\S+?)\([A-Z]{2,4}\) AND [A-Z0-9 /-]+ POSITIVE CONTROL AREA\.\s*$/im;
  const match = pattern.exec(text);
  if (!match) return null;
  const token = coordinateToken.exec(match[2]!);
  const at = token && position(token);
  const radius = Number(match[1]) * 1852;
  return at && radius > 0 && radius <= 500_000 ? { at, radius, rest: text.replace(pattern, "") } : null;
}

// Two explicitly labelled representations of one center, not two sites.
// Never plot the unconverted Tokyo datum coordinate on the WGS84 map.
function dualDatumAirspace(text: string) {
  if (!/\(TOKYO DATUM\)/i.test(text)) return null;
  const body = text.trim().replace(/\s+/g, " ");
  const match = /^(?:ALL SMALL VFR ACFT ARE STRONGLY REQUESTED TO AVOID FLYING THE FLW AIRSPACE\. )?AIRSPACE\s*:\s*RADIUS (\d+(?:\.\d+)?)\s*NM CENTER (\d{6}[NS]\d{7}[EW])\s*\(WGS-?84\) (\d{6}[NS]\d{7}[EW])\s*\(TOKYO DATUM\)(.*)$/i.exec(body);
  if (!match) return null;
  const tail = match[4]!.trim();
  const exclusion = /(?:^| )EXCLUDING [A-Z-]+ CTR \(CONTROL ZONE\)$/i.exec(tail);
  const label = tail.slice(0, exclusion?.index ?? tail.length).trim();
  if (label && (!/^:?[A-Z-]+(?: [A-Z-]+)* IN [A-Z-]+\.?$/i.test(label)
    || geometryQualifier.test(label) || shapeDeclaration.test(label))) return null;
  const wgs = coordinateToken.exec(match[2]!);
  const tokyo = coordinateToken.exec(match[3]!);
  const at = wgs && position(wgs);
  const alternate = tokyo && position(tokyo);
  const radiusM = Number(match[1]) * 1852;
  if (!at || !alternate || !(radiusM > 0 && radiusM <= 500_000)) return null;
  // Sanity check only. Never infer a datum transformation from the offset.
  const separation = wgs84.Inverse(at[0], at[1], alternate[0], alternate[1]).s12;
  if (separation == null || !Number.isFinite(separation) || separation > 1000) return null;
  return { at, alternate, original: match[2]!, radiusM, excluded: !!exclusion };
}

// These numbered sections describe different altitude limits. Keep their
// footprints separate, even where a circle moves from one section to another.
type AltitudeMask = { ring: NotamCoordinate[] } | { at: NotamCoordinate, radiusM: number };
type AltitudeSection = { ring: NotamCoordinate[], exclude: boolean, masks: AltitudeMask[] };

function altitudeSections(text: string): AltitudeSection[] | null {
  const header = /^[ \t]*ALT\/FLT AREA\s*:[ \t]*\r?\n/im.exec(text);
  if (!header || !/^(?:MAX \d+ HOT[- ]AIR BALLOONS\s*:)?$/i.test(text.slice(0, header.index).trim())) return null;
  const rows = text.slice(header.index + header[0].length).split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  let i = 0;
  if (/^\(AROUND /i.test(rows[i] ?? "")) {
    let label = rows[i++]!;
    while (label.endsWith(",") && i < rows.length) label += rows[i++];
    if (!/^\(AROUND [A-Z -]+(?:,[A-Z -]+)* IN [A-Z -]+\)$/i.test(label) || geometryQualifier.test(label)) return null;
  }
  function readRing() {
    const first = i;
    while (/^[-\d]/.test(rows[i] ?? "") && !/^\d+\./.test(rows[i]!)) i++;
    const ring = coordinateList(rows.slice(first, i).join(" "), 0)?.map(p => p.at);
    return ring && validNotamRings([ring]) ? ring : null;
  }
  const sections: AltitudeSection[] = [];
  while (i < rows.length && /^\(\d/.test(rows[i]!)) {
    const head = /^\((\d+)\)\s*AREA\s*:\s*BOUNDED BY (?:FLW|FOLLOWING) POINTS$/i.exec(rows[i++]!);
    if (!head || Number(head[1]) !== sections.length + 1 || sections.length >= 16) return null;
    const ring = readRing();
    if (!ring || !/^ALT\s*:\s*AT OR BLW \d+FT (?:AMSL|AGL)$/i.test(rows[i++] ?? "")) return null;
    const remark = /^RMK\s*:\s*(EXC FLW|INCLUDE) AREA(?:\s+(.+))?$/i.exec(rows[i] ?? "");
    const masks: AltitudeMask[] = [];
    sections.push({ ring, exclude: remark?.[1]?.toUpperCase() === "EXC FLW", masks });
    if (!remark) continue;
    i++;
    do {
      const numbered = /^(\d+)\.\s*(.+)$/.exec(rows[i] ?? "");
      if (!remark[2] && (!numbered || Number(numbered[1]) !== masks.length + 1)) return null;
      const shape = remark[2] ?? numbered![2]!;
      if (!remark[2]) i++;
      if (/^BOUNDED BY (?:FLW|FOLLOWING) POINTS$/i.test(shape)) {
        const boundary = readRing();
        if (!boundary) return null;
        masks.push({ ring: boundary });
        if (/^\([A-Z-]+ MANEUVERING AREA\)$/i.test(rows[i] ?? "")) i++;
      } else {
        const circle = circleHead.exec(shape);
        if (!circle || circle[3]) return null;
        const center = coordinateList(shape.slice(circle[0].length), 0);
        const radiusM = Number(circle[1]) * ({ NM: 1852, KM: 1000, M: 1 }[circle[2]!.toUpperCase()] ?? 0);
        if (center?.length !== 1 || !(radiusM > 0 && radiusM <= 500_000)) return null;
        masks.push({ at: center[0]!.at, radiusM });
      }
      if (masks.length > 8) return null;
    } while (!remark[2] && /^\d+\./.test(rows[i] ?? ""));
  }
  return sections.length && onlyGeometryMetadata(rows.slice(i).join("\n")) ? sections : null;
}

function altitudeReferenceAreas(sections: AltitudeSection[]): NotamPlace["areas"] | null {
  const areas: NotamPlace["areas"] = [];
  try {
    for (const { ring, exclude, masks } of sections) {
      const operands = masks.map(mask => polygon("ring" in mask ? mask.ring : rangeCircle(mask.at, mask.radiusM)));
      const polygons = operands.length ? (exclude ? difference : union)(polygon(ring), ...operands) : [polygon(ring)];
      if (!polygons.length) return null;
      for (const rings of polygons) areas.push({ rings, source: "text" });
    }
  } catch {
    // Invalid clipping must not leave a partial set of reference areas.
    return null;
  }
  return areas;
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

type MapReference = NotamPlace & { excludedOuter?: readonly NotamCoordinate[] };

function sameOuterRing(a: readonly NotamCoordinate[], b: readonly NotamCoordinate[]): boolean {
  if (a.length !== b.length) return false;
  const n = a.length - 1;
  const start = b.findIndex(point => samePoint(point, a[0]!));
  if (start < 0) return false;
  const step = samePoint(a[1]!, b[(start + 1) % n]!) ? 1 : -1;
  return a.every((point, i) => samePoint(point, b[(start + n + step * i) % n]!));
}

export function notamMapPlace(notice: NotamCandidate, place: NotamPlace): NotamPlace {
  const special = /\b(?:RELEASING POINTS?|TOKYO\s+DATUM)\b/i.test(notice.text) || hasAreaExclusion(notice.text);
  if (!special && (place.areas.length || place.lines.length)) return place;
  const reference = notamReferencePlace(notice.text);
  if (!special && !reference.areas.length && (hasNotamLocation(place) || !reference.points.length)) return place;
  if (notice.location.kind !== "geographic") return reference;
  return {
    areas: [...place.areas.filter(area => area.source === "aixm" && !(reference.excludedOuter
      && area.rings.length === 1 && sameOuterRing(area.rings[0]!, reference.excludedOuter))), ...reference.areas],
    lines: [...place.lines.filter(line => line.source === "aixm"), ...reference.lines],
    points: [...place.points.filter(point => !point.original), ...reference.points],
  };
}

function wgs84MapText(text: string): string | null {
  if (!/\bTOKYO\s+DATUM\b/i.test(text)) return text;
  const labelled = /(?<![\w.])([\d.]+[NS][ \t]*[\d.]+[EW])\s*\(\s*(WGS[ -]?84|TOKYO\s+DATUM)\s*\)/gi;
  const matches = [...text.matchAll(labelled)];
  if (!matches.length || matches.length % 2 || matches.length > 128) return null;
  let result = "", end = 0;
  for (let i = 0; i < matches.length; i += 2) {
    const a = matches[i]!, b = matches[i + 1]!;
    if (!/^\s*[,/]?\s*$/.test(text.slice(a.index! + a[0].length, b.index))) return null;
    const wgsFirst = /^WGS/i.test(a[2]!);
    if (wgsFirst === /^WGS/i.test(b[2]!)) return null;
    const first = coordinateToken.exec(a[1]!), second = coordinateToken.exec(b[1]!);
    const p = first && position(first), q = second && position(second);
    if (!p || !q || !(wgs84.Inverse(...p, ...q).s12! <= 1000)) return null;
    result += text.slice(end, a.index) + (wgsFirst ? a : b)[1]!;
    end = b.index! + b[0].length;
  }
  result += text.slice(end);
  result = result.replace(/\.\s+(?=(?:AIRSPACE|(?:FLT )?AREA|PSN)\s*:)/gi, ".\n");
  result = result.replace(/(\d[EW])\s*:?\s*([A-Z-]+(?: [A-Z-]+)* IN [A-Z-]+\.?)\s*$/im,
    (line, suffix, label) => geometryQualifier.test(label) || shapeDeclaration.test(label) ? line : suffix);
  return /\b(?:TOKYO\s+DATUM|WGS[ -]?84)\b/i.test(result) ? null : result;
}

function singleMapShape(text: string): TextFootprint | null {
  const shapes = textFootprints(text);
  const shape = shapes[0];
  if (shapes.length !== 1 || !shape || shape === "unsupported" || shape.kind === "reference-line"
    || shape.positions.length !== [...textPoints(text)].length) return null;
  return shape;
}

function singleMapRing(shape: TextFootprint | null): NotamCoordinate[] | null {
  if (!shape) return null;
  if (shape.kind === "circle" && shape.positions.length === 1)
    return rangeCircle(shape.positions[0]!.at, shape.radiusM);
  if (shape.kind !== "boundary" || shape.excluded || shape.inferred) return null;
  const ring = shape.positions.map(p => p.at);
  return validNotamRings([ring]) ? ring : null;
}

function mapExclusion(text: string): MapReference | null {
  const exclusion = /^[ \t]*(?:RMK\s*:\s*)?\(?\s*(?:EXC|EXCEPT|EXCLUDING|EXCLUDED)\b\s*:?\s*/im.exec(text);
  if (!exclusion) return null;
  const base = text.slice(0, exclusion.index).trim();
  const ring = singleMapRing(singleMapShape(base));
  if (!ring) return null;
  const tail = text.slice(exclusion.index + exclusion[0].length)
    .replace(/^(?:(?:THE )?(?:FLW|FOLLOWING) )?AREA\s*:\s*/i, "")
    .replace(/^AREA\s*:\s*/i, "");
  const mask = /^(?:BOUNDED BY|RADIUS|WI A RADIUS)\b/i.test(tail) ? singleMapRing(singleMapShape("AREA: " + tail)) : null;
  if (mask) {
    const clipped = altitudeReferenceAreas([{ ring, exclude: true, masks: [{ ring: mask }] }]);
    if (clipped) return { areas: clipped, lines: [], points: [], excludedOuter: ring };
  }
  return { areas: [{ rings: [ring], source: "text", outline: true }], lines: [], points: [], excludedOuter: ring };
}

export function notamReferencePlace(raw: string): MapReference {
  const text = wgs84MapText(raw);
  if (!text) return { areas: [], lines: [], points: [] };
  const releases = balloonReleaseRings(text);
  if (releases) return { areas: releases.map(ring => ({ rings: [ring], source: "text" })), lines: [], points: [] };
  const release = /^[ \t]*(?:\d+\.[ \t]*)?RELEASING POINTS?\s*:/im.exec(text);
  if (release) {
    const body = text.slice(release.index + release[0].length).trim();
    const rows = body.split(/\r?\n/);
    const end = rows.findIndex(row => !/^\s*(?:[A-Z]\.|\(\d+\))?\s*\d+[.0-9]*[NS]/i.test(row));
    const points = referencePoints(rows.slice(0, end < 0 ? rows.length : end).join("\n")).points;
    const flight = /^[ \t]*(?:\d+\.\s*)?(?:EXP\s+)?FLT\s+AREA\b/im.exec(body);
    return flight ? { ...referenceGeometry(body.slice(flight.index)), points } : { areas: [], lines: [], points };
  }
  const result = referenceGeometry(text);
  if (raw !== text && !result.areas.length && !/^[ \t]*PSN\s*:/im.test(text))
    return { areas: [], lines: [], points: [] };
  return result;
}

function referenceGeometry(text: string): MapReference {
  const excluded = mapExclusion(text);
  if (excluded) return excluded;
  const boundary = arpAltitudeBoundary(text);
  if (boundary && !geometryQualifier.test(boundary) && !/\b(?:RADIUS|INCLUD\w*)\b/i.test(boundary)) {
    const ring = singleMapRing(singleMapShape(boundary));
    if (ring) return { areas: [{ rings: [ring], source: "text" }], lines: [], points: [] };
  }
  const compound = compoundReference(text);
  if (compound) {
    const { first, centers, radius } = compound;
    const rings = "ring" in first ? [first.ring] : rangeBand(first.path, first.width, 10000 - centers.length * 145);
    if (rings.length) return { areas: [
      { rings, source: "text", ...("path" in first && { union: true as const }) },
      ...centers.map(at => ({ rings: [rangeCircle(at, radius)], source: "text" as const })),
    ], lines: [], points: [] };
  }
  const inferred = inferredClosingBoundary(text);
  if (inferred) return { areas: [{ rings: [inferred.map(p => p.at)], source: "text", inferred: true }], lines: [], points: [] };
  const arc = minorArcBoundary(text);
  if (arc) return { areas: [{ rings: [arc.ring], source: "text" }], lines: [], points: [] };
  const sections = altitudeSections(text);
  const areas = sections ? altitudeReferenceAreas(sections) : referencedNumberedAreas(text) ?? referenceBoundaries(text);
  if (areas) return { areas, lines: [], points: [] };
  const shape = singleMapShape(text);
  if (shape?.kind === "band") {
    const rings = rangeBand(shape.positions.map(p => p.at), shape.radiusM, 10_000);
    if (rings.length) return { areas: [{ rings, source: "text", union: true }], lines: [], points: [] };
  }
  const ring = singleMapRing(shape);
  if (ring) return { areas: [{ rings: [ring], source: "text" }], lines: [], points: [] };
  return referencePoints(text);
}

function referencePoints(text: string): NotamPlace {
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
  // Keep any supplied geographic features but do not export unconverted text coordinates.
  if (/\bTOKYO\s+DATUM\b/i.test(notice.text)) return { areas, lines, points: feedPoints };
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
      if (geometry.kind === "polygon") areas.push({ rings: geometry.rings, source: "text",
        ...(footprint.kind === "boundary" && footprint.inferred && { inferred: true }) });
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
