import geographiclib from "geographiclib-geodesic";
import { outsideTime, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2})?)([NS])[ \\t]*(\\d{5}(?:\\d{2})?)([EW])";
const boundaryPrefix = /(?:^|\n)\s*(?:\d+\.\s*)?(?:EXP FLT )?AREA\s*:?\s+BOUNDED BY (?:FLW|FOLLOWING) POINTS\s*:?\s*(.*)$/is;
const coordinateToken = new RegExp(`^${coordinatePattern}$`, "i");
const tokens = () => new RegExp(`(?<![\\w.+])${coordinatePattern}(?![\\w.])`, "gi");
const wgs84 = geographiclib.Geodesic.WGS84;

export type NotamPlace = {
  areas: { rings: readonly (readonly NotamCoordinate[])[]; source: "aixm" | "text" }[];
  points: { at: NotamCoordinate; original: string }[];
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

export function notamTextBoundary(text: string): NotamCoordinate[] | null {
  if (/\b(?:EXC|EXCEPT|EXCLUD\w*|NOT|ALONG|ARC|OUTSIDE)\b/i.test(text)) return null;
  const tail = boundaryPrefix.exec(text)?.[1]?.trim().replace(/\.$/, "");
  if (!tail) return null;
  const matcher = new RegExp(`^${coordinatePattern}`, "i");
  const ring: NotamCoordinate[] = [];
  let rest = tail;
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
  if (rest || ring.length < 3 || ring.length > 64) return null;
  const first = ring[0]!;
  const last = ring.at(-1)!;
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  return validNotamRings([ring]) ? ring : null;
}

export function notamPlace(notice: NotamCandidate): NotamPlace {
  const points: NotamPlace["points"] = [];
  for (const match of notice.text.matchAll(tokens())) {
    const at = coordinateToken.test(match[0]) && position(match);
    if (at) points.push({ at, original: match[0] });
  }
  const areas: NotamPlace["areas"] = [];
  if (notice.location.kind === "geographic") for (const geometry of notice.location.geometries) {
    if (geometry.kind === "polygon" && validNotamRings(geometry.rings)) areas.push({ rings: geometry.rings, source: "aixm" });
    if (geometry.kind === "point" && geometry.radiusM > 0 && geometry.radiusM <= 500_000) {
      const ring: NotamCoordinate[] = Array.from({ length: 144 }, (_, i) => {
        const point = wgs84.Direct(geometry.at[0], geometry.at[1], -i * 2.5, geometry.radiusM);
        return [point.lat2!, point.lon2!];
      });
      ring.push(ring[0]!);
      areas.push({ rings: [ring], source: "aixm" });
    }
  }
  if (!areas.length) {
    const ring = notamTextBoundary(notice.text);
    if (ring) areas.push({ rings: [ring], source: "text" });
  }
  return { areas, points };
}

const runway = "(?:0[1-9]|[12]\\d|3[0-6])[LRC]?";
const runwayLabel = `(${runway}(?:/${runway})?)`;
const summaries: ReadonlyArray<readonly [RegExp, (match: RegExpMatchArray) => string]> = [
  [/^AD CLSD\.?$/, () => "空港は閉鎖。"],
  [new RegExp(`^RWY ${runwayLabel} CLSD\\.?$`), m => `滑走路 ${m[1]} は閉鎖。`],
  [/^TWY ([A-Z][0-9]{0,2}) CLSD\.?$/, m => `誘導路 ${m[1]} は閉鎖。`],
  [new RegExp(`^RWY ${runwayLabel} (EDGE|CL) LGT U/S\\.?$`),
    m => `滑走路 ${m[1]} の${m[2] === "EDGE" ? "滑走路灯" : "中心線灯"}は使用不可。`],
];

export function explainNotam(notice: NotamCandidate): string | null {
  if (notice.validity.schedule || !notice.validity.startUtc
    || !["fixed", "permanent"].includes(notice.validity.end.kind)) return null;
  const text = notice.text.trim().replace(/[ \t]+/g, " ").toUpperCase();
  for (const [pattern, render] of summaries) {
    const match = pattern.exec(text);
    if (match) return render(match);
  }
  return null;
}

const time = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function notamJst(value: string) {
  return `${time.format(new Date(value))} JST`;
}

export function notamValidityText(notice: NotamCandidate) {
  const { startUtc, end } = notice.validity;
  return `${startUtc ? notamJst(startUtc) : "不明"} ～ ${
    end.kind === "fixed" || end.kind === "estimated" ? notamJst(end.utc) + (end.kind === "estimated" ? "（EST）" : "")
      : end.kind === "permanent" ? "PERM" : "不明"}`;
}

// Keep the reading aid local and compact; the received UTC values stay in the source block.
export function notamCompactValidity(notice: NotamCandidate): string | null {
  const { startUtc, end } = notice.validity;
  if (!startUtc) {
    if (notice.source?.c) return null;
    if (end.kind === "permanent") return "PERM";
    return "utc" in end ? `–${notamJst(end.utc)}${end.kind === "estimated" ? " (EST)" : ""}` : null;
  }
  if (end.kind === "unknown") return notice.source?.b ? null : `${notamJst(startUtc)}–`;
  const local = (value: string) => new Date(Date.parse(value) + 9 * 60 * 60 * 1000).toISOString();
  const start = local(startUtc);
  const day = (value: string, short = false) => value.slice(short ? 5 : 0, 10).replaceAll("-", "/");
  if (end.kind === "permanent") return `${day(start)} ${start.slice(11, 16)} JST〜PERM`;
  if (!("utc" in end)) return null;
  const finish = local(end.utc);
  const sameDay = start.slice(0, 10) === finish.slice(0, 10);
  const sameYear = start.slice(0, 4) === finish.slice(0, 4);
  return `${day(start, sameYear)} ${start.slice(11, 16)}–${sameDay ? "" : day(finish, sameYear) + " "}${finish.slice(11, 16)} JST${end.kind === "estimated" ? " (EST)" : ""}`;
}
