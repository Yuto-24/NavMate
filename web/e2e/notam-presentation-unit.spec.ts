import { expect, test } from "@playwright/test";
import { explainNotam, notamDisplayValidity, notamPlace, outsideAirportTimes } from "../src/notamPresentation";
import type { NotamCandidate } from "../src/notamRoute";
import type { VerticalProfile } from "../src/types";
import { exportVerticalProfileKml } from "../src/verticalProfileKml";

const fixture = (text: string): NotamCandidate => ({
  id: "A1234/26", text, location: { kind: "unresolved", reason: "unsupported" },
  validity: { startUtc: "2026-12-02T01:00:00Z", end: { kind: "fixed", utc: "2026-12-02T02:00:00Z" } },
});
const triangle = "AREA BOUNDED BY FLW POINTS 315000N1311000E - 315100N1312000E - 314800N1311600E";

test("rule-based explanations preserve known exceptions and flag separate schedules", () => {
  expect(explainNotam(fixture("RWY 09/27 CLSD"))).toBe("滑走路 09/27 は閉鎖");
  expect(explainNotam(fixture("RWY 09/27 CLSD EXC MEDEVAC"))).toBe("滑走路 09/27 は閉鎖 ／ 医療搬送便を除く");
  expect(explainNotam(fixture("RWY 09/27 CLSD EXC PPR"))).toBeNull();
  expect(explainNotam(fixture("RWY 09/27 NOT CLSD"))).toBeNull();
  expect(explainNotam(fixture("RWY 09/27 CLSD\nEXC PPR"))).toBeNull();
  const scheduled = fixture("TWY B1 CLSD");
  scheduled.validity.schedule = "DAILY 0200-0300";
  expect(explainNotam(scheduled)).toBe("誘導路 B1 は閉鎖 ／ 時間指定あり（D項）");
});

test("the received header patterns describe activity without inventing a prohibition or time", () => {
  const template = (head: string) => fixture(head + "\nAREA: RADIUS 150M CENTER 3400N13500E");
  expect(explainNotam(template("UNMANNED ACFT:"))).toBe("無人航空機の飛行");
  expect(explainNotam(template("BEYOND VISUAL LINE OF SIGHT UNMANNED ACFT(FIXED WING):"))).toBe("無人航空機の目視外飛行（固定翼）");
  expect(explainNotam(fixture("PARA-GLD AND HANG-GLD FLT:\n3.WX COND  : VMC ONLY")))
    .toBe("パラグライダー・ハンググライダーの飛行 ／ 有視界気象状態（VMC）のみ");
  expect(explainNotam(template("OBST DAY MARKING ERASED"))).toBe("障害物の昼間標識が消失");
  expect(explainNotam(template("OBST LGT U/S"))).toBe("障害物灯は使用不可");
  expect(explainNotam(template("ALL SMALL VFR ACFT ARE STRONGLY REQUESTED TO AVOID FLYING THE AIRSPACE")))
    .toBe("小型VFR機に空域の回避を強く要請");
  const replaced = fixture("SPOT 91 CLSD\nRMK: TEST REPLACEMENT");
  replaced.validity = { startUtc: null, end: { kind: "unknown" } };
  replaced.source = { header: "A1234/26 NOTAMR A1233/26" };
  expect(explainNotam(replaced)).toBe("駐機スポット 91 の閉鎖通知");
  expect(explainNotam({ ...replaced, source: { header: "A1234/26 NOTAMC A1233/26" } })).toBeNull();
  expect(explainNotam(template("POTENTIAL UNMANNED ACFT:"))).toBeNull();
});

test("multiline qualifiers cannot be dropped from known headings", () => {
  expect(explainNotam(fixture("SPOT 91 CLSD\nRMK: EXC MEDEVAC")))
    .toBe("駐機スポット 91 の閉鎖通知 ／ 医療搬送便を除く");
  expect(explainNotam(fixture("SPOT 91 CLSD\nRMK: EXC PPR"))).toBeNull();
  expect(explainNotam(fixture("ALL SMALL VFR ACFT ARE STRONGLY REQUESTED TO AVOID FLYING THE AIRSPACE\nEXC HEL"))).toBeNull();
  const head = "PARA-GLD AND HANG-GLD FLT:\n3.WX COND: VMC ONLY";
  expect(explainNotam(fixture(head + "\n4.RMK: CTC TWR")))
    .toBe("パラグライダー・ハンググライダーの飛行 ／ 有視界気象状態（VMC）のみ");
  expect(explainNotam(fixture(head + "\n4.WX COND: IMC OK"))).toBeNull();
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
  const mention = notamPlace(fixture("OBS NR 3150N13110E"));
  expect(mention.points).toHaveLength(1);
  expect(notamPlace(fixture("AD CLSD"))).toEqual({ areas: [], points: [] });
});

test("decimal seconds in a PSN form an exact point and invalid positions are rejected", () => {
  const text = "OBST DAY MARKING ERASED\nPSN: 315330.25N1312601.50E ELEV: 250FT AMSL";
  const shape = notamPlace(fixture(text));
  expect(shape.areas).toHaveLength(0);
  expect(shape.points).toHaveLength(1);
  expect(shape.points[0]?.original).toBe("315330.25N1312601.50E");
  expect(shape.points[0]?.at[0]).toBeCloseTo(31 + 53 / 60 + 30.25 / 3600, 10);
  expect(shape.points[0]?.at[1]).toBeCloseTo(131 + 26 / 60 + 1.5 / 3600, 10);
  for (const malformed of ["315360.00N1312601.50E", "3153.25N1312601.50E", "915330.25N1312601.50E"]) {
    expect(notamPlace(fixture(`PSN: ${malformed}`)).points).toHaveLength(0);
  }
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

test("legacy notices keep an available validity bound without filling the unknown side", () => {
  const notice = fixture("AD CLSD");
  expect(notamDisplayValidity({ ...notice, validity: { ...notice.validity, startUtc: null } }))
    .toBe("FROM: —\nTO  : 2026/12/02 11:00 JST");
  expect(notamDisplayValidity({ ...notice, validity: { ...notice.validity, end: { kind: "unknown" } } }))
    .toBe("FROM: 2026/12/02 10:00 JST\nTO  : —");
});

test("validity displays full JST dates across year boundaries and distinguishes EST and PERM", () => {
  const notice = fixture("AD CLSD");
  notice.validity = { startUtc: "2026-12-31T14:30:00Z", end: { kind: "estimated", utc: "2026-12-31T15:00:00Z" } };
  expect(notamDisplayValidity(notice)).toBe("FROM: 2026/12/31 23:30 JST\nTO  : 2027/01/01 00:00 JST (EST)");
  notice.validity.end = { kind: "permanent" };
  expect(notamDisplayValidity(notice)).toBe("FROM: 2026/12/31 23:30 JST\nTO  : PERM");
});
