import geographiclib from "geographiclib-geodesic";
import { outsideTime, validNotamRings, type NotamCandidate, type NotamCoordinate, type NotamValidity } from "./notamRoute";

import type { Project } from "./types";

export const notamDisplayCopy = {
  coordinate: "本文記載座標（点）",
  textArea: "本文から作図（参考）",
} as const;

const coordinatePattern = "(\\d{4}(?:\\d{2}(?:\\.\\d{1,6})?)?)([NS])[ \\t]*(\\d{5}(?:\\d{2}(?:\\.\\d{1,6})?)?)([EW])";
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
