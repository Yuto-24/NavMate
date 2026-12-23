import { isHighFlightLevelOnly, notamReviewCategory, isDistantQNotice, isDistantNotamFacility, isOutsidePublishedApproach, isUnusedAirportGca } from "../src/notamFacility";
import type { AipAirspace } from "../src/aipAirspace";
import { expect, test } from "@playwright/test";
import { explainNotam, isUnrelatedAerodromeNotice, notamBulletinKey, notamCircleExclusionEnvelope, notamMapPlace, notamReferencePlace, notamShortEnglishHeading, notamTextGeometries, notamDisplayValidity, notamPlace, outsideAirportTimes } from "../src/notamPresentation";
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
  for (const label of ["FLT ALT: (1)", "2.FLT ALT:\n"]) {
    const split = text.replace(/FLT ALT:[\s\S]*?CHARACTERISTICS:/,
      label + "AT OR BLW 500FT AMSL(WEST SIDE OF BLW BDRY LINE)\n" +
      "(2)AT OR BLW 2000FT AMSL(EAST SIDE OF BLW BDRY LINE)\n" +
      "BDRY LINE: A LINE CONNECTING 430300N1431000E 425240N1431640E\nCHARACTERISTICS:");
    expect([...notamTextGeometries(split)]).not.toContain("unsupported");
    expect([...notamTextGeometries(split.replace("EAST SIDE", "WEST SIDE"))]).toContain("unsupported");
    expect([...notamTextGeometries(split.replace("1640E\nCHARACTERISTICS", "1640\nCHARACTERISTICS"))]).toContain("unsupported");
  }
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

test("NOTAM distance altitude reference polygon", () => {
  const body = [
    "MAX 6 HOT-AIR BALLOONS:", "EXP FLT AREA  : BOUNDED BY FLW POINTS",
    "354000N1390000E - 351500N1390000E - 350900N1391000E -",
    "350900N1395000E - 354000N1395000E - 354000N1390000E",
    "(SAMPLE-SHI,", "TEST-GUN IN SAMPLE)", "(APRX QTE/150DEG 0.5NM FM RJXX ARP)",
    "CHARACTERISTICS: DIAMETER/20M HGT/25M (TEAR DROP TYPE)",
    "                 TOTAL-WT/850KG COLOR/VARIOUS", "WX COND : VMC ONLY", "FLT TIME : HJ",
    "FLT ALT :(1)WI A RADIUS OF 8NM OF RJXX ARP",
    "            SR/2200 AT OR BLW 2500FT AMSL",
    "         (2)WI A RADIUS OF BTN 8NM AND 12NM OF RJXX ARP",
    "            SR/2200 AT OR BLW 4000FT AMSL",
    "            2200/SS AT OR BLW 1500FT AMSL",
    "         (3)OTHER AREA",
    "            AT OR BLW 5500FT AMSL",
  ].join("\n");
  const expected = notamReferencePlace(body.split("FLT ALT")[0]!);
  expect(expected.areas).toHaveLength(1);
  expect(expected.areas[0]!.rings[0]).toHaveLength(6);
  expect(notamReferencePlace(body)).toEqual(expected);
  expect(notamReferencePlace(body.replace("SR/2200 AT", "SR/2200\nAT"))).toEqual(expected);
  expect(notamReferencePlace(body.replace(/\(2\)WI[^]*\(3\)/, "(2)"))).toEqual(expected);
  expect(notamPlace(fixture(body)).areas).toEqual([]);
  expect([...notamTextGeometries(body)]).toContain("unsupported");
  for (const invalid of [
    body.replace("12NM OF RJXX", "12NM OF RJYY"), body.replace("BTN 8NM", "BTN 9NM"),
    body.replace("12NM", "7NM"), body.replace("(3)OTHER AREA", "(3)EXC CTR"),
    body.replace("354000N1390000E\n(", "354100N1390000E\n("),
    body.split("(3)")[0]!, body + "\nEXC RADIUS 1NM CENTER 3520N13930E",
  ]) expect(notamReferencePlace(invalid).areas).toEqual([]);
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
  expect(assessNotamRoute([[31,130],[31,131]])(fixture(body), notamTextGeometries(body)).kind).toBe("outside-corridor");
  expect(testKml(body)).toContain("<Polygon>");
});

test("polygon closing longitude hemisphere completion across types, route filter and KML", () => {
  const ring = "340000N1380000E - 342000N1380000E - 342000N1383000E - 340000N1383000E - 340000N1380000";
  const inside = assessNotamRoute([[34.15, 138.2], [34.15, 138.3]]);
  const far = assessNotamRoute([[31, 130], [31, 131]]);
  for (const header of ["CRANE EXIST ABV APCH SFC FOR RWY 07\nPSN", "UNMANNED ACFT:\nAREA",
    "GLIDER FLT:\nFLT AREA", "AIRSPACE", "MAX 5 HOT-AIR BALLOONS:\nEXP FLT AREA"]) {
    const body = header + ": BOUNDED BY FLW POINTS\n" + ring + "\nNUMBER: 1";
    const n = fixture(body);
    const place = notamPlace(n);
    expect(place).toMatchObject({ areas: [{ inferred: true, rings: [[
      [34, 138], [34 + 20/60, 138], [34 + 20/60, 138.5], [34, 138.5], [34, 138],
    ]] }], points: [], lines: [] });
    expect(notamReferencePlace(body)).toEqual(place);
    expect(inside(n, notamTextGeometries(body)).kind).toBe("in-corridor");
    expect(far(n, notamTextGeometries(body)).kind).toBe("outside-corridor");
    const kml = testKml(body);
    expect(kml).toContain(body);
    expect(kml).toContain("<Polygon>");
    expect(kml).toContain("補完区域（参考）");
    expect(kml).not.toContain("<Point>");
    expect(testKml(body, true)).not.toContain("<Polygon>");
  }
  const body = "AREA: BOUNDED BY FOLLOWING POINTS\n" + ring;
  const annotated = body + "\nATC WILL NOT CLEAR NON-PARTICIPATING IFR FLT THRU THIS AREA.\nRMK: MISSION NAME TEST";
  expect(notamPlace(fixture(annotated))).toEqual(notamPlace(fixture(body)));
  expect(far(fixture(annotated), notamTextGeometries(annotated)).kind).toBe("outside-corridor");
  expect(testKml(annotated)).toContain("<Polygon>");
  expect(notamPlace(fixture(annotated + "\nEXC SAMPLE CTR")).areas).toEqual([]);
  expect(notamPlace(fixture(body.replace(/E -/g, "W -"))).areas[0]?.rings[0]?.at(-1)).toEqual([34, -138]);
  for (const invalid of [body + "1", body.replace(/N1380000$/, "S1380000"), body.replace("342000N", "346000N"),
    body.replace("342000N1380000E", "342000N1380000"), body + "\nEXC SAMPLE CTR", body + "\nAREA: SEE SUP",
    body + "\nPSN: 351000N1390000E", body + "\nUNKNOWN", "TOKYO DATUM\n" + body, "RADIUS 2NM CENTER 351000N1390000E\n" + body,
    body + "\n" + body, body.replace("342000N1380000E", "340000N1380000E")]) {
    expect(notamPlace(fixture(invalid)).areas).toHaveLength(0);
    expect(notamReferencePlace(invalid).areas).toHaveLength(0);
    expect(far(fixture(invalid), notamTextGeometries(invalid)).kind).toBe("manual-review");
    expect(testKml(invalid)).not.toContain("<Polygon>");
  }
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

test("contact details and flight metadata preserve a complete area but not an unknown continuation", () => {
  const boundary = triangle + " - 315000N1311000E";
  const distant = assessNotamRoute([[35, 138], [35, 139]]);
  const check = (body: string) => distant(fixture(body), notamTextGeometries(body)).kind;
  for (const note of ["(THE-HIGH-SEAS)", "(OVER RJFM)\nUSING ACFT: 1H2\nTIME: 0100/SS",
    "2.USING ACFT: EA-100L,EA-100S\n3.TIME: 0900/SS", "RMK: (1)THIS AREA IS INCLUDED IN AB12-3"]) {
    expect(check(boundary + "\n" + note)).toBe("outside-corridor");
    expect(check(boundary + "\n" + note + " EXC AREA")).not.toBe("outside-corridor");
  }
  for (const contact of ["000-0000-0000", "0000-00-0000 (EXTENSION 123)", "00-0000-0000, 000-000-0000"]) {
    const body = boundary + "\nWT: 500G\nNUMBER: MAX 5\nFLT TIME: SR/1200\nCONTACT INFORMATION: " + contact;
    expect(check(body)).toBe("outside-corridor");
    for (const extra of [" AREA: SEE SUP", " 3500N13830E", "\nHLDG AREA: SEE SUP", "\nUNKNOWN"]) {
      expect(check(body + extra)).not.toBe("outside-corridor");
    }
  }
});

test("numbered boundaries accept wrapped physical attributes without swallowing other areas", () => {
  const body = [
    "FLT AREA: BOUNDED BY FLW POINTS",
    "(1)315000N1311000E - 315100N1312000E - 314800N1311600E - 315000N1311000E",
    "SFC/1000FT AMSL",
    "(2)320000N1311000E - 320100N1312000E - 315800N1311600E - 320000N1311000E",
    "SFC/2000FT AMSL",
  ].join("\n");
  for (const details of [
    "CHARACTERISTICS(MAX): DIAMETER/MAX 15M HGT/MAX 20M TOTAL-WT/MAX 420KG SHAPE/SPHERICAL",
    "5.CHARACTERISTICS: DIAMETER/15M WT/450KG SHAPE/TEAR DROP\nCOLOR/VARIOUS",
    "CHARACTERISTICS: DIAMETER/APRX 10M HGT/APRX 5M\nTOTAL-WT/APRX 100KG COLOR/VARIOUS SHAPE/TEAR DROP OR PUMPKIN",
    "CHARACTERISTICS: DIAMETER/12M SHAPE/TEAR-DROP TYPE COLOR/VARIOUS",
  ]) {
    const text = body + "\n" + details;
    expect(notamPlace(fixture(text)).areas).toHaveLength(2);
    const distant = assessNotamRoute([[35, 138], [35, 139]]);
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("outside-corridor");
    for (const extra of [" EXC AREA", "\n(3)SEE SUP", " RADIUS 20NM CENTER 3500N13830E"]) {
      const extended = text + extra;
      expect(distant(fixture(extended), notamTextGeometries(extended)).kind).not.toBe("outside-corridor");
    }
  }
});

test("aircraft exceptions after numbered obstacle areas do not change their boundaries", () => {
  const body = [
    "HVY EQPT EXIST ABV APCH SFC FOR RWY 09",
    "PSN: (1)BOUNDED BY FLW POINT",
    "350000N1380000E - 350100N1380000E - 350100N1380100E - 350000N1380000E",
    "HGT: 100FT AMSL",
    "(2)BOUNDED BY FLW POINT",
    "351000N1380000E - 351100N1380000E - 351100N1380100E - 351000N1380000E",
    "HGT: 150FT AMSL",
    "RMK: (1)WX MNM, INSTRUMENT APCH PROC, SID,STAR NO CHANGE",
    "(2)EXC ACFT IN AIC 012/25 ITEM 4",
    "(3)EXC EMERG ACFT WITH PRIOR PERMISSION AT LEAST 2HR BFR",
  ].join("\n");
  const distant = assessNotamRoute([[31, 130], [31, 131]]);
  const nearby = assessNotamRoute([[35.17, 138], [35.17, 139]]);
  const notice = fixture(body);
  const place = notamPlace(notice);
  expect(place.areas).toHaveLength(2);
  expect(notamMapPlace(notice, place)).toEqual(place);
  expect(distant(fixture(body), notamTextGeometries(body)).kind).toBe("outside-corridor");
  expect(nearby(fixture(body), notamTextGeometries(body)).kind).toBe("in-corridor");
  for (const extra of [" EXC AREA", "\n(4)EXC AIRSPACE EAST OF 3600N13900E", "\n(4)EXC ACFT IN OTHER AREA"]) {
    const text = body + extra;
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("manual-review");
  }
});

test("numbered area and altitude blocks keep every ring and reject incomplete continuations", () => {
  const body = [
    "MAX 4 HOT AIR BALLOONS:", "1.FLT AREA/ALT : BOUNDED BY FLW POINTS",
    "(1)350000N1380000E - 350100N1380000E - 350100N1380100E - 350000N1380000E",
    " /AT OR BLW 3500FT AMSL",
    "(2)351000N1380000E - 351100N1380000E - 351100N1380100E - 351000N1380000E",
    " /AT OR BLW 1000FT AMSL",
    "3.CHARACTERISTICS : DIAMETER/10-17M SHAPE/TEAR-DROP TYPE",
    "TOTAL-WT/APRX 200-400KG COLOR/BLUE,WHITE",
  ].join("\n");
  const distant = assessNotamRoute([[31,130],[31,131]]);
  expect(notamPlace(fixture(body)).areas).toHaveLength(2);
  expect(distant(fixture(body), notamTextGeometries(body)).kind).toBe("outside-corridor");
  expect(assessNotamRoute([[35.17,138],[35.17,139]])(fixture(body), notamTextGeometries(body)).kind).toBe("in-corridor");
  for (const text of [body.replace("(2)", "(3)"), body.replace("1000FT", "UNKNOWN"), body + "\n(3)SEE SUP",
    body + " AREA EAST OF RIDGE", body.replace("BLUE,WHITE", "WHITE,AREA")]) {
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("manual-review");
  }
});

test("complete boundaries accept ATC and source notes without ignoring additional limits", () => {
  const area = triangle + " - 315000N1311000E";
  const atc = "ATC WILL NOT CLEAR NON-PARTICIPATING IFR FLT THRU THIS AREA.";
  const distant = assessNotamRoute([[35, 138], [35, 139]]);
  const near = assessNotamRoute([[31.83, 131.16], [31.83, 131.3]]);
  for (const note of [
    atc + "\nRMK: MISSION NAME : SAMPLE-NORTH",
    atc + "\nRMK: MISSION NAME EXAMPLE 123",
    "(TEST MANEUVERING AREA)\nACFT: H12 X 2\nRMK: SOURCE/JSDF-A(RJAA)",
    "2.ACFT : H12 X 1,H12B X 1\n3.WX COND : VMC ONLY AND FLT VIS AT OR ABV 5000M",
    "(TEAR DROP TYPE OR PUMPKIN TYPE)",
  ]) {
    const text = area + "\n" + note;
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("outside-corridor");
    expect(near(fixture(text), notamTextGeometries(text)).kind).toBe("in-corridor");
    expect(notamPlace(fixture(text)).areas).toHaveLength(1);
    for (const extra of [" EXC CTR", "\nOTHER AREA SEE SUP", "\nAREA: SEE CHART"]) {
      const extended = text + extra;
      expect(distant(fixture(extended), notamTextGeometries(extended)).kind).toBe("manual-review");
    }
  }
  const unclosed = triangle + "\n" + atc + "\nRMK: MISSION NAME TEST";
  expect(distant(fixture(unclosed), notamTextGeometries(unclosed)).kind).toBe("manual-review");
  for (const tail of ["RMK: MISSION NAME AREA 1", "RMK: MISSION NAME 3600N13900E",
    "RMK: MISSION NAME TEST RADIUS 10NM", "RMK: MISSION NAME TEST\nALONG COASTLINE"]) {
    const text = area + "\n" + atc + "\n" + tail;
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("manual-review");
  }
});

test("separate area and altitude labels preserve all numbered polygons", () => {
  const first = "350000N1380000E - 350100N1380000E - 350100N1380100E - 350000N1380000E";
  const second = "315000N1311000E - 315100N1312000E - 314800N1311600E - 315000N1311000E";
  const distant = assessNotamRoute([[36,139],[36,140]]);
  const near = assessNotamRoute([[31.83,131.16],[31.83,131.3]]);
  for (const body of [
    ["FLT AREA AND ALT:", "(1)AREA: BOUNDED BY FLW POINTS", first, "ALT: AT OR BLW 2000FT AMSL",
      "(2)AREA: BOUNDED BY FLW POINTS", second, "ALT: AT OR BLW 1000FT AMSL"],
    ["1.FLT AREA AND ALT:", "(1)BOUNDED BY FLW POINTS", first, "AT OR BLW 2000FT AMSL",
      "(2)BOUNDED BY FLW POINTS", second, "AT OR BLW 1000FT AMSL", "(AROUND LAKE SAMPLE IN TEST)"],
    ["FLT AREA: BOUNDED BY FLW POINTS", "(1)AREA 1 / ALT : 2000FT AMSL", first,
      "(2)AREA 2 / ALT : 1000FT AMSL", second],
  ]) {
    const text = body.join("\n");
    expect(notamPlace(fixture(text)).areas).toHaveLength(2);
    expect(near(fixture(text), notamTextGeometries(text)).kind).toBe("in-corridor");
    expect(distant(fixture(text), notamTextGeometries(text)).kind).toBe("outside-corridor");
    for (const broken of [text.replace("(2)", "(3)"), text.replace("1000FT", "UNKNOWN"),
      text + "\n(3)SEE SUP", text + "\nEXC EAST OF RIDGE"]) {
      expect(distant(fixture(broken), notamTextGeometries(broken)).kind).toBe("manual-review");
    }
  }
});

const flightBoundary = "FLT AREA: BOUNDED BY FLW POINTS\n341000N1381000E - 341100N1381000E - 341100N1381100E - 341000N1381000E";

test("map shows releasing points and explicit flight area without inference", () => {
  const release = "RELEASING POINT:\nA.340000N1380000E\nB.340100N1380100E\n";
  const band = "FLT AREA: 362M EITHER SIDE OF A LINE 3400N13800E - 3406N13800E - 3406N13806E";
  const notice = fixture(release + band);
  const map = notamMapPlace(notice, notamPlace(notice));
  expect(map.points).toHaveLength(2);
  expect(map.areas).toMatchObject([{ union: true }]);
  expect(map.areas).toEqual(notamPlace(fixture(band)).areas);
  expect(notamReferencePlace(release + band + "\nEXC SAMPLE CTR").areas).toEqual([]);
  for (const prefix of ["BALLOON:\n", ""]) {
    const place = notamReferencePlace(prefix + release + flightBoundary + "\nRMK: SEE SUP");
    expect(place.areas).toEqual(notamReferencePlace(flightBoundary).areas);
    expect(notamReferencePlace(prefix + release).areas).toEqual([]);
    expect(notamReferencePlace(prefix + release + "FLT AREA: SEE SUP").areas).toEqual([]);
    expect(place.points.map(point => point.original)).toEqual(["340000N1380000E", "340100N1380100E"]);
  }
});

test("map cuts clear exclusions and outlines ambiguous exclusions", () => {
  const area = "AREA: BOUNDED BY FLW POINTS\n3400N13800E - 3420N13800E - 3420N13830E - 3400N13830E - 3400N13800E";
  const hole = "BOUNDED BY FLW POINTS\n3405N13805E - 3410N13805E - 3410N13810E - 3405N13805E";
  const [a, b, c, d] = notamReferencePlace(area).areas[0]!.rings[0]!;
  const location: NotamCandidate["location"] = { kind: "geographic", geometries: [
    { kind: "polygon", rings: [[c!, b!, a!, d!, c!]] },
    { kind: "point", at: [36, 139], radiusM: 500 },
  ] };
  for (const mask of ["EXC RADIUS 1NM CENTER 3410N13815E", "EXCEPT THE FOLLOWING AREA:\nAREA: " + hole]) {
    const text = area + "\n" + mask;
    const view = notamReferencePlace(text);
    expect(view.areas).toHaveLength(1);
    expect(view.areas[0]?.rings).toHaveLength(2);
    expect(view.areas[0]?.outline).toBeFalsy();
    expect(testKml(text)).not.toContain("<innerBoundaryIs>");
    const notice = { ...fixture(text), location };
    const primary = notamPlace(notice);
    expect(notamMapPlace(notice, primary).areas).toEqual([primary.areas[1], ...view.areas]);
    expect(primary.areas.filter(a => a.source === "aixm")).toHaveLength(2);
  }
  for (const mask of ["EXC RADIUS 2NM CENTER NOT AVBL", "EXCLUDED: SAMPLE CTR",
    "EXC RADIUS 1NM CENTER 3410N13815E AND SAMPLE CTR", "EXC " + hole.slice(0, -1)]) {
    const view = notamReferencePlace(area + "\n" + mask);
    expect(view.areas).toMatchObject([{ outline: true }]);
    expect(view.points).toEqual([]);
    const notice = { ...fixture(area + "\n" + mask), location };
    expect(notamMapPlace(notice, notamPlace(notice)).areas).toMatchObject([{ source: "aixm" }, { outline: true }]);
  }
});

test("map shares geometry across categories without changing the export", () => {
  const paired = "RELEASING POINT:\n(1)340000N1380000E\n(2)340100N1380100E\n2.RELEASING TIME : 1500/1830\n3.EXP " + flightBoundary;
  for (const text of [paired, flightBoundary + "\nEXC SAMPLE CTR"]) {
    const notice = fixture(text);
    const primary = notamPlace(notice);
    const before = structuredClone(primary);
    const display = notamMapPlace(notice, primary);
    expect(display.areas).toHaveLength(1);
    expect(display.points).toHaveLength(text === paired ? 2 : 0);
    expect(display).toEqual(notamReferencePlace(text));
    expect(primary).toEqual(before);
  }
});

test("reference boundaries with unresolved exclusions are outlines", () => {
  expect(notamReferencePlace(flightBoundary).areas).toMatchObject([{ source: "text" }]);
  expect(notamReferencePlace(flightBoundary).areas[0]?.outline).toBeFalsy();
  for (const word of ["EXCLUDED", "EXCLUDING", "EXC", "EXCEPT"]) {
    expect(notamReferencePlace(flightBoundary + "\n" + word + ": SAMPLE CTR").areas).toMatchObject([{ outline: true }]);
  }
});

test("unverified distances around a point prevent distant classification", () => {
  const route = [[31.9,131],[31.89,131]] as const;
  const source = { header: "TEST", a: "RJJJ", q: "RJJJ/QWLLW/IV/BO/W/000/045/3300N13100E010" };
  const distant = (text: string) => isDistantQNotice({ ...fixture(text), source }, route, ["RJFM","RJFK"]);
  expect(distant("AREA: SEE SUP")).toBe(true);
  expect(distant("AREA: 80NM AROUND 3300N13100E")).toBe(false);
});

test("distant review uses the Q circle edge and the full route, retaining conflicting or incomplete notices", () => {
  const endpoints = ["RJFM", "RJFK"];
  const route = [[31,130],[31,132]] as const;
  const q = "RJJJ/QWLLW/IV/BO/W/000/045/3300N13100E010";
  const notice = { ...fixture("AREA: SEE SUP"), source: { header: "TEST", a: "RJJJ", q } };
  const distant = (line: string) => isDistantQNotice({ ...notice, source: { ...notice.source, q: line } }, route, endpoints);
  expect(distant(q)).toBe(true);
  expect(distant(q.replace("/W/", "/AW/").replace("QWLLW", "QRACA"))).toBe(true);
  for (const invalid of [q.replace("010", "999"), q.replace("010", "000"), q.replace("010", "080"),
    q.replace("3300", "3140"), q.replace("3300", "3360"), q.replace("13100", "18100"),
    q.replace("/W/", "/AE/"), q.replace("QWLLW", "QCAAS"), q.replace("000/045", "100/020"),
    q.replace("/IV/", "/INVALID/"), q.replace("/BO/", "//"), q + "/EXTRA"]) expect(distant(invalid)).toBe(false);
  for (const text of ["RJFM", "NOTE RJFK", "PSN: 3100N13100E", "3300N13100N", "3300N13100", "3360N13100E",
    "AREA: RADIUS 15NM CENTER 3300N13100E", "AREA: RADIUS 600 NM CENTER 3300N13100E",
    "AREA: RADIUS 9NM CENTER 3305N13100E\nSEE SUP", "RADIUS 1NM CENTER UNKNOWN",
    "RADIUS 9NM CENTER 3300N13100E AND 3309N13100E",
    "AREA: 50NM EITHER SIDE OF A LINE 3300N13100E\nSEE SUP"]) {
    expect(isDistantQNotice({ ...notice, text }, route, endpoints)).toBe(false);
  }
  expect(isDistantQNotice({ ...notice, text: "PSN: 3300N13100E" }, route, endpoints)).toBe(true);
  expect(isDistantQNotice({ ...notice, source: { ...notice.source, a: "RJFM" } }, route, endpoints)).toBe(false);
  expect(isDistantQNotice(notice, route, ["RJFM", undefined])).toBe(false);
  expect(isDistantQNotice(notice, [], endpoints)).toBe(false);
  expect(isDistantQNotice({ ...notice, location: { kind: "geographic", geometries: [] } }, route, endpoints)).toBe(false);
});

test("rounded Q centers require both circle edges to clear the distant threshold", () => {
  const route = [[31.87722,131.44861],[31.80333,130.71917]] as const;
  const check = (text: string, circle: string, path: readonly (readonly [number, number])[] = route) =>
    isDistantQNotice({ ...fixture(text), source: { header: "TEST", a: "RJJJ",
      q: "RJJJ/QWPLW/IV/M/AW/000/125/" + circle } }, path, ["RJFM", "RJFK"]);
  expect(check("AREA: RADIUS 5NM CENTER 340842N1321449E\n(EXCLUDING LAND PARTS EXC RJOI)", "3409N13215E005")).toBe(true);
  expect(check("PLACE: WI A RADIUS OF 2NM OF 353050N1344709E\n(AROUND RJBT)", "3531N13447E002")).toBe(true);
  expect(check("AREA: RADIUS 5NM CENTER 340830N1321530E", "3409N13215E005")).toBe(true);
  expect(check("AREA: RADIUS 5NM CENTER 340829N1321449E", "3409N13215E005")).toBe(false);
  expect(check("AREA: RADIUS 5.1NM CENTER 340842N1321449E", "3409N13215E005")).toBe(false);
  const nearEdge = [[33.226,132.25],[33.226,132.26]] as const;
  expect(check("AREA: SEE SUP", "3409N13215E005", nearEdge)).toBe(true);
  expect(check("AREA: RADIUS 5NM CENTER 340831N1321500E", "3409N13215E005", nearEdge)).toBe(false);
});

test("altitude and exclusion circles require a unique published VOR/DME and two distant areas", () => {
  const feature = { type: "Feature" as const, properties: { source_attributes: {
    NAME: "SENDAI", ID: "SDE", TYPE: "VOR/DME(Compulsory)" } },
    geometry: { type: "Point" as const, coordinates: [140.921483, 38.138572] } };
  const data = (features: typeof feature[]): AipAirspace => ({ layers: [], facilityLayers: [
    { id: "RADIO_NAVIGATION_AIDS", data: { type: "FeatureCollection", features } },
  ] });
  const main = "FLT AREA : RADIUS 1.5NM CENTER 382100N1404336E\n(SENDAI-SHI IN MIYAGI)\n";
  const altitude = "FLT ALT :(1)2000FT/4500FT AMSL\n  RADIUS 15NM CENTER SENDAI VOR/DME\n(2)OTHER AREA";
  const exclusion = "EXC FLW AREA:\n(1)TRAINING AREA\n(2)RADIUS 15NM CENTER SENDAI VOR/DME/SDE";
  const check = (extra: string, aip: AipAirspace | null = data([feature]),
    route: readonly (readonly [number, number])[] = [[31,130],[31,131]]) =>
    isDistantQNotice({ ...fixture(main + extra), source: { header: "TEST", a: "RJJJ",
      q: "RJJJ/QWBLW/IV/M/W/020/060/3821N14044E002" } }, route, ["RJFM", "RJFK"], aip);
  expect(check(altitude)).toBe(true);
  expect(check(exclusion)).toBe(true);
  expect(check(altitude, null)).toBe(false);
  expect(check(altitude, data([feature, feature]))).toBe(false);
  expect(check(exclusion.replace("/SDE", "/XYZ"))).toBe(false);
  expect(check(altitude.replace("15NM", "1NM"))).toBe(false);
  expect(check(altitude.replace("FLT ALT", "AREA"))).toBe(false);
  expect(check(altitude.replace("VOR/DME", "VOR/DME AND OTHER"))).toBe(false);
  // Main area is distant, but the southern edge of the VOR circle is near.
  expect(check(altitude, data([feature]), [[37.2,140.8],[37.2,141]])).toBe(false);
});

test("numbered altitude areas subtract exclusions and add inclusions on the reference map only", () => {
  const text = [
    "MAX 3 HOT AIR BALLOONS:", "ALT/FLT AREA:", "(AROUND SAMPLE-SHI IN HOKKAIDO)",
    "(1)AREA: BOUNDED BY FLW POINTS",
    "4310N14300E - 4310N14320E - 4320N14320E - 4320N14300E - 4310N14300E",
    "ALT: AT OR BLW 5000FT AMSL", "RMK: EXC FLW AREA",
    "1.RADIUS 2NM CENTER 4310N14310E", "2.BOUNDED BY FLW POINTS",
    "4314N14305E - 4315N14305E - 4315N14308E - 4314N14305E", "(EXAMPLE MANEUVERING AREA)",
    "(2)AREA: BOUNDED BY FLW POINTS",
    "4300N14300E - 4300N14320E - 4310N14320E - 4310N14300E - 4300N14300E",
    "ALT: AT OR BLW 3000FT AMSL", "RMK: INCLUDE AREA RADIUS 2NM CENTER 4310N14310E", "FLT TIME: HJ",
  ].join("\n");
  const place = notamReferencePlace(text);
  expect(place.points).toHaveLength(0);
  expect(place.areas.map(a => a.rings.length)).toEqual([2, 1]);
  for (const area of place.areas) {
    expect(area.rings[0]!.length).toBeGreaterThan(30);
    expect(Math.max(...area.rings[0]!.filter(p => Math.abs(p[1] - (143 + 10/60)) < 0.001).map(p => p[0]))).toBeGreaterThan(43.19);
  }
  expect(notamPlace(fixture(text)).areas).toHaveLength(0);
  const distant = (body: string) => isDistantQNotice({ ...fixture(body), source: { header: "TEST",
    a: "RJJJ", q: "RJJJ/QWLLW/IV/M/W/000/050/4310N14310E015" } }, [[31,130],[31,131]], ["RJFM","RJFK"]);
  expect(distant(text)).toBe(true);
  expect(distant(text.replace("2NM", "16NM"))).toBe(false);
  for (const broken of [text.replace("(2)AREA", "(3)AREA"), text.replace("2.BOUNDED", "3.BOUNDED"),
    text.replace("4314N14305E\n", "4314N14306E\n"), text.replace("INCLUDE", "UNCLEAR"), text + "\nAREA: SEE SUP"]) {
    expect(notamReferencePlace(broken).areas).toHaveLength(0);
    expect(distant(broken)).toBe(false);
  }
});

test("map uses WGS84 only when multiple datums are given in any order", () => {
  const text = "AIRSPACE: RADIUS 2NM CENTER 351724N1393948E(WGS84)\n351712N1394000E(TOKYO DATUM)\nFACILITY IN SAMPLE.";
  const distant = (body: string) => isDistantQNotice({ ...fixture(body), source: { header: "TEST",
    a: "RJJJ", q: "RJJJ/QROXX/IV/NBO/W/000/025/3517N13940E002" } }, [[31,130],[31,131]], ["RJFM","RJFK"]);
  for (const variant of [text, text.replace("WGS84", "WGS-84").replace("E(TOKYO", "E (TOKYO").replace(")\nFACILITY", "):FACILITY")]) {
    const place = notamReferencePlace(variant);
    expect(place.areas).toHaveLength(1);
    expect(place.points).toHaveLength(0);
    const ring = place.areas[0]!.rings[0]!;
    expect(ring[0]![1]).toBeCloseTo(139 + 39/60 + 48/3600, 7);
    expect(ring[0]![0]).toBeCloseTo(35.29 + 2/60, 3);
    expect(distant(variant)).toBe(true);
    expect(notamPlace(fixture(variant)).areas).toHaveLength(0);
    expect(notamPlace(fixture(variant)).points).toHaveLength(0);
  }
  expect(notamReferencePlace(text + "\nAREA: SEE SUP").points).toHaveLength(0);
  const excluded = text + "\nEXCLUDING SAMPLE CTR (CONTROL ZONE)";
  expect(notamReferencePlace(excluded).areas).toMatchObject([{ outline: true }]);
  expect(notamReferencePlace(excluded).points).toEqual([]);
  const reverse = "GLIDER FLT:\nFLT AREA: RADIUS 2NM CENTER 351712N1394000E (TOKYO DATUM)\n351724N1393948E (WGS 84)";
  expect(notamReferencePlace(reverse)).toEqual(notamReferencePlace(text));
  expect(notamMapPlace(fixture(reverse), notamPlace(fixture(reverse)))).toEqual(notamReferencePlace(text));
  const psn = "PSN: 351712N1394000E (TOKYO DATUM) 351724N1393948E (WGS-84)";
  expect(notamReferencePlace(psn).points.map(p => p.original)).toEqual(["351724N1393948E"]);
  expect(notamReferencePlace(psn.split(" 351724")[0]!).points).toEqual([]);
  expect(notamReferencePlace(reverse.replace("351712", "331712")).areas).toEqual([]);
  expect(notamReferencePlace(text + "\nEXC WEST").areas).toMatchObject([{ outline: true }]);
  expect(distant(excluded)).toBe(true);
  for (const broken of [text.replace("TOKYO DATUM", "WGS84"), text.replace("351712", "331712"),
    text.replace("351724", "351764"), text + "\nAREA: SEE SUP",
    text + "\n351711N1394210E", text.replace("2NM", "0NM")]) {
    expect(notamReferencePlace(broken).areas).toHaveLength(0);
    expect(distant(broken)).toBe(false);
  }
});

test("FL130 display threshold uses the lower level, retaining mixed or inconsistent altitude evidence", () => {
  const high = (f: string, g: string, q: string, text = "TEST") => isHighFlightLevelOnly({
    ...fixture(text), source: { header: "TEST", f, g, q: "RJJJ/QRMCA/IV/BO/W/" + q + "/3310N14118E999" },
  });
  expect(high("FL 130", "FL200", "130/200")).toBe(true);
  expect(high("FL260", "FL400", "260/400", "ABV FL260")).toBe(true);
  expect(high("SFC", "FL130", "000/130")).toBe(false);
  expect(high("FL129", "FL200", "129/200")).toBe(false);
  expect(high("FL130", "FL120", "130/120")).toBe(false);
  expect(high("FL130", "FL200", "000/200")).toBe(false);
  expect(high("FL130", "FL200", "130/200", "SECOND AREA SFC/FL200")).toBe(false);
  expect(high("", "", "130/200")).toBe(false);
  expect(notamReviewCategory(fixture("WEST OF SAMPLE TEMPO TRAINING AREA ACT AS FLW,"))).toBe("training");
  expect(notamReviewCategory(fixture("CDR ARE ESTABLISHED AS FLW,"))).toBe("routes");
  expect(notamReviewCategory(fixture("WESTBOUND PACOTS TRACKS BETWEEN A AND B"))).toBe("routes");
  expect(notamReviewCategory(fixture("AD CLSD\nRMK: REF PACOTS TRACKS"))).toBe("broad");
});

test("distant facilities require published points, matching stations, unused TACAN and non-endpoint airports", () => {
  const point = (source_attributes: object) => ({ type: "Feature" as const, properties: { source_attributes },
    geometry: { type: "Point" as const, coordinates: [132,35] } });
  const aip: AipAirspace = { layers: [], facilityLayers: [
    { id: "RADIO_NAVIGATION_AIDS", data: { type: "FeatureCollection", features: [
      point({ NAME: "SAMPLE", ID: "ABC", TYPE: "TACAN(Compulsory)" })] } },
    { id: "AERODROME_REFERENCE_POINT", data: { type: "FeatureCollection", features: [point({ ICAO_ID: "RJZZ" })] } },
  ] };
  const far = (code: string, body: string, used: string[] = [], end = "RJFK", circle = "3500N13200E040") =>
    isDistantQNotice({ ...fixture(body), source: { a: "RJZZ", header: "TEST", q: "RJJJ/" + code + "/IV/BO/AE/000/999/" + circle } },
      [[31,130],[31,131]], ["RJFM",end], aip, used);
  const tacan = "SAMPLE TACAN/ABC U/S DUE TO MAINT";
  const radar = "RADAR SER RESTRICTED FOR AROUND RJZZ\nDUE TO SAMPLE AIR-RTE-SURVEILLANCE RADAR MAINT";
  expect(far("QNNAS", tacan)).toBe(true);
  expect(far("QNNAS", tacan, ["ABC R-100"])).toBe(false);
  expect(far("QNNAS", tacan.replace("ABC","XYZ"))).toBe(false);
  expect(far("QSPLT", radar)).toBe(true);
  expect(far("QSPLT", radar, [], "RJZZ")).toBe(false);
  expect(far("QSPLT", radar.replace("RJZZ","RJYY"))).toBe(false);
  expect(far("QSPLT", radar, [], "RJFK", "3700N13200E040")).toBe(false);
  expect(far("QCAAS", "SAMPLE RADAR 335.6MHZ U/S\nDUE TO MAINT")).toBe(true);
  expect(far("QCAAS", "SAMPLE RADAR 335.6MHZ U/S DUE TO MAINT AND OTHER SERVICES")).toBe(false);
});

test("reference geometries preserve mixed circles, strip width, closures and partial exclusions", () => {
  const ring = "3400N13200E - 3401N13200E - 3401N13201E - 3400N13200E";
  const first = "AREA: BOUNDED BY FLW POINTS\n(1) " + ring;
  const mixed = first + "\n(SAMPLE-SHI IN TEST)\n(2) RADIUS 5NM CENTER 3400N13200E\nWX COND:VMC ONLY";
  const band = "(1)AREA: 362M EITHER SIDE OF A LINE 3400N13200E - 3401N13200E\n"
    + "(2)WI A RADIUS OF 270M OF THE FLW POINTS\n3400N13200E 3401N13200E\n(SAMPLE IN TEST)\nNUMBER: 10";
  const far = (text: string) => isDistantQNotice({ ...fixture(text), source: { header: "TEST", a: "RJJJ",
    q: "RJJJ/QWELW/IV/BO/AW/000/007/3400N13200E010" } }, [[31,130],[31,131]], ["RJFM","RJFK"]);
  expect(far(mixed)).toBe(true);
  expect(far(band)).toBe(true);
  expect(far(mixed.replace("5NM", "20NM"))).toBe(false);
  expect(far(band.replace("270M","30000M"))).toBe(false);
  expect(notamReferencePlace(mixed).areas).toHaveLength(2);
  const strip = notamReferencePlace(band);
  expect(strip.points).toHaveLength(0);
  expect(strip.areas).toHaveLength(3);
  expect(strip.areas[0]?.union).toBe(true);
  expect(strip.areas[0]!.rings[0]![0]![1]).toBeCloseTo(132.00392, 5);
  expect(strip.areas[1]!.rings[0]![0]![0]).toBeCloseTo(34.00243, 5);
  for (const broken of [band.replace("(2)", "(3)"), band + "\nEXC AREA", mixed.replace("3400N13200E -", "3400N13202E -")]) {
    expect(notamReferencePlace(broken).areas).toHaveLength(0);
    expect(far(broken)).toBe(false);
  }
  const polygon = "AREA: BOUNDED BY FLW POINTS\n" + ring;
  const outer = polygon + "\nEXCLUDING THE OVERLAPPING AIRSPACE BLW 9000FT WI 18NM RADIUS OF 342000N1320000E(ABC) AND SAMPLE POSITIVE CONTROL AREA.";
  expect(notamReferencePlace(outer).areas[0]?.outline).toBe(true);
  expect(far(outer)).toBe(true);
  expect(far(outer.replace("342000N1320000E", "310000N1310000E"))).toBe(false);
  expect(notamReferencePlace(polygon + "\nALONG THE COASTLINE").areas).toHaveLength(0);
  const split = "1.FLT " + polygon + "\n2.FLT ALT :\n(1)BOUNDED BY FLW POINTS\n" + ring
    + "\nSFC/2000FT AMSL\n(2)OTHER AREA\nSFC/3000FT AMSL";
  expect(notamReferencePlace(split).areas).toHaveLength(1);
  expect(notamReferencePlace(split.replace("\n" + ring + "\nSFC", "\n" + ring.replaceAll("132", "133") + "\nSFC")).areas).toHaveLength(0);
  expect(notamReferencePlace(split + "\n" + polygon).areas).toHaveLength(0);
});

test("minor arcs replace a verified polygon edge only", () => {
  const text = "AREA: BOUNDED BY FLW POINTS\n253107N1280953E - 242328N1292737E - 234201N1285647E - 242247N1271822E - 252745N1280336E - 253107N1280953E,\n"
    + "THE LINE CONNECTING 252745N1280336E TO 253107N1280953E IS THE MINOR ARC WITH A RADIUS OF 50NM FM 261230N1273834E.";
  expect(notamReferencePlace(text).areas[0]!.rings[0]!.length).toBeGreaterThan(6);
  for (const bad of [text.replace("50NM", "60NM"), text.replace("TO 253107", "TO 253108"), text.replace("MINOR", "MAJOR")])
    expect(notamReferencePlace(bad).areas).toHaveLength(0);
});

test("release polygons use all edges and interiors for the distant group, never for exclusion", () => {
  const west = "2800N13606E - 3000N13506E - 3000N13406E - 2800N13506E - 2800N13606E";
  const east = "2830N14605E - 3700N14910E - 3700N15030E - 2720N14700E - 2830N14605E";
  const body = "BALLOON:\nRELEASING POINT: (1)BOUNDED BY FLW POINTS\n" + west + "\n(THE-HIGH-SEAS)\n"
    + "(2)BOUNDED BY FLW POINTS\n" + east + "\n(THE-HIGH-SEAS)\nRELEASING TIME : NOV 19TH 1730-1830 2330-0030\n"
    + "NOV 20TH-DEC 19TH 0530-0630 1130-1230\n1730-1830 2330-0030\nFLOATING TIME: APRX 3HR/EACH";
  const check = (text: string, path: readonly (readonly [number, number])[] = [[31.88,131.45],[31.8,130.72]]) =>
    isDistantQNotice({ ...fixture(text), source: { header: "TEST", a: "RJJJ", q: "RJJJ/QWLLW/IV/M/W/000/985/3310N14118E999" } },
      path, ["RJFM","RJFK"]);
  expect(check(body)).toBe(true);
  expect(notamReferencePlace(body).areas).toHaveLength(2);
  expect(notamPlace(fixture(body)).areas).toHaveLength(0);
  expect(check(body, [[30.5,133],[30.5,136]])).toBe(false);
  expect(check(body, [[31,147.5],[31,147.6]])).toBe(false);
  expect(check(body, [[31,145],[31,152]])).toBe(false);
  for (const bad of [body.replace("(2)", "(3)"), body.replace(east, east.slice(0,-1)), body + "\nAREA: SEE SUP",
    body.replace("(THE-HIGH-SEAS)", "EXC AREA"), body.replace(west, west.slice(0, -14))]) expect(check(bad)).toBe(false);
});

test("flow control stays visible when applicable, ambiguous, near the FIR boundary or missing boundary data", () => {
  const line = (coordinates: number[][]) => ({ type: "Feature" as const, properties: {},
    geometry: { type: "LineString" as const, coordinates } });
  const aip: AipAirspace = { layers: [{ id: "FIR", data: { type: "FeatureCollection", features: [
    line([[129,30],[134,30],[134,34]]), line([[134,34],[129,34],[129,30]]),
  ] } }] };
  const check = (text: string, data: AipAirspace | null = aip, path: readonly (readonly [number, number])[] = [[31,131],[32,132]]) =>
    notamReviewCategory({ ...fixture(text), source: { header: "TEST", a: "RJJJ", q: "RJJJ/QPFCA/I/NBO/E/000/999/3310N14118E999" } },
      path, ["RJFM", "RJFK"], data);
  const dest = "FLOW CTL AS FLWS,\nAREA: ATS RTE B576/Y742/A1\nPROC: EXP DEP CLR TIME WILL BE ISSUED TO ACFT FOR RCTP\nRMK: REF AIP ENR1.9-1";
  const crossing = "FLOW CTL AT FIR BDRY AS FLWS,\nRTE: B576/Y741\nACFT: NB FOR ENTERING FUKUOKA FIR\n"
    + "PROC: EXPANDED MILES IN TRAIL FOR SECTOR F15 AT SALMI,LIPLO AND MOLKA\nRMK: REF AIP ENR1.9-1";
  expect(check(dest)).toBe("routes");
  expect(check(dest.replace("RCTP", "RJFK"))).toBe("broad");
  expect(check(dest.replace("RCTP", "RCTP AND RJFK"))).toBe("broad");
  expect(check(crossing)).toBe("routes");
  expect(check(crossing, null)).toBe("broad");
  expect(check(crossing, aip, [[31,131],[32,135],[31,132]])).toBe("broad");
  expect(check(crossing, aip, [[31,131],[32,133.99]])).toBe("broad");
  expect(check(crossing, aip, [[31,136],[32,136]])).toBe("broad");
  expect(check(crossing + "\nOTHER RESTRICTIONS")).toBe("broad");
  expect(check("FLOW CTL AS FLWS,\nAREA: ATS RTE B576")).toBe("broad");
});
