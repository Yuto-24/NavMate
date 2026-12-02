import { expect, test } from "@playwright/test";
import { explainNotam, notamListsAirport, notamPlace, outsideAirportTimes } from "../src/notamPresentation";
import type { NotamCandidate } from "../src/notamRoute";
import type { VerticalProfile } from "../src/types";
import { exportVerticalProfileKml } from "../src/verticalProfileKml";

const fixture = (text: string): NotamCandidate => ({
  id: "A1234/26", text, location: { kind: "unresolved", reason: "unsupported" },
  validity: { startUtc: "2026-12-02T01:00:00Z", end: { kind: "fixed", utc: "2026-12-02T02:00:00Z" } },
});
const triangle = "AREA BOUNDED BY FLW POINTS 315000N1311000E - 315100N1312000E - 314800N1311600E";

test("rule-based explanation only recognizes the whole unqualified statement", () => {
  expect(explainNotam(fixture("RWY 09/27 CLSD"))).toBe("滑走路 09/27 は閉鎖。");
  expect(explainNotam(fixture("RWY 09/27 CLSD EXC MEDEVAC"))).toContain("原文で要確認");
  const scheduled = fixture("TWY B1 CLSD");
  scheduled.validity.schedule = "DAILY 0200-0300";
  expect(explainNotam(scheduled)).toContain("原文で要確認");
});

test("text coordinates are points unless an explicit valid boundary is present", () => {
  const shape = notamPlace(fixture(triangle));
  expect(shape.points.map(point => point.original)).toEqual(["315000N1311000E", "315100N1312000E", "314800N1311600E"]);
  expect(shape.areas).toHaveLength(1);
  expect(shape.areas[0]?.rings[0]?.at(0)).toEqual(shape.areas[0]?.rings[0]?.at(-1));
  for (const text of [
    triangle.replace("BOUNDED BY FLW POINTS", "REPORTED NEAR"),
    triangle + " EXC NORTH SIDE",
    triangle.replace("1311600E", "1318600E"),
    "AREA BOUNDED BY FLW POINTS 0100N00100E 0100N06100E 6100N00100E",
    "REFERENCE " + triangle,
    "AREA BOUNDED BY FLW POINTS 3150N13110E 3152N13112E 3150N13112E 3152N13110E",
  ]) {
    expect(notamPlace(fixture(text)).areas).toHaveLength(0);
    expect(notamPlace(fixture(text)).points.length).toBeGreaterThanOrEqual(2);
  }
  const mention = notamPlace(fixture("OBS NR 3150N13110E"), [31, 131]);
  expect(mention.points).toHaveLength(1);
  expect(mention.reference).toBeUndefined();
  expect(notamPlace(fixture("AD CLSD"), [31, 131]).reference).toEqual([31, 131]);
});

test("KML emits separate polygons and original points without changing stale export", () => {
  const profile = { project_name: "plan", departure_time: "2026-12-02T01:00:00Z", segments: [], markers: [] } as unknown as VerticalProfile;
  const notice = fixture(triangle);
  const items = [{ notice, place: notamPlace(notice), retrieved: "2026-12-02T01:00:00Z",
    expires: "2026-12-02T01:15:00Z", partial: true }];
  const kml = new TextDecoder().decode(exportVerticalProfileKml(profile, false, items).content);
  expect(kml).toContain('<Folder id="notam">');
  expect(kml).toContain("<Polygon>");
  expect(kml.match(/<Point>/g)).toHaveLength(3);
  expect(kml).toContain("<coordinates>131.16666666666666,31.833333333333332,0</coordinates>");
  expect(kml).toContain("部分取得");
  expect(kml.split(triangle)).toHaveLength(2);
  expect(new TextDecoder().decode(exportVerticalProfileKml(profile, true, items).content)).not.toContain('id="notam"');
});


test("a combined airport retains a notice applicable to the return only", () => {
  const { validity } = fixture("AD CLSD");
  const departure = "2026-12-02T00:00:00Z";
  const arrival = "2026-12-02T01:30:00Z";
  expect(outsideAirportTimes(validity, [departure])).toBe(true);
  expect(outsideAirportTimes(validity, [departure, arrival])).toBe(false);
});


test("airport reference accepts the same comma and whitespace tokens as the origin", () => {
  expect(notamListsAirport("RJFM,RJFO", "RJFM")).toBe(true);
  expect(notamListsAirport("RJFM, RJFO", "RJFO")).toBe(true);
  expect(notamListsAirport("RJFM RJFO", "RJFO")).toBe(true);
  expect(notamListsAirport("RJFMX", "RJFM")).toBe(false);
});
