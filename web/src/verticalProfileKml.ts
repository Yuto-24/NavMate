import { notamDisplayCopy, notamValidityText, type NotamExportEntry } from "./notamPresentation";
import type { NotamCoordinate } from "./notamRoute";
import type { PlatformFile } from "./platform";
import type { ProfilePoint, VerticalProfile } from "./types";
import { checkPointRulerAt } from "./checkPointRuler";
import { verticalProfileTour } from "./verticalProfileTour";

export const kmlCopy = {
  download: "Google Earth 用にエクスポート",
  saved: "KMLファイルのダウンロードを開始しました。",
  staleNotice: "再計算前のため、変更内容とNOTAMは含まれません。",
  stale: "再計算前の結果を出力します。編集した内容は含まれません。",
  unavailable: "Google Earth 用に出力するには、NAV LOGを再計算してください。",
  flightPath: "飛行経路",
  routePoints: "経路点・計算境界",
  checkPoints: "Check Point（地上の目印）",
  phases: { CLIMB: "CLIMB", CRUISE: "CRUISE", DESCENT: "DESCENT", VISUAL_ARRIVAL: "VISUAL ARRIVAL" },
} as const;

const rulerCopy = {
  rulers: "CP正横距離目盛り",
  rulerAxis: (name: string) => `${name} 正横線 ±3 NM`,
};

// XML 1.0 text, including untrusted imported/user point names. No HTML/CDATAs.
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const coordinates = (point: ProfilePoint) =>
  `${point.longitude_deg},${point.latitude_deg},${point.altitude_ft_msl * 0.3048}`;
const data = (values: Record<string, string | number>) => `<ExtendedData>${Object.entries(values)
  .map(([name, value]) => `<Data name="${xml(name)}"><value>${xml(String(value))}</value></Data>`).join("")}</ExtendedData>`;

function notamFolder(items: readonly NotamExportEntry[]) {
  if (!items.length) return "";
  const tile = ([lat, lon]: NotamCoordinate) => `${lon},${lat},0`;
  const placemarks = items.map(({ notice, place, retrieved, expires, partial }) => {
    const make = (label: string, source: string, geometry: string, style = "notamFootprint") => `<Placemark><name>${xml(`${notice.id} · ${label}`)}</name>
<description>原文と有効期間は親フォルダを参照してください。</description>
<styleUrl>#${style}</styleUrl>${data({ id: notice.id, source })}${geometry}</Placemark>`;
    const polygon = (rings: NotamExportEntry["place"]["areas"][number]["rings"]) => `<Polygon><altitudeMode>clampToGround</altitudeMode>${rings.map((ring, i) => {
        const boundary = i ? "innerBoundaryIs" : "outerBoundaryIs";
        const vertices = ring.map(([lat, lon]) => [lat, ((lon - ring[0]![1] + 540) % 360) - 180] as const);
        const signedArea = vertices.slice(1).reduce((sum, [lat, lon], index) => {
          const [prevLat, prevLon] = vertices[index]!;
          return sum + prevLon * lat - lon * prevLat;
        }, 0);
        const oriented = (signedArea > 0) === (i === 0) ? ring : [...ring].reverse();
        return `<${boundary}><LinearRing><coordinates>${oriented.map(tile).join(" ")}</coordinates></LinearRing></${boundary}>`;
      }).join("")}</Polygon>`;
    const areas = place.areas.map(({ rings, source, union, inferred }) => make(
      source === "aixm" ? "影響範囲" : inferred ? notamDisplayCopy.completedArea : notamDisplayCopy.textArea, source,
      union ? `<MultiGeometry>${rings.map(ring => polygon([ring])).join("")}</MultiGeometry>` : polygon(rings),
      union ? "notamBand" : undefined)).join("");
    const lines = place.lines.map(line => make(line.source === "text" ? notamDisplayCopy.textLine : "影響範囲", line.source === "text" ? "text-coordinate-line" : "aixm",
      `<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>${line.coordinates.map(tile).join(" ")}</coordinates></LineString>`)).join("");
    const points = [true, false].map(fromText => {
      const group = place.points.filter(point => !!point.original === fromText);
      return group.length ? make(fromText ? notamDisplayCopy.coordinate : "影響範囲", fromText ? "text-coordinate" : "aixm",
      `<MultiGeometry>${group.map(({ at }) =>
        `<Point><altitudeMode>clampToGround</altitudeMode><coordinates>${tile(at)}</coordinates></Point>`).join("")}</MultiGeometry>`) : "";
    }).join("");
    const description = [`有効期間 ${notamValidityText(notice)}`, notice.validity.schedule, notice.altitudeText,
      `取得日時 ${retrieved}`, partial ? "部分取得" : undefined,
      "飛行前に公式の最新NOTAMを確認してください。", notice.text].filter(Boolean).join("\n");
    return areas || lines || points ? `<Folder><name>${xml(notice.id)}</name><description>${xml(xml(description))}</description>
${data({ retrieved_at_utc: retrieved, expires_at_utc: expires, partial: String(partial) })}${areas}${lines}${points}</Folder>` : "";
  }).join("");
  return placemarks ? `<Folder id="notam"><name>NOTAM</name>${placemarks}</Folder>` : "";
}

// Flight geometry, altitude, timing and phase belong to the shared projection.
// Ground rulers use only its saved abeam/course and the Planning MAP geometry.
// The caller owns the PlatformCapabilities save action.
export function exportVerticalProfileKml(profile: VerticalProfile, stale: boolean,
  notams: readonly NotamExportEntry[] = []): PlatformFile {
  const path = profile.segments.map(segment => `<Placemark><name>${xml(kmlCopy.phases[segment.phase as keyof typeof kmlCopy.phases] ?? segment.phase)}</name><styleUrl>#flight</styleUrl>${data({
    section_id: segment.section_id, sequence: segment.sequence, phase: segment.phase,
  })}<LineString><extrude>1</extrude><altitudeMode>absolute</altitudeMode><coordinates>${segment.points.map(coordinates).join(" ")}</coordinates></LineString></Placemark>`).join("");
  const markers = (checkPoints: boolean) => profile.markers.filter(marker => (marker.kind === "CHECK_POINT") === checkPoints)
    .map(marker => `<Placemark><name>${xml(marker.name)}</name><styleUrl>#${checkPoints ? "reference" : "boundary"}</styleUrl>${data({
      kind: marker.kind, [checkPoints ? "abeam_altitude_ft_msl" : "altitude_ft_msl"]: marker.point.altitude_ft_msl,
      elapsed_seconds: marker.point.elapsed_seconds, distance_nm: marker.point.distance_nm,
      ...(checkPoints ? { abeam_latitude_deg: marker.point.latitude_deg, abeam_longitude_deg: marker.point.longitude_deg } : {}),
    })}<Point><altitudeMode>${checkPoints ? "clampToGround" : "absolute"}</altitudeMode><coordinates>${checkPoints
      ? `${marker.reference_longitude_deg},${marker.reference_latitude_deg},0`
      : coordinates(marker.point)}</coordinates></Point></Placemark>`).join("");
  const rulers = profile.markers.filter(marker => marker.kind === "CHECK_POINT" && marker.ground_course_deg != null)
    .map(marker => {
      const ruler = checkPointRulerAt([marker.point.latitude_deg, marker.point.longitude_deg], marker.ground_course_deg!);
      const ground = ([latitude, longitude]: [number, number]) => `${longitude},${latitude},0`;
      const lines = [ruler.axis, ...ruler.ticks].map(points =>
        `<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>${points.map(ground).join(" ")}</coordinates></LineString>`).join("");
      return `<Folder><name>${xml(marker.name)}</name><Placemark><name>${xml(rulerCopy.rulerAxis(marker.name))}</name><styleUrl>#ruler</styleUrl>${data({ ground_course_deg: marker.ground_course_deg! })}<MultiGeometry>${lines}</MultiGeometry></Placemark></Folder>`;
    }).join("");
  const notam = stale ? "" : notamFolder(notams);
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
<name>${xml(profile.project_name)}</name>${stale ? `<description>${xml(kmlCopy.stale)}</description>` : ""}
<Style id="flight"><LineStyle><color>ffff8000</color><width>4</width></LineStyle><PolyStyle><color>4dff8000</color><outline>0</outline></PolyStyle></Style>
<Style id="boundary"><IconStyle><color>ff00ffff</color><scale>0.7</scale></IconStyle></Style>
<Style id="reference"><IconStyle><color>ff00ff00</color><scale>0.7</scale></IconStyle></Style>
<Style id="ruler"><LineStyle><color>ff00d7ff</color><width>2</width></LineStyle></Style>
${notam ? '<Style id="notamFootprint"><LineStyle><color>ff005156</color><width>3</width></LineStyle><PolyStyle><color>6613edf6</color></PolyStyle></Style><Style id="notamBand"><PolyStyle><color>6613edf6</color><outline>0</outline></PolyStyle></Style>' : ""}
${data({ departure_time: profile.departure_time, stale: String(stale) })}
${verticalProfileTour(profile, xml(profile.project_name))}
<Folder id="flightPath"><name>${xml(kmlCopy.flightPath)}</name>${path}</Folder>
<Folder id="routePoints"><name>${xml(kmlCopy.routePoints)}</name>${markers(false)}</Folder>
<Folder id="checkPoints"><name>${xml(kmlCopy.checkPoints)}</name>${markers(true)}</Folder>
${rulers ? `<Folder><name>${xml(rulerCopy.rulers)}</name>${rulers}</Folder>` : ""}
${notam}</Document></kml>\n`;
  const name = profile.project_name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").trim().replace(/[. ]+$/, "") || "NavMate";
  return { name: `${name}.kml`, mediaType: "application/vnd.google-earth.kml+xml",
    content: new TextEncoder().encode(content) };
}
