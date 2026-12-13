import { isDistantNotamFacility, isOutsidePublishedApproach, isUnusedAirportGca } from "../src/notamFacility";
import type { AipAirspace } from "../src/aipAirspace";
import { expect, test } from "@playwright/test";
import { explainNotam, isUnrelatedAerodromeNotice, notamBulletinKey, notamCircleExclusionEnvelope, notamReferencePlace, notamShortEnglishHeading, notamTextGeometries, notamDisplayValidity, notamPlace, outsideAirportTimes } from "../src/notamPresentation";
import { assessNotamRoute, type NotamCandidate } from "../src/notamRoute";
import type { VerticalProfile } from "../src/types";
import { exportVerticalProfileKml } from "../src/verticalProfileKml";

const fixture = (text: string): NotamCandidate => ({
  id: "A1234/26", text, location: { kind: "unresolved", reason: "unsupported" },
  validity: { startUtc: "2026-12-02T01:00:00Z", end: { kind: "fixed", utc: "2026-12-02T02:00:00Z" } },
});
const triangle = "AREA BOUNDED BY FLW POINTS 315000N1311000E - 315100N1312000E - 314800N1311600E";

test("wide-area display excludes aerodrome-only notices at unrelated airports without an equipment list", () => {
  const source = { header: "A1786/26 NOTAMN", a: "RJAA", q: "RJJJ/QMXLC/IV/M/A/000/999/3546N14023E005" };
  const notice = { ...fixture("TWY D2(BTN N2 AND SPOT 709),D2(INT OF N2) CLSD DUE TO CONST"), source };
  const routeAirports = ["RJFM", "RJFS"];
  expect(isUnrelatedAerodromeNotice(notice, routeAirports)).toBe(true);
  expect(isUnrelatedAerodromeNotice(notice, ["RJAA", "RJFS"])).toBe(false);
  expect(isUnrelatedAerodromeNotice(notice, ["RJFM", undefined])).toBe(false);
  expect(isUnrelatedAerodromeNotice({ ...notice, source: { ...source, a: "ROAH" } }, routeAirports)).toBe(true);
  expect(isUnrelatedAerodromeNotice({ ...notice, source: { ...source, a: "RODN" } }, ["RODN", "RJFS"])).toBe(false);
  expect(isUnrelatedAerodromeNotice(notice, [])).toBe(false);
  for (const changedSource of [
    { ...source, a: "RJAA RJFM" },
    { ...source, a: "RJJJ" },
    { ...source, q: undefined },
    { ...source, q: source.q.replace("/A/", "/AW/") },
    { ...source, q: source.q.replace("/A/", "/AE/") },
    { ...source, q: source.q.replace("QMXLC", "QWULW") },
  ]) expect(isUnrelatedAerodromeNotice({ ...notice, source: changedSource }, routeAirports)).toBe(false);
  const item = { ...fixture("VISUAL-DOCKING-GUIDANCE-SYSTEM FOR SPOT 64 U/S"),
    source: { ...source, q: source.q.replace("QMXLC", "QFDAS") } };
  expect(isUnrelatedAerodromeNotice(item, routeAirports)).toBe(true);
  expect(isUnrelatedAerodromeNotice({ ...item, text: "VISUAL-DOCKING-GUIDANCE-SYSTEM U/S\nFLT AREA: RADIUS 150M CENTER 3400N13500E" }, routeAirports)).toBe(false);
  expect(isUnrelatedAerodromeNotice({ ...item, text: "AIRSPACE RESTRICTED" }, routeAirports)).toBe(false);
  expect(isUnrelatedAerodromeNotice({ ...item, location: {
    kind: "geographic", geometries: [{ kind: "point", at: [31.8, 131.4], radiusM: 0 }],
  } }, routeAirports)).toBe(false);
});

test("compact equipment headings keep the state and only short location references", () => {
  const rmk = "\nRMK: (1)REF AIP SUP 272/26 ITEM TWY:2";
  const light = "TWY-EDGE-LGT FOR WEST APN U/S" + rmk;
  expect(notamShortEnglishHeading(fixture(light))).toBe("TWY-EDGE-LGT FOR WEST APN U/S");
  expect(notamShortEnglishHeading(fixture("TWY-CL-LGT FOR TWY Q6(INT OF Q),Q6,Q7(BTN SPOT 11 AND SPOT 16) U/S DUE TO CONST")))
    .toBe("TWY-CL-LGT U/S");
  expect(notamShortEnglishHeading(fixture("FLW LGT U/S DUE TO MAINT\n1.TWY-EDGE-LGT FOR C")))
    .toBe("FLW LGT U/S");
  expect(notamShortEnglishHeading(fixture("PALS FOR RWY 16L PARTLY U/S" + rmk)))
    .toBe("PALS FOR RWY 16L PARTLY U/S");
  const source = { header: "F1273/26 NOTAMN", a: "RJFF", q: "RJJJ/QLYAS/IV/M/A/000/999/3335N13027E005" };
  const notice = { ...fixture(light), source };
  expect(isUnrelatedAerodromeNotice(notice, ["RJFM", "RJFS"])).toBe(true);
  expect(isUnrelatedAerodromeNotice(notice, ["RJFF", "RJFS"])).toBe(false);
  expect(isUnrelatedAerodromeNotice({ ...notice, text: "PALS FOR RWY 16L U/S" }, ["RJFM", "RJFS"])).toBe(true);
});

test("airport and wide-area copies share a key only when their content and validity agree", () => {
  const notice = fixture("RWY 09/27 CLSD");
  notice.source = { header: "A1234/26 NOTAMN", a: "RJFM" };
  const alternate: NotamCandidate = {
    ...notice, text: "RWY 09/27\nCLSD",
    source: { ...notice.source, header: "ALTERNATE MESSAGE ENVELOPE" },
    validity: { ...notice.validity, startUtc: "2026-12-02T01:00:00.000Z" },
    location: { kind: "geographic", geometries: [{ kind: "point", at: [31.87722, 131.44861], radiusM: 0 }] },
  };
  expect(notamBulletinKey(alternate)).toBe(notamBulletinKey(notice));
  for (const different of [
    { ...alternate, source: { ...notice.source, g: "FL150" } },
    { ...alternate, id: "B1234/26" },
    { ...alternate, text: "RWY 09/27 OPEN" },
    { ...alternate, source: { header: "A1234/26 NOTAMN", a: "RJFK" } },
    { ...alternate, validity: { ...alternate.validity, schedule: "0200-0300" } },
  ]) expect(notamBulletinKey(different)).not.toBe(notamBulletinKey(notice));
});

test("an obstacle with a closed BOUNDED BY FLW POINT area is mapped and screened by its actual location", () => {
  const text = [
    "SCAFFOLD EXIST ABV HORIZONTAL SFC",
    "AREA : BOUNDED BY FLW POINT",
    "342559N1351419E - 342600N1351420E - 342559N1351421E -",
    "342559N1351420E - 342559N1351419E",
    "(APRX QTE/102DEG 575M FM RJBB ARP)",
    "(SENNAN-GUN IN OSAKA)",
    "NUMBER: 1",
    "RMK: (1)WX MNM,INSTRUMENT APCH PROC,SID,STAR NO CHANGE",
    "(2)OBST LGT INSTL",
  ].join("\n");
  const notice = fixture(text);
  const geometries = [...notamTextGeometries(text)];
  expect(geometries).not.toContain("unsupported");
  expect(geometries.filter(value => value !== "unsupported" && value.kind === "polygon")).toHaveLength(1);
  expect(notamPlace(notice).areas).toHaveLength(1);
  expect(assessNotamRoute([[31.8771, 131.4484], [33.1497, 130.3022]])(notice, geometries).kind).toBe("outside-corridor");
  expect(assessNotamRoute([[34.4331, 135.23], [34.4331, 135.25]])(notice, geometries).kind).toBe("in-corridor");
  expect([...notamTextGeometries(text + "\n(3)AREA EXTENDS 3NM NORTH")]).toContain("unsupported");
});

test("numbered PSN sub-areas are treated as separate, complete rings", () => {
  const block = (n: number, lon: string) => [
    "(" + n + ")BOUNDED BY FLW POINT",
    "315000N" + lon + "0000E - 315100N" + lon + "0200E - 314800N" + lon + "0600E - 315000N" + lon + "0000E",
    "(679M TO 696M BEYOND RWY 24L THR AND 121M TO 139M LEFT RCL)",
    "(SAMPLE-SHI IN JAPAN)",
    "HGT: 25FT",
  ].join("\n");
  const text = ["CRANE EXIST ABV TRANSITIONAL SFC FOR RWY 06R/24L", "PSN:",
    block(1, "135"), block(2, "136"), block(3, "137"), "NUMBER: 2/EACH",
    "RMK: WX MNM,INSTRUMENT APCH PROC,SID,STAR NO CHANGE"].join("\n");
  const g = [...notamTextGeometries(text)];
  expect(g).not.toContain("unsupported");
  expect(notamPlace(fixture(text)).areas).toHaveLength(3);
  expect(assessNotamRoute([[31.8771, 131.4484], [33.1497, 130.3022]])(fixture(text), g).kind).toBe("outside-corridor");
  expect([...notamTextGeometries(text.replace("(2)BOUNDED", "(4)BOUNDED"))]).toContain("unsupported");
  expect([...notamTextGeometries(text.replace("315000N1360000E\n(", "315000N1360900E\n("))]).toContain("unsupported");
  expect(notamPlace(fixture(text.replace("PSN:\n", "PSN: "))).areas).toHaveLength(3);
  const flightArea = text.replace("PSN:", "EXP FLT AREA:").replaceAll("HGT: 25FT", "SFC/2000FT AMSL");
  expect(notamPlace(fixture(flightArea)).areas).toHaveLength(3);
});

test("an aircraft-type list does not hide the stated circle or defeat route filtering", () => {
  const text = [
    "AEROBATICS:",
    "AREA : RADIUS 1.1NM CENTER 380025N1404820E",
    "(APRX QTE/214DEG 9.6NM FM RJSS ARP)",
    "(AROUND KAKUDA GLIDER SITE,KAKUDA-SHI IN MIYAGI)",
    "FLT TIME : HJ",
    "USING ACFT : GLIDER,PTS2",
    "WX COND : VMC ONLY",
  ].join("\n");
  const notice = fixture(text);
  const geometries = [...notamTextGeometries(text)];
  expect(geometries).toContainEqual({
    kind: "point", at: [38 + 25 / 3600, 140 + 48 / 60 + 20 / 3600], radiusM: 1.1 * 1852,
  });
  expect(notamPlace(notice).areas).toHaveLength(1);
  expect(assessNotamRoute([[32.1156, 130.3377], [32.8935, 130.5369]])(notice, geometries).kind)
    .toBe("outside-corridor");
  expect(assessNotamRoute([[38.0069, 140.78], [38.0069, 140.83]])(notice, geometries).kind)
    .toBe("in-corridor");
  expect([...notamTextGeometries(text.replace("GLIDER,PTS2", "GLIDER,PTS2 EXC EAST SIDE"))]).toContain("unsupported");
});

test("complete balloon release lists screen the individual points, not implied flight areas", () => {
  const text = [
    "BALLOON:", "RELEASING POINT :",
    " A.425333N1432211E (NAKAGAWA-GUN IN HOKKAIDO)",
    " B.431417N1431629E (KATO-GUN IN HOKKAIDO)",
    "RELEASING TIME : FM 0000 TO 2359/EACH DAY",
    "FLOATING TIME  : 2HR45MIN/EACH",
  ].join("\n");
  const notice = fixture(text);
  const geometry = [...notamTextGeometries(text)];
  expect(geometry).toHaveLength(2);
  expect(geometry.every(g => g !== "unsupported" && g.kind === "point" && g.radiusM === 0)).toBe(true);
  const place = notamPlace(notice);
  expect(place.points).toHaveLength(2);
  expect(place.areas).toHaveLength(0);
  expect(place.lines).toHaveLength(0);
  const distant = assessNotamRoute([[32.1156, 130.3377], [32.8935, 130.5369]]);
  expect(distant(notice, geometry).kind).toBe("outside-corridor");
  expect(assessNotamRoute([[42.8925, 143.35], [42.8925, 143.39]])(notice, geometry).kind).toBe("in-corridor");
  for (const changed of [text.replace(" B.", " C."), text.replace("1431629E", "1431629N"),
    text + "\nAREA: UNRECOGNIZED"]) {
    expect(distant(fixture(changed), notamTextGeometries(changed)).kind).toBe("manual-review");
  }
  const declared = text + "\nAREA: RADIUS 20NM CENTER 322000N1302000E";
  expect(distant(fixture(declared), notamTextGeometries(declared)).kind).toBe("in-corridor");
});

test("an air display with a flight circle and holding boundary keeps the two areas separate", () => {
  const text = [
    "AIR DISPLAY:", "FLT AREA: WI A RADIUS OF 8NM OF 261136N1273823E(ROAH ARP)",
    "(FIRST-SHI, SECOND-SHI IN OKINAWA)", "USING ACFT: GLID X 1, C172 X 2,", " SR22 X 1",
    "WX COND: VMC ONLY", "HLDG AREA: BOUNDED BY FLW POINTS",
    "261700N1271300E - 261700N1273300E - 260600N1273300E -",
    "260300N1271300E - 261700N1271300E", "(SHIMAJIRI-GUN IN OKINAWA)",
    "COOR : LOCAL OFFICE", "(TEL 012-345-6789 EXTENSION 1234)",
  ].join("\n");
  const notice = fixture(text);
  const geometry = [...notamTextGeometries(text)];
  expect(geometry).not.toContain("unsupported");
  expect(notamPlace(notice).areas.map(a => a.rings[0]!.length)).toEqual([145, 5]);
  const far = assessNotamRoute([[32.1, 130.34], [32.89, 130.54]]);
  expect(far(notice, geometry).kind).toBe("outside-corridor");
  const clipped = text.replace("WX COND: VMC ONLY", "EXC EAST SIDE\nWX COND: VMC ONLY");
  expect([...notamTextGeometries(clipped)]).toContain("unsupported");
  expect(notamPlace(fixture(clipped)).areas.map(a => a.rings[0]!.length)).toEqual([5]);
});

test("a vertical limit divider does not prevent drawing the outer flight area", () => {
  const text = [
    "MAX 10 HOT AIR BALLOON:", "FLT AREA: BOUNDED BY FLW POINTS",
    "430300N1431000E - 430400N1433000E - 425400N1433300E -",
    "424800N1434800E - 423800N1433500E - 425240N1431640E -",
    "425250N1431130E - 425511N1431018E - 430300N1431000E",
    "(OBIHIRO-SHI,KATO-GUN IN HOKKAIDO)", "(APRX QTE/111DEG 1.6NM FM RJCT ARP)", "FLT TIME: HJ",
    "FLT ALT: (1)AT OR BLW 500FT AMSL (WEST SIDE OF BLW BDRY LINE)",
    "BDRY LINE: A LINE CONNECTING 430300N1431000E 425240N1431640E",
    "(2)AT OR BLW 2000FT AMSL(OTHER AREA)", "CHARACTERISTICS: DIAMETER/16M", "WX COND  : VMC ONLY",
  ].join("\n");
  const notice = fixture(text);
  expect(notamPlace(notice).areas.map(a => a.rings[0]!.length)).toEqual([9]);
  expect(notamPlace(notice).lines).toHaveLength(0);
  expect(assessNotamRoute([[32.1, 130.34], [32.89, 130.54]])(notice, notamTextGeometries(text)).kind).toBe("outside-corridor");
  expect(assessNotamRoute([[42.92, 143.3], [42.92, 143.55]])(notice, notamTextGeometries(text)).kind).toBe("in-corridor");
  const unparsed = text.replace("(OTHER AREA)", "(EXC SOUTH SIDE)");
  expect([...notamTextGeometries(unparsed)]).toContain("unsupported");
});

test("a clipped circle is usable as an outer envelope, not as a displayed area", () => {
  const text = "AEROBATICS:\nAREA: WI A RADIUS OF 8NM OF 261136N1273823E(ROAH ARP)\nEXC EAST SIDE FM 261136N1273857E\n(SAMPLE-SHI)\nWX COND: VMC ONLY";
  const envelope = notamCircleExclusionEnvelope(text);
  expect(envelope).toMatchObject({ kind: "point", radiusM: 14816 });
  expect(notamPlace(fixture(text)).areas).toHaveLength(0);
  expect(assessNotamRoute([[31.8771, 131.4484], [33.1497, 130.3022]])(fixture(text), [envelope!]).kind).toBe("outside-corridor");
  expect(notamCircleExclusionEnvelope(text + "\nAREA: RADIUS 20NM CENTER 3150N13110E")).toBeNull();
  expect(notamCircleExclusionEnvelope(text.replace("EXC EAST", "PLUS EAST"))).toBeNull();
});

test("area metadata does not prevent drawing a polygon or turn unsafe suffixes into metadata", () => {
  const boundary = "AREA: BOUNDED BY FLW POINTS\n315000N1311000E - 315100N1312000E - 314800N1311600E - 315000N1311000E";
  const notice = fixture("UNMANNED ACFT:\n" + boundary +
    "\n(SAMPLE-SHI,OTHER-KU,\nTHIRD-GUN IN JAPAN)\nWT: 0.3KG\nFLT TIME: HJ\nRMK: THIS AREA IS INCLUDED IN HK12-1,HK12-2\nTHIS NOTAM WILL BE INCORPORATED IN SUP");
  expect(notamPlace(notice).areas).toHaveLength(1);
  expect([...notamTextGeometries(notice.text)]).not.toContain("unsupported");
  expect([...notamTextGeometries(notice.text + "\nWT: 0.3KG\nEXC SOUTH SIDE")]).toContain("unsupported");
  expect([...notamTextGeometries(notice.text + "\nWT: 0.3KG 315100N1312000E")]).toContain("unsupported");
});

test("radii in kilometres and consecutive duplicate vertices do not prevent drawing", () => {
  const circle = fixture("UNMANNED ACFT:\nAREA: RADIUS 6KM CENTER 315000N1311000E\nRMK: THIS NOTAM WILL BE INCORPORATED IN SUP");
  expect([...notamTextGeometries(circle.text)]).toContainEqual({
    kind: "point", at: [31 + 50 / 60, 131 + 10 / 60], radiusM: 6000,
  });
  expect(notamPlace(circle).areas).toHaveLength(1);
  const repeat = fixture(triangle + " - 314800N1311600E - 315000N1311000E");
  expect(notamPlace(repeat).areas).toHaveLength(1);
  const position = fixture("OBST LGT U/S\nPSN: 315000N1311000E ELEV: 381FT AMSL\n(SAMPLE-SHI)");
  expect([...notamTextGeometries(position.text)]).not.toContain("unsupported");
  expect(notamPlace(position).areas).toHaveLength(0);
  expect(notamPlace(position).points).toHaveLength(1);
});

test("uncertain areas expose explicit valid reference points without inventing a shape", () => {
  const notice = fixture("RELEASING POINT:\n A.315000N1311000E\n B.315100N1312000E\n C.315100N1312000N\n 315000N1311000E\nEXC CTR");
  const place = notamReferencePlace(notice.text);
  expect(place.areas).toEqual([]);
  expect(place.lines).toEqual([]);
  expect(place.points.map(p => p.original).sort()).toEqual(["315000N1311000E", "315100N1312000E"]);
  expect(notamReferencePlace("PSN: 315000N1311000").points).toEqual([]);
  expect(notamReferencePlace("PSN: 319999N1311000E").points).toEqual([]);
});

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
  expect(explainNotam(fixture("SPOT 91 CLSD\nRMK: CLOSURE APPLIES TO CODE E ACFT ONLY"))).toBeNull();
  const replaced = fixture("SPOT 91 CLSD");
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
  expect(shape.points).toHaveLength(0);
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
    const reference = notamPlace(fixture(text));
    expect(reference.points.length + reference.lines.flatMap(line => line.coordinates).length).toBeGreaterThanOrEqual(2);
  }
  const mention = notamPlace(fixture("OBS NR 3150N13110E"));
  expect(mention.points).toHaveLength(1);
  expect(notamPlace(fixture("AD CLSD"))).toEqual({ areas: [], lines: [], points: [] });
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

function testKml(input: string | NotamCandidate, stale = false): string {
  const profile = { project_name: "plan", departure_time: "2026-12-02T01:00:00Z", segments: [], markers: [] } as unknown as VerticalProfile;
  const notice = typeof input === "string" ? fixture(input) : input;
  const items = [{ notice, place: notamPlace(notice), retrieved: "2026-12-02T01:00:00Z",
    expires: "2026-12-02T01:15:00Z", partial: true }];
  return new TextDecoder().decode(exportVerticalProfileKml(profile, stale, items).content);
}

test("KML emits the explicit polygon without duplicating its vertices as pins or changing stale export", () => {
  const kml = testKml(triangle);
  expect(kml).toContain('<Folder id="notam">');
  expect(kml).toContain("<Polygon>");
  expect(kml).not.toContain("<Point>");
  expect(kml).toContain("<coordinates>131.16666666666666,31.833333333333332,0 ");
  expect(kml).toContain("部分取得");
  expect(kml.split(triangle)).toHaveLength(2);
  expect(testKml(triangle, true)).not.toContain('id="notam"');
});


test("a following excluded boundary is display-only and a dateline ring closes once", () => {
  const text = triangle + "\nEXCEPT THE FOLLOWING AREA:\n" + triangle;
  expect([...notamTextGeometries(text)].some(g => g !== "unsupported" && g.kind === "polygon")).toBe(false);
  expect(notamPlace(fixture(text)).areas).toHaveLength(1);
  const [shape] = notamTextGeometries("AREA BOUNDED BY FLW POINTS 1000N18000E - 1100N17900E - 1200N18000E - 1000N18000W");
  if (shape === "unsupported" || shape?.kind !== "polygon") throw new Error("expected polygon");
  const ring = shape.rings;
  expect(ring[0]).toHaveLength(4);
  expect(ring[0]?.at(-1)).toEqual(ring[0]?.[0]);
});

test("feed points and lines are available for map and KML without Item E coordinates", () => {
  const notice = fixture("Synthetic");
  notice.location = { kind: "geographic", geometries: [
    { kind: "point", at: [31, 130], radiusM: 0 },
    { kind: "line", coordinates: [[31, 130], [31, 131]] },
  ] };
  const place = notamPlace(notice);
  expect(place.points).toEqual([{ at: [31, 130] }]);
  expect(place.lines[0]).toEqual({ source: "aixm", coordinates: [[31, 130], [31, 131]] });
  const kml = testKml(notice);
  expect(kml).toContain("<Point>");
  expect(kml).toContain("<LineString>");
  expect(kml).not.toContain("text-coordinate");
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

test("backtracking boundary is a line and a valid coordinate block before metadata stays a polygon", () => {
  const heading = "UNMANNED ACFT:\nAREA: BOUNDED BY FLW POINTS\n";
  const backtracking = "315806N1310906E - 315806N1310902E - 315805N1310858E - 315806N1310858E"
    + " - 315806N1310901E - 315806N1310906E";
  const tail = "\n(TEST-SHI IN TEST-KEN)\nWT: 1KG";
  const line = notamPlace(fixture(heading + backtracking + tail));
  expect(line.lines[0]?.coordinates).toHaveLength(6);
  expect(line.areas).toHaveLength(0);
  expect(line.points).toHaveLength(0);
  const kml = testKml(heading + backtracking + tail);
  expect(kml).toContain("<LineString>");
  expect(kml).not.toMatch(/<Polygon>|<Point>/);
  const polygon = notamPlace(fixture(heading + "315700N1310906E - 315800N1310902E - 315805N1310758E" + tail));
  expect(polygon.areas).toHaveLength(1);
  expect(polygon.lines).toHaveLength(0);
});

test("numbered AREA clauses create independent stated-radius circles", () => {
  const text = "UNMANNED ACFT:\n(1)AREA: RADIUS 310M CENTER 315845N1310919E"
    + "\n(2)AREA: RADIUS 120M CENTER 315918N1310856E\n(TEST-SHI)\nWT: 1KG\nCONTACT INFORMATION: NOT AVBL";
  const shape = notamPlace(fixture(text));
  expect(shape.areas.map(a => a.source)).toEqual(["text", "text"]);
  expect(shape.points).toHaveLength(0);
  expect(testKml(text).match(/<Polygon>/g)).toHaveLength(2);
  const distanceM = (a: number, b: number) => (b - a) * 110_900;
  expect(distanceM(31 + 58 / 60 + 45 / 3600, shape.areas[0]!.rings[0]![0]![0])).toBeCloseTo(310, 0);
  expect(distanceM(31 + 59 / 60 + 18 / 3600, shape.areas[1]!.rings[0]![0]![0])).toBeCloseTo(120, 0);
});

test("unsupported circle continuation leaves its center as a point but preserves an independent valid sibling", () => {
  const place = notamPlace(fixture("UNMANNED ACFT:\n(1)AREA: RADIUS 310M CENTER 315845N1310919E"
    + "\nNORTH OF A RIVER\n(2)AREA: RADIUS 120M CENTER 315918N1310856E"));
  expect(place.areas.map(area => area.source)).toEqual(["text"]);
  expect(place.points.map(point => point.original)).toEqual(["315845N1310919E"]);
});

test("an exclusion that mentions a locality is not metadata, even if two clauses share a center", () => {
  const place = notamPlace(fixture("UNMANNED ACFT:\n(1)AREA: RADIUS 310M CENTER 315845N1310919E"
    + "\n(EXCEPT TEST-SHI)\n(2)AREA: RADIUS 120M CENTER 315845N1310919E"));
  expect(place.areas.map(area => area.source)).toEqual(["text"]);
  expect(place.points.map(point => point.original)).toEqual(["315845N1310919E"]);
});

test("an official circle does not duplicate the same text circle or suppress a second text circle", () => {
  const notice = fixture("UNMANNED ACFT:\n(1)AREA: RADIUS 310M CENTER 315845N1310919E"
    + "\n(2)AREA: RADIUS 120M CENTER 315918N1310856E");
  notice.location = { kind: "geographic", geometries: [{ kind: "point", radiusM: 310,
    at: [31 + 58 / 60 + 45 / 3600, 131 + 9 / 60 + 19 / 3600] }] };
  const place = notamPlace(notice);
  expect(place.areas.map(area => area.source)).toEqual(["aixm", "text"]);
  expect(place.points).toHaveLength(0);
});

test("standalone and AIRSPACE radius clauses convert nautical miles without leaving point markers", () => {
  for (const prefix of ["", "AIRSPACE: "]) {
    const shape = notamPlace(fixture(prefix + "RADIUS 4NM CENTER 345000N1361000E\n(US NAVY FACILITY IN TEST)"));
    expect(shape.points).toHaveLength(0);
    expect(shape.areas).toHaveLength(1);
    expect((shape.areas[0]!.rings[0]![0]![0] - (34 + 50 / 60)) * 110_940).toBeCloseTo(7408, -1);
  }
});

test("numbered flight areas and multiple bounded areas stay separate despite multiline positions and metadata", () => {
  const first = "345000N1361000E - 345100N1361200E -\n 344900N1361200E - 345000N1361000E";
  const second = "344500N1361500E - 344600N1361700E - 344400N1361700E - 344500N1361500E";
  const numbered = `1.FLT AREA : BOUNDED BY FLW POINTS\n${first}\n(APRX QTE/066DEG 3.6NM FM RJXX ARP)\n2.NUMBER: 15\n3.WX COND: VMC ONLY`;
  expect(notamPlace(fixture(numbered)).areas).toHaveLength(1);
  expect(notamPlace(fixture(numbered)).points).toHaveLength(0);
  const both = `(1)AREA: BOUNDED BY FLW POINTS\n${first}\n(2)AREA: BOUNDED BY FLW POINTS\n${second}`;
  const shape = notamPlace(fixture(both));
  expect(shape.areas.map(area => area.rings[0]?.length)).toEqual([4, 4]);
  expect(shape.points).toHaveLength(0);
  expect(testKml(both).match(/<Polygon>/g)).toHaveLength(2);
});

test("a line band keeps its per-side width, flat endpoints and each independent center circle", () => {
  const text = "(1)AREA: 362M EITHER SIDE OF A LINE 340000N1360000E - 340600N1360000E -\n"
    + "340700N1360600E\n(2)AREA: RADIUS 270M CENTER THE FLW POINTS\n"
    + "340000N1360100E 340100N1360200E\n340200N1360300E";
  const shape = notamPlace(fixture(text));
  expect(shape.points).toHaveLength(0);
  expect(shape.lines).toHaveLength(0);
  expect(shape.areas).toHaveLength(4);
  const band = shape.areas[0]!;
  expect(band.union).toBe(true);
  expect(band.rings).toHaveLength(3);
  const rightStart = band.rings[0]![0]!;
  expect(rightStart[0]).toBeCloseTo(34, 6);
  expect((rightStart[1] - 136) * 92_380).toBeCloseTo(362, 0);
  expect(testKml(text).match(/<Polygon>/g)).toHaveLength(6);
});

test("wrapped boundaries still work and a wrapped excluded radius never becomes a separate circle", () => {
  const wrapped = triangle.replace("AREA ", "AREA\n");
  expect(notamPlace(fixture(wrapped)).areas).toHaveLength(1);
  for (const circle of ["RADIUS 1NM CENTER 315000N1311500E", "AREA: RADIUS 1NM CENTER 315000N1311500E"]) {
    expect(notamPlace(fixture(wrapped + "\nEXCEPT\n" + circle)).areas).toHaveLength(0);
    expect(notamPlace(fixture(circle + "\nEXCEPT\n" + wrapped)).areas).toHaveLength(0);
    expect(notamPlace(fixture(wrapped + "\nEXC.\n" + circle)).areas).toHaveLength(0);
  }
});

test("generated footprints respect the vertex limit across numbered clauses", () => {
  const centers = Array.from({ length: 64 }, (_, i) => `${340000 + Math.floor(i / 2)}N136${i % 2 ? "1000" : "1100"}E`).join(" ");
  const shape = notamPlace(fixture(`(1)AREA: RADIUS 270M CENTER THE FLW POINTS ${centers}\n(2)AREA: RADIUS 270M CENTER THE FLW POINTS ${centers}`));
  expect(shape.areas).toHaveLength(64);
  expect(shape.points).toHaveLength(64);
});

test("a short straight band has no disk bulge behind its first fix", () => {
  const shape = notamPlace(fixture("AREA: 362M EITHER SIDE OF A LINE 340000N1360000E - 340001N1360000E - 340005N1360000E"));
  expect(shape.areas[0]?.rings).toHaveLength(2);
  expect(Math.min(...shape.areas[0]!.rings.flat().map(([lat]) => lat))).toBeCloseTo(34, 6);
  const kml = testKml("AREA: 362M EITHER SIDE OF A LINE 340000N1360000E - 340001N1360000E - 340005N1360000E");
  expect(kml).toMatch(/<Style id="notamBand">.*?<outline>0<\/outline>/);
  expect(kml).toContain("<styleUrl>#notamBand</styleUrl>");
});


test("numbered flight areas remain separate, and supported English headings omit the body", () => {
  const heading = "MAX 10 HOT-AIR BALLOONS";
  const raw = [
    heading + ":", "1.EXP FLT AREA: BOUNDED BY FLW POINTS",
    "(1)315000N1311000E - 315100N1312000E - 314800N1311600E - 315000N1311000E",
    "SFC/4500FT AMSL",
    "(2)320000N1311000E - 320100N1312000E - 315800N1311600E - 320000N1311000E",
    "SFC/2500FT AMSL", "2.WX COND: VMC ONLY",
  ].join("\n");
  expect(notamShortEnglishHeading(fixture(raw))).toBe(heading);
  expect(notamPlace(fixture(raw))).toMatchObject({ points: [], lines: [] });
  expect(notamPlace(fixture(raw)).areas).toHaveLength(2);
  expect([...notamTextGeometries(raw)].filter(g => g !== "unsupported" && g.kind === "polygon")).toHaveLength(2);
  expect(notamPlace(fixture(raw.replace("(2)", "(3)"))).areas).toHaveLength(0);
  const distant = assessNotamRoute([[35, 138], [35, 139]]);
  for (const extra of ["HLDG AREA: SEE AIP SUP", "AREA: RADIUS 20NM CENTER 3510N13830E"]) {
    const extended = raw + "\n" + extra;
    expect(distant(fixture(extended), notamTextGeometries(extended)).kind).not.toBe("outside-corridor");
  }
  const singular = fixture("MAX 40 HOT-AIR BALLOON: FLT AREA: NR1 (AROUND SOME CITY)\nALT: SEE AIP");
  expect(notamShortEnglishHeading(singular)).toBe("MAX 40 HOT-AIR BALLOON");
  expect(notamPlace(singular).areas).toHaveLength(0);
  expect(notamShortEnglishHeading(fixture("MAX 40 HOT-AIR BALLOON: NOT AUTHORIZED"))).toBeNull();
  const spot = "SPOT 6 CLSD\nRMK: (1)REF AIP SUP 211/25 ITEM APRON:A\n(2)THE EXACT TIME OF NEXT PERIOD WILL BE NOTIFIED BY FURTHER NOTAM";
  expect(notamShortEnglishHeading(fixture(spot))).toBe("SPOT 6 CLSD");
  expect(notamPlace(fixture(spot)).areas).toHaveLength(0);
  expect(notamShortEnglishHeading(fixture(spot + "\nEXC PPR"))).toBeNull();
});

test("a numbered map area can reuse the unique hemisphere of a shared vertex without screening it out", () => {
  const body = [
    "MAX 2 HOT-AIR BALLOONS:", "FLT AREA: BOUNDED BY FLW POINTS",
    "(1)340000N1380000E - 340100N1380000E - 340100N1380100E - 340000N1380000E",
    "(2)340100N1380100N - 340200N1380100E - 340200N1380200E - 340100N1380100N",
    "FLT ALT: (1)SFC/2000FT AMSL", "(2)SFC/3000FT AMSL", "FLT TIME: HJ",
  ].join("\n");
  const display = notamReferencePlace(body);
  expect(display.areas).toHaveLength(2);
  expect(display.areas.map(area => Boolean(area.inferred))).toEqual([false, true]);
  expect(display.points).toEqual([]);
  expect(notamReferencePlace(body.replace(/1380100N/g, "1380101N")).areas).toEqual([]);
  expect(notamReferencePlace(body + "\nEXC AREA OUTSIDE ZONE").areas).toEqual([]);
  expect(assessNotamRoute([[31,130],[31,131]])(fixture(body), notamTextGeometries(body))).toEqual({
    kind: "manual-review", reason: "unsupported",
  });
});

test("published APP bounds exclude only verified frequency, complete area, and unrelated endpoints", () => {
  const area = (lat: number) => ({
    type: "Feature" as const, properties: { label: "Utsunomiya" },
    geometry: { type: "Polygon" as const, coordinates: [[[139.8,lat],[139.9,lat],[139.9,lat+0.05],[139.8,lat+0.05],[139.8,lat]]] },
  });
  const data = (parts: number): AipAirspace => ({ layers: [
    { id: "Approach_control_area_MIL", data: { type:"FeatureCollection", features:[area(36.5),area(36.6)].slice(0,parts) } },
  ] });
  const notice = { ...fixture("UTSUNOMIYA APCH(362.3MHZ) U/S DUE TO MAINT"),
    source:{ header:"X", q:"RJJJ/QCAAS/IV/B/AE/000/999/3631N13952E005", a:"RJTU" } };
  const route = [[31,130],[31,131]] as const;
  expect(isOutsidePublishedApproach(notice, route, ["RJFM","RJFS"], data(2))).toBe(true);
  expect(isOutsidePublishedApproach(notice, [[36.62,139.7],[36.62,140]], ["RJFM","RJFS"], data(2))).toBe(false);
  expect(isOutsidePublishedApproach(notice, route, ["RJFM","RJTU"], data(2))).toBe(false);
  expect(isOutsidePublishedApproach(notice, route, ["RJFM",undefined], data(2))).toBe(false);
  expect(isOutsidePublishedApproach(notice, route, ["RJFM","RJFS"], data(1))).toBe(false);
  expect(isOutsidePublishedApproach({ ...notice,text:notice.text.replace("362.3","362.4") }, route,
    ["RJFM","RJFS"], data(2))).toBe(false);
});

test("obstacle preview closes a boundary only at the exact matching vertex", () => {
  const body = [
    "TREES EXIST ABV APCH SFC FOR RWY 07 AND TRANSITIONAL SFC FOR RWY",
    "07/25", "PSN: BOUNDED BY FLW POINTS",
    "340000N1380000E - 340100N1380000E - 340100N1380100E - 340000N1380000",
    "(377M TO 1168M BFR RWY 07 THR AND", "279M RIGHT TO 296M LEFT EXTENDED RCL)",
  ].join("\n");
  const preview = notamReferencePlace(body);
  expect(preview.areas).toHaveLength(1);
  expect(preview.areas[0]!.inferred).toBe(true);
  expect(preview.points).toEqual([]);
  expect(notamReferencePlace(body.replace(/1380000\n/, "1380001\n")).areas).toEqual([]);
  expect(assessNotamRoute([[31,130],[31,131]])(fixture(body), notamTextGeometries(body)).kind).toBe("manual-review");
});

test("only a named airport's GCA outage is out of scope for unrelated endpoints", () => {
  const n = { ...fixture("SAMPLE GCA FREQ 335.8MHZ U/S DUE TO TROUBLE"),
    source: { header: "X", a: "RJTC", q: "RJJJ/QCAAS/IV/B/AE/000/999/3543N13924E005" } };
  expect(isUnusedAirportGca(n, ["RJFM","RJFS"])).toBe(true);
  for (const q of ["RJJJ/QCAAS/IV/B/AE", n.source.q.replace("RJJJ", "INVALID"),
    ...["3560N13924E005", "9001N13924E005", "3543N18001E005", "3543N13960E005"]
      .map(value => n.source.q.replace("3543N13924E005", value))]) {
    expect(isUnusedAirportGca({ ...n, source: { ...n.source, q } }, ["RJFM", "RJFS"])).toBe(false);
  }
  expect(isUnusedAirportGca(n, ["RJFM","RJTC"])).toBe(false);
  expect(isUnusedAirportGca(n, ["RJFM",undefined])).toBe(false);
  expect(isUnusedAirportGca({ ...n, text: n.text.replace("GCA", "APP") }, ["RJFM","RJFS"])).toBe(false);
  expect(isUnusedAirportGca({ ...n, text: n.text.replace("GCA", "APP AND GCA") }, ["RJFM","RJFS"])).toBe(false);
  expect(isUnusedAirportGca({ ...n, text: n.text + "\nALSO ATS ROUTE SERVICES U/S" }, ["RJFM","RJFS"])).toBe(false);
});

test("distance rules use closest leg, preserve selected navigation facilities and honor wider bounds", () => {
  const testRoute = [[31,130],[31,131]] as const;
  const endpoints = ["RJFM","RJFS"];
  const radar = { ...fixture("RADAR SER NOT PROVIDED\nDUE TO AP-SURVEILLANCE RADAR TROUBLE"),
    source: { header:"X", a:"RJTE", q:"RJJJ/QCTAS/I/B/AE/000/999/3459N13950E005" } };
  const vor = { ...fixture("SENDAI VOR/DME/SDE ON TEST, DO NOT USE DUE TO MAINT,FLTCK\nRMK: (1)FALSE INDICATIONS POSSIBLE\n(2)SEE AIP SUP 173/26"),
    source: { header:"X", a:"RJSS", q:"RJJJ/QNMCT/IV/BO/AE/000/999/3808N14055E025" } };
  const point = (source_attributes: object, lon:number, lat:number) => ({ type:"Feature" as const,
    properties:{ source_attributes }, geometry:{type:"Point" as const,coordinates:[lon,lat]} });
  const facilities:AipAirspace={layers:[],facilityLayers:[
    { id:"RADIO_NAVIGATION_AIDS",data:{type:"FeatureCollection",features:[point({ID:"SDE",NAME:"SENDAI",TYPE:"VOR/DME(Compulsory)"},140.921483,38.138572)]} },
    { id:"AERODROME_REFERENCE_POINT",data:{type:"FeatureCollection",features:[point({ICAO_ID:"RJTE"},139.831944,34.9875)]} },
  ]};
  expect(isDistantNotamFacility(radar,testRoute,endpoints,facilities,[])).toBe(true);
  // The published point is about 6 NM from this 5 NM Q circle's centre.
  expect(isDistantNotamFacility({ ...radar, source: { ...radar.source, q: radar.source.q.replace("3459N", "3453N") } },
    testRoute, endpoints, facilities, [])).toBe(false);
  expect(isDistantNotamFacility(vor,testRoute,endpoints,facilities,[])).toBe(true);
  expect(isDistantNotamFacility(vor,testRoute,endpoints,facilities,["SDE R-270"])).toBe(false);
  expect(isDistantNotamFacility(vor,testRoute,endpoints,facilities,undefined)).toBe(false);
  expect(isDistantNotamFacility(vor,testRoute,["RJFM","RJSS"],facilities,[])).toBe(false);
  expect(isDistantNotamFacility(radar,[[34.99,138],[34.99,142]],endpoints,facilities,[])).toBe(false);
  expect(isDistantNotamFacility(radar,[[34.29,139.80],[34.29,139.86]],endpoints,facilities,[])).toBe(false);
  expect(isDistantNotamFacility(radar,[[34.03,139.80],[34.03,139.86]],endpoints,facilities,[])).toBe(true);
  expect(isDistantNotamFacility(vor,[[36.60,140.8],[36.60,141]],endpoints,facilities,[])).toBe(false);
  expect(isDistantNotamFacility(vor,[[36.30,140.8],[36.30,141]],endpoints,facilities,[])).toBe(true);
  expect(isDistantNotamFacility({...vor,source:{...vor.source,q:vor.source.q.replace(/025$/,"130")}},
    [[36.30,140.8],[36.30,141]],endpoints,facilities,[])).toBe(false);
  expect(isDistantNotamFacility({...radar,text:"RADAR SER NOT PROVIDED FOR ALL ROUTES"},
    testRoute,endpoints,facilities,[])).toBe(false);
  expect(isDistantNotamFacility(radar,testRoute,endpoints,null,[])).toBe(false);
});

test("incomplete PSN boundaries and extra area clauses cannot establish exclusion", () => {
  const far = assessNotamRoute([[31, 130], [31, 131]]);
  const psn = "PSN: BOUNDED BY FLW POINTS 340000N1380000E - 340100N1380000E";
  const circle = "AREA: WI A RADIUS OF 1NM OF 340000N1380000E";
  const release = "BALLOON:\nRELEASING POINT:\nA.340000N1380000E\nC.340100N1380000E\n";
  for (const body of [psn, psn + " - 340100N1380100E",
    circle + "\nHGT: 25FT; ALSO AREA WITHIN 20NM OF RJFM ARP", release + circle]) {
    expect.soft(far(fixture(body), notamTextGeometries(body)).kind, body).toBe("manual-review");
  }
  expect(notamPlace(fixture(psn)).lines[0]?.coordinates).toHaveLength(2);
  const complete = release.replace("C.", "B.") + circle;
  expect(far(fixture(complete), notamTextGeometries(complete)).kind).toBe("outside-corridor");
  expect(isUnrelatedAerodromeNotice({ ...fixture("AREA: SEE AIP SUP"),
    source: { header: "X", a: "RJAA", q: "RJJJ/QMXLC/IV/M/A/000/999/3546N14023E005" } },
    ["RJFM", "RJFS"])).toBe(false);
});

test("equipment outage conditions survive heading shortening", () => {
  expect(notamShortEnglishHeading(fixture("FLW LGT U/S DUE TO MAINT UNTIL SUNSET"))).toBeNull();
  expect(notamShortEnglishHeading(fixture("PALS FOR RWY 16L U/S UNTIL 0300"))).toBeNull();
});

test("folded outage headings include time conditions on continuation lines", () => {
  for (const [text, expected] of [
    ["PALS FOR RWY 16L U/S\nUNTIL 0300", "PALS FOR RWY 16L U/S UNTIL 0300"],
    ["FLW LGT U/S\nDUE TO MAINT\nRMK: REF AIP SUP 1234/26", "FLW LGT U/S"],
    ["FLW LGT U/S\nRMK: TEL 03-1234-5678", "FLW LGT U/S"],
    ["FLW LGT U/S\nRMK: REF AIP SUP 1234/2026", "FLW LGT U/S"],
    ["FLW LGT U/S\n0100-0300", "FLW LGT U/S 0100-0300"],
    ["FLW LGT U/S\r\nFM 0100 TO 0300", "FLW LGT U/S FM 0100 TO 0300"],
    ["PALS FOR RWY 16L U/S DUE TO WX\nUNTIL SUNSET", "PALS FOR RWY 16L U/S DUE TO WX UNTIL SUNSET"],
    ["PALS FOR RWY 16L U/S\nDUE TO MAINT\nUNTIL 0300\nRMK: REF AIP SUP 1/26",
      "PALS FOR RWY 16L U/S DUE TO MAINT UNTIL 0300"],
  ] as const) {
    expect.soft(notamShortEnglishHeading(fixture(text))).toBe(expected);
  }
});
