import geographiclib from "geographiclib-geodesic";
import { outsideTime, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
  textLine: "本文の座標線（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2}(?:\\.\\d{1,6})?)?)([NS])[ \\t]*(\\d{5}(?:\\d{2}(?:\\.\\d{1,6})?)?)([EW])";
const boundaryPrefix = /(?:^|\n)\s*(?:\d+\.\s*)?(?:EXP FLT )?AREA\s*:?\s+BOUNDED BY (?:FLW|FOLLOWING) POINTS\s*:?\s*(.*)$/is;
const geometryQualifier = /\b(?:EXC|EXCEPT|EXCLUD\w*|NOT|ALONG|ARC|OUTSIDE|NORTH OF|EAST OF|SOUTH OF|WEST OF)\b/i;
const isGeometryMetadata = (line: string) =>
  /^\s*(?:WT|NUMBER|FLT TIME|CONTACT INFORMATION)\s*:/i.test(line)
  || (!geometryQualifier.test(line) && /^\s*\([A-Z0-9 ,.-]+(?:-SHI|-GUN|-CHO|-MACHI|-MURA|-KEN)[A-Z0-9 ,.-]*\)\s*$/i.test(line));
const coordinateToken = new RegExp(`^${coordinatePattern}$`, "i");
const tokens = () => new RegExp(`(?<![\\w.+])${coordinatePattern}(?![\\w.])`, "gi");
const wgs84 = geographiclib.Geodesic.WGS84;

export type NotamPlace = {
  areas: { rings: readonly (readonly NotamCoordinate[])[]; source: "aixm" | "text" }[];
  points: { at: NotamCoordinate; original: string }[];
  lines: NotamCoordinate[][];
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

function boundaryCoordinates(text: string): NotamCoordinate[] | null {
  if (geometryQualifier.test(text)) return null;
  const tail = boundaryPrefix.exec(text)?.[1]?.trim();
  if (!tail) return null;
  const lines = tail.split(/\r?\n/);
  const metadataAt = lines.findIndex(isGeometryMetadata);
  if (metadataAt >= 0 && !lines.slice(metadataAt).every(line => !line.trim() || isGeometryMetadata(line))) return null;
  const matcher = new RegExp(`^${coordinatePattern}`, "i");
  const ring: NotamCoordinate[] = [];
  let rest = (metadataAt < 0 ? lines : lines.slice(0, metadataAt)).join("\n").trim().replace(/\.$/, "");
  while (rest && ring.length <= 64) {
    const head = matcher.exec(rest);
    const point = head && position(head);
    if (!point) return null;
    ring.push(point);
    rest = rest.slice(head[0].length);
    if (!rest) break;
    const separator = /^(?:\s*[-,]\s*|\s+)/.exec(rest);
    if (!separator) return null;
    rest = rest.slice(separator[0].length);
    if (!rest) return null;
  }
  return !rest && ring.length >= 2 && ring.length <= 64
    && ring.some(([lat, lon]) => lat !== ring[0]![0] || lon !== ring[0]![1]) ? ring : null;
}

function closedBoundary(path: readonly NotamCoordinate[]): NotamCoordinate[] | null {
  if (path.length < 3) return null;
  const ring = [...path];
  const first = ring[0]!;
  const last = ring.at(-1)!;
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  return validNotamRings([ring]) ? ring : null;
}

export function notamTextBoundary(text: string): NotamCoordinate[] | null {
  const coordinates = boundaryCoordinates(text);
  return coordinates ? closedBoundary(coordinates) : null;
}

function rangeCircle(at: NotamCoordinate, radiusM: number): NotamCoordinate[] {
  const ring: NotamCoordinate[] = Array.from({ length: 144 }, (_, i) => {
    const point = wgs84.Direct(at[0], at[1], -i * 2.5, radiusM);
    return [point.lat2!, point.lon2!];
  });
  ring.push(ring[0]!);
  return ring;
}

function textCircles(text: string): { at: NotamCoordinate; radiusM: number; offset: number }[] {
  const rule = new RegExp(`^\\s*(?:\\(\\d+\\)\\s*)?AREA\\s*:\\s*RADIUS\\s+(\\d+(?:\\.\\d+)?)\\s*(NM|M)\\s+CENTER\\s+(${coordinatePattern})\\s*$`, "i");
  const areaStart = /^\s*(?:\(\d+\)\s*)?AREA\s*:/i;
  const lines = [...text.matchAll(/[^\r\n]+/g)];
  const firstArea = lines.findIndex(line => areaStart.test(line[0]));
  if (firstArea < 0 || lines.slice(0, firstArea).some(line => geometryQualifier.test(line[0]))) return [];
  const sections: RegExpMatchArray[][] = [];
  for (const line of lines.slice(firstArea)) {
    if (areaStart.test(line[0])) sections.push([line]);
    else if (sections.length) sections.at(-1)!.push(line);
  }
  const circles: { at: NotamCoordinate; radiusM: number; offset: number }[] = [];
  for (const [head, ...rest] of sections) {
    const match = rule.exec(head![0]);
    if (!match || !rest.every(line => !line[0].trim() || isGeometryMetadata(line[0]))) continue;
    const center = coordinateToken.exec(match[3]!);
    const at = center && position(center);
    const radiusM = Number(match[1]) * (match[2]!.toUpperCase() === "NM" ? 1852 : 1);
    if (at && radiusM > 0 && radiusM <= 500_000) circles.push({ at, radiusM, offset: head!.index! + head![0].lastIndexOf(match[3]!) });
    if (circles.length === 64) break;
  }
  return circles;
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
  const officialCircles: { at: NotamCoordinate; radiusM: number }[] = [];
  let hasOfficialPolygon = false;
  if (notice.location.kind === "geographic") for (const geometry of notice.location.geometries) {
    if (geometry.kind === "polygon" && validNotamRings(geometry.rings)) {
      areas.push({ rings: geometry.rings, source: "aixm" });
      hasOfficialPolygon = true;
    }
    if (geometry.kind === "point" && geometry.radiusM > 0 && geometry.radiusM <= 500_000) {
      areas.push({ rings: [rangeCircle(geometry.at, geometry.radiusM)], source: "aixm" });
      officialCircles.push(geometry);
    }
  }
  const lines: NotamCoordinate[][] = [];
  const drawnCoordinates = new Set<string>();
  const drawnCenters = new Set<number>();
  if (!hasOfficialPolygon) for (const { at, radiusM, offset } of textCircles(notice.text)) {
    const duplicate = officialCircles.some(official => Math.abs(official.radiusM - radiusM) <= 1
      && wgs84.Inverse(official.at[0], official.at[1], at[0], at[1]).s12! <= 1);
    if (!duplicate) areas.push({ rings: [rangeCircle(at, radiusM)], source: "text" });
    drawnCenters.add(offset);
  }
  if (!hasOfficialPolygon && !officialCircles.length) {
    const path = boundaryCoordinates(notice.text);
    if (path) {
      const ring = closedBoundary(path);
      if (ring) areas.push({ rings: [ring], source: "text" });
      else lines.push(path);
      for (const at of path) drawnCoordinates.add(at.join(","));
    }
  }
  return { areas, lines, points: points
    .filter(({ at, offset }) => !drawnCenters.has(offset) && !drawnCoordinates.has(at.join(",")))
    .map(({ at, original }) => ({ at, original })) };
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
    if (spot && (!body.length || /^RMK\s*:/.test(body[0]!) || remarkMedevac)) {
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
