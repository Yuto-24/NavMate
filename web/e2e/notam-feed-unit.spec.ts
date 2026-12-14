import { expect, test } from "@playwright/test";
import { decodeNotamSnapshot, fetchNotamSnapshot, notamFeedPath, notamFlightWindow, notamPaddedPath, notamSnapshotIsStale,
  screenNotamSnapshot } from "../src/notamFeed";
import type { NotamCoordinate } from "../src/notamRoute";

const retrievedAtUtc = "2026-12-01T15:00:00Z";
const expiresAtUtc = "2026-12-01T15:15:00Z";
const coverage = { fromUtc: "2026-12-01T15:00:00Z", toUtc: "2026-12-02T15:00:00Z" };
const field = {
  id: "TEST-1", text: "Synthetic",
  validity: { startUtc: "2026-12-01T15:00:00Z", end: { kind: "permanent" } },
  location: { kind: "geographic", geometries: [{ kind: "point", at: [31, 130.5], radiusM: 0 }] },
};
const fixture = { version: 1, status: "complete", retrievedAtUtc, expiresAtUtc, coverage, notices: [field] };
const route: NotamCoordinate[] = [[31, 130], [31, 131]];
const signal = new AbortController().signal;

test("NOTAM feed path is explicit, same-origin and carries no route, authentication or redirect", async () => {
  for (const input of [undefined, "https://example.org/notam.json", "//example.org/a.json", "/a/../b.json",
    "/a.json?token=x", "/a.json#fragment", "/a%2fb.json", "/a\\b.json"]) {
    expect(notamFeedPath(input)).toBeNull();
  }
  const result = await fetchNotamSnapshot("/demo/notam.json", signal, async (path, options) => {
    expect(path).toBe("/demo/notam.json");
    expect(options).toEqual({ signal, credentials: "omit", redirect: "error", cache: "no-store" });
    return Response.json(fixture);
  });
  expect(result.kind).toBe("complete");
});

test("NOTAM complete-zero, partial, authentication failure, limit and fetch failure are distinct", async () => {
  const request = (response: Response) => fetchNotamSnapshot("/demo/notam.json", signal, async () => response);
  expect(await request(Response.json({ ...fixture, notices: [] }))).toMatchObject({
    kind: "complete", snapshot: { notices: [] },
  });
  expect(await request(Response.json({ ...fixture, status: "partial", notices: [] }))).toMatchObject({
    kind: "partial", snapshot: { notices: [] },
  });
  for (const [status, kind] of [[401, "auth-required"], [403, "auth-required"], [429, "limited"], [500, "failed"]] as const) {
    expect(await request(new Response("server error", { status }))).toEqual({ kind });
  }
  expect(await request(new Response("[]", { headers: { "Content-Type": "text/html" } }))).toEqual({ kind: "failed" });
  expect(await request(new Response("bad JSON", { headers: { "Content-Type": "application/json" } }))).toEqual({ kind: "failed" });
  expect(await request(new Response("A".repeat(2 * 1024 * 1024 + 1), {
    headers: { "Content-Type": "application/json" },
  }))).toEqual({ kind: "failed" });
});

test("NOTAM malformed records block complete status, but unsupported geography retains readable notices", () => {
  const response = decodeNotamSnapshot({
    ...fixture, notices: [
      field,
      { ...field, id: "MISSING", location: null },
      { ...field, id: "AXIS", location: { kind: "geographic", geometries: [{ kind: "point", at: [130, 31], radiusM: 0 }] } },
      { ...field, id: "FLAG", location: { ...field.location, positiveOnly: "true" } },
      { ...field, id: "BAD", text: null },
    ],
  });
  expect(response.kind).toBe("partial");
  if (!("snapshot" in response)) throw new Error("bad fixture");
  const screened = screenNotamSnapshot(response, route, undefined);
  expect(screened.relevant.map(x => x.notice.id)).toEqual(["TEST-1"]);
  expect(screened.review.map(x => [x.notice.id, x.result])).toEqual([
    ["MISSING", { kind: "manual-review", reason: "missing" }], ["AXIS", { kind: "manual-review", reason: "unsupported" }],
    ["FLAG", { kind: "manual-review", reason: "unsupported" }],
  ]);
  expect(notamSnapshotIsStale(response.snapshot, Date.parse(retrievedAtUtc))).toBe(false);
  expect(notamSnapshotIsStale(response.snapshot, Date.parse(expiresAtUtc))).toBe(true);
  expect(notamSnapshotIsStale(response.snapshot, Date.parse(retrievedAtUtc) - 1)).toBe(true);
  expect(screenNotamSnapshot(response, route, { fromUtc: coverage.fromUtc, toUtc: coverage.toUtc }).outsideCoverage).toBe(false);
  expect(screenNotamSnapshot(response, route, { fromUtc: coverage.fromUtc, toUtc: "2026-12-02T15:00:01Z" }).outsideCoverage).toBe(true);
});

test("FIR screening considers any official or text shape, including positions in wide-area notices", () => {
  const wide = { kind: "unresolved", reason: "wide-area" };
  const far = { kind: "geographic", positiveOnly: true, geometries: [{ kind: "point", at: [36, 138], radiusM: 900 }] };
  const notices = [
    { ...field, id: "FAR-AIXM", location: far },
    { ...field, id: "NEAR-TEXT", location: far, text: "PSN 3600N13800E AND 3100N13030E" },
    { ...field, id: "FAR-TEXT", location: wide, text: "PSN 3600N13800E" },
    { ...field, id: "CIRCLE", location: wide, text: "RADIUS 5NM CENTER 3108N13030E" },
    { ...field, id: "CROSSING", location: wide, text: "AREA BOUNDED BY FLW POINTS 3000N13030E - 3200N13030E" },
    { ...field, id: "WIDE", location: wide },
    { ...field, id: "LONG-BAND", location: wide, text: "AREA: 1NM EITHER SIDE OF A LINE 3000N12000E - 3000N14000E" },
    { ...field, id: "AROUND", location: wide, text: "AREA 20NM AROUND 3110N13030E" },
    { ...field, id: "DISTANT-COORDS", location: wide, text: "AREA: 3600N13800E 3530N13800E" },
    { ...field, id: "QUALIFIED", location: wide, text: "NORTH OF 2900N13030E" },
  ];
  const response = decodeNotamSnapshot({ ...fixture, notices }, true);
  if (!("snapshot" in response)) throw new Error("bad fixture");
  const result = screenNotamSnapshot(response, route, undefined);
  expect(result.relevant.map(item => item.notice.id)).toEqual(["NEAR-TEXT", "CIRCLE", "CROSSING"]);
  expect(result.review.map(item => item.notice.id)).toEqual(["WIDE", "LONG-BAND", "AROUND", "QUALIFIED"]);
});

test("later FIR records are still screened after more than 30000 route-edge comparisons", () => {
  const fixes: NotamCoordinate[] = Array.from({ length: 11 }, (_, index) => [31, 130 + index / 10]);
  const notices = Array.from({ length: 3100 }, (_, index) => ({ ...field, id: String(index),
    location: { kind: "geographic", geometries: [{ kind: "point", at: [35, 135], radiusM: 0 }] } }));
  const response = decodeNotamSnapshot({ ...fixture, notices: [...notices, field] }, true);
  if (!("snapshot" in response)) throw new Error("bad fixture");
  const result = screenNotamSnapshot(response, fixes, undefined);
  expect(result.relevant.map(item => item.notice.id)).toEqual([field.id]);
  expect(result.review).toHaveLength(0);
});

test("NOTAM planned flight window uses valid JST, rolls date and needs an available ETE", () => {
  expect(notamFlightWindow("2026-12-02T00:30:00+09:00", 3900)).toEqual({
    fromUtc: "2026-12-01T15:30:00.000Z", toUtc: "2026-12-01T16:35:00.000Z",
  });
  expect(notamFlightWindow("2026-12-02T08:30", 3900)).toEqual({
    fromUtc: "2026-12-01T23:30:00.000Z", toUtc: "2026-12-02T00:35:00.000Z",
  });
  expect(notamFlightWindow("2026-02-30T02:01", 3900)).toBeUndefined();
  expect(notamFlightWindow("2026-12-02T02:01:00Z", 3900)).toBeUndefined();
  expect(notamFlightWindow("2026-12-02T02:01:00+09:00", null)).toBeUndefined();
});

test("received items are optional and keep their source formatting separate from normalized validity", () => {
  const source = { header: "A0001/26 NOTAMN", q: "RJJJ/QXXXX", a: "RJFM", b: "2612010100",
    c: "2612030100 EST", d: "DAILY 0100-0300", f: "SFC", g: "FL100" };
  const result = decodeNotamSnapshot({ ...fixture, notices: [
    { ...field, source }, { ...field, source: { ...source, d: 2, f: "x".repeat(2049) } }, field,
  ] });
  if (!("snapshot" in result)) throw new Error("bad fixture");
  expect(result.snapshot.notices[0]?.source).toEqual(source);
  expect(result.snapshot.notices[0]?.validity).toEqual(result.snapshot.notices[2]?.validity);
  expect(result.snapshot.notices[1]?.source).not.toHaveProperty("d");
  expect(result.snapshot.notices[1]?.source).not.toHaveProperty("f");
  expect(result.snapshot.notices[2]?.source).toBeUndefined();
});

test("NOTAM flight requests floor and ceil the hour then pad both ends by an hour", async () => {
  const path = "/api/notam/airports/RJFM.json";
  const sample = notamFlightWindow("2026-12-03T09:10", 63 * 60);
  expect(notamPaddedPath(path, sample)).toBe(`${path}?from=2026120223&to=2026120303`);
  const onTheHour = notamFlightWindow("2026-12-03T10:00", 3600);
  const expected = `${path}?from=2026120300&to=2026120303`;
  expect(notamPaddedPath(path, onTheHour)).toBe(expected);
  expect(notamPaddedPath(path, notamFlightWindow("2026-12-03T10:00", 46 * 3600))).not.toBeNull();
  expect(notamPaddedPath(path, notamFlightWindow("2026-12-03T10:00", 46 * 3600 + 1))).toBeNull();
  expect(notamPaddedPath("/review/notam.json", sample)).toBe("/review/notam.json");
  expect(await fetchNotamSnapshot(expected, signal, async url => {
    expect(url).toBe(expected);
    return Response.json(fixture);
  })).toMatchObject({ kind: "complete" });
});

test("point-only notices use 30 NM for exclusion without widening the route list", () => {
  const path: NotamCoordinate[] = [[0, 130], [0, 131]];
  const records = [
    ["far", "BALLOON:\nRELEASING POINT:\nA.003100N1303000E\nB.004000N1304000E"],
    ["between", "BALLOON:\nRELEASING POINT:\nA.002900N1303000E\nB.004000N1304000E"],
    ["near", "BALLOON:\nRELEASING POINT:\nA.000100N1303000E\nB.004000N1304000E"],
    ["single", "BALLOON:\nRELEASING POINT:\nA.002000N1303000E"],
    ["near-release", "BALLOON:\nRELEASING POINT:\nA.000100N1303000E\nB.004000N1304000E\nAREA: RADIUS 1NM CENTER 002000N1303000E"],
    ["area", "BALLOON:\nRELEASING POINT:\nA.002000N1303000E\nB.004000N1304000E\nAREA: RADIUS 1NM CENTER 002000N1303000E"],
    ["unparsed", "BALLOON:\nRELEASING POINT:\nA.004000N1303000E\nB.004000N1304000E\nAREA: NOT DEFINED"],
  ].map(([id, text]) => ({ ...field, id, text, location: { kind: "unresolved", reason: "unsupported" } }));
  const acquisition = decodeNotamSnapshot({ ...fixture, notices: records });
  if (!("snapshot" in acquisition)) throw new Error("fixture failed to decode");
  const results = screenNotamSnapshot(acquisition, path, undefined);
  expect(results.relevant.map(row => row.notice.id)).toEqual(["near", "near-release"]);
  expect(results.review.map(row => row.notice.id)).toEqual(["between", "unparsed"]);
});

test("complete outer bounds can exclude, but a near or incompletely described part stays visible", () => {
  const released = [
    "BALLOON:", "1.RELEASING POINT:", "(1) 340000N1380000E", "(2) 340100N1380100E",
    "2.RELEASING TIME: 1500/1830", "3.FLOATING TIME: 240MIN/EACH", "4.EXP FLT AREA:",
    "BOUNDED BY FLW POINTS",
    "340000N1380000E - 340100N1380000E - 340100N1380200E - 340000N1380000E",
    "(EXC RJAJ,RJAK CTR)", "5.WX COND: VMC ONLY",
  ].join("\n");
  const multi = [
    "MAX 2 HOT AIR BALLOONS:", "1.EXP FLT AREA : BOUNDED BY FLW POINTS",
    "(1)340000N1380000E - 340100N1380000E - 340100N1380200E - 340000N1380000E",
    "(2)341000N1380000E - 341100N1380000E - 341100N1380200E - 341000N1380000E",
    "(EXCLUDING CHIBA PREFECTURE,IBARAKI PREFECTURE)",
    "2.FLT ALT: (1)SFC/5000FT AMSL", "(2)SFC/4000FT AMSL", "3.FLT TIME: HJ",
  ].join("\n");
  const check = (text: string, testRoute = route, overrideLocation: unknown = { kind: "unresolved", reason: "unsupported" }) => {
    const result = decodeNotamSnapshot({ ...fixture, notices: [{ ...field, text, location: overrideLocation }] });
    if (!("snapshot" in result)) throw new Error("bad fixture");
    const screened = screenNotamSnapshot(result, testRoute, undefined);
    return screened.relevant.length + screened.review.length;
  };
  expect(check(released)).toBe(0);
  expect(check(multi)).toBe(0);
  expect(check(multi, [[34.17, 137.98], [34.17, 138.05]])).toBe(1);
  expect(check(released.replace("340000N1380000E - 340100N", "340000N1380000W - 340100N"))).toBe(1);
  expect(check(released.replace("(1) 340000N1380000E", "(1) 310000N1303000E"))).toBe(1);
  expect(check(released.replace("(2) 340100", "(3) 340100"))).toBe(1);
  expect(check(released + "\nALSO OUTSIDE THE AREA")).toBe(1);
  expect(check(multi.replace("(2)341000", "(3)341000"))).toBe(1);
  expect(check(multi, route, field.location)).toBe(1);
});

test("numbered crane coordinates only supply a conservative exclusion envelope", () => {
  const text = [
    "CRANE EXIST ABV APCH SFC FOR RWY 12", "1 PSN : BOUNDED BY FLW POINTS",
    "(1)340000N1380000E", "(290M BFR RWY 12 THR AND 44M LEFT EXTENDED RCL)",
    "(2)340100N1380100E", "(121M BEYOND RWY 12 THR AND 90M RIGHT RCL)",
    "(3)340100N1380000E", "(100M BFR RWY 12 THR AND 40M LEFT RCL)",
    "2 NUMBER : 5", "3 RMK : WX MNM,INSTRUMENT APCH PROC,SID,STAR NO CHANGE",
  ].join("\n");
  function check(body: string, testRoute = route) {
    const result = decodeNotamSnapshot({ ...fixture, notices: [{ ...field, text: body,
      location: { kind: "unresolved", reason: "aerodrome" } }] });
    if (!("snapshot" in result)) throw new Error("bad fixture");
    return screenNotamSnapshot(result, testRoute, undefined);
  }
  expect(check(text).review).toHaveLength(0);
  expect(check(text.replace("(2)340100", "(4)340100")).review).toHaveLength(1);
  expect(check(text, [[34, 137.97], [34, 138.04]]).relevant).toHaveLength(1);
});

test("only a verified repeated obstacle vertex may omit the final longitude suffix for exclusion", () => {
  const text = [
    "TREES EXIST ABV APCH SFC FOR RWY 09 AND TRANSITIONAL SFC FOR RWY",
    "09/27", "PSN: BOUNDED BY FLW POINTS",
    "340000N1380000E - 340100N1380000E - 340100N1380100E - 340000N1380000",
    "(377M TO 1168M BFR RWY 09 THR AND", "279M RIGHT TO 296M LEFT EXTENDED RCL)",
    "NUMBER: NUMEROUSNESS",
  ].join("\n");
  const screen = (body: string, path = route) => {
    const result = decodeNotamSnapshot({ ...fixture, notices: [{ ...field, text: body,
      location: { kind: "unresolved", reason: "aerodrome" } }] }, true);
    if (!("snapshot" in result)) throw new Error("fixture");
    return screenNotamSnapshot(result, path, undefined);
  };
  expect(screen(text)).toMatchObject({ relevant: [], review: [] });
  expect(screen(text, [[34,138],[34,139]]).relevant).toHaveLength(1);
  for (const body of [text.replace("1380000\n", "1380001\n"), text.replace("340100N", "346000N"),
    text.replace("340100N1380000E", "340000N1380000E"), text.replace("09/27", "AREA: SEE SUP"),
    text + "\nAREA: SEE SUP", text + "\nPSN: 3500N13800E", text + "\nUNKNOWN"]) {
    expect(screen(body).review).toHaveLength(1);
  }
});

test("an explicit outer ring bounds clipped areas only with a complete declaration and known notes", () => {
  const ring = "340000N1380000E - 340100N1380000E - 340100N1380100E - 340000N1380000E";
  const check = (text: string, path = route) => {
    const result = decodeNotamSnapshot({ ...fixture, notices: [{ ...field, text,
      location: { kind: "unresolved", reason: "unsupported" } }] }, true);
    if (!("snapshot" in result)) throw new Error("fixture");
    return screenNotamSnapshot(result, path, undefined);
  };
  for (const body of [
    ["UNMANNED ACFT:", "AREA: BOUNDED BY FLW POINTS", ring,
      "(SAMPLE-SHI IN TEST)", "(EXC SAMPLE CTR)", "WT: 2KG", "NUMBER: 1"],
    ["SAR TRNG :", "1.AREA: BOUNDED BY FLW POINTS", ring.replace(" - ", "\n- "),
      "(EXCLUDE AREA WI 2NM FM COAST LINE)", "(THE-HIGH-SEAS AROUND SAMPLE)",
      "2.ACFT: H12 X 1", "3.DROPPING: SEA MARKER X 2", "MARKER FLOAT X 3",
      "4.RMK: SOURCE/JSDF-A(RJAA)", "SAMPLE RESCUE TEL 000-000-0000(EXTENSION:12)"],
  ]) {
    const text = body.join("\n");
    expect(check(text)).toMatchObject({ relevant: [], review: [] });
    expect(check(text, [[34,138],[34,139]]).relevant).toHaveLength(1);
    for (const broken of [text.replace("1380000E\n(", "1380001E\n("), text + "\nREMARK: SEE SUP",
      text + "\nAREA: SEE SUP", text + "\n(INCLUDING ANOTHER AREA IN TEST)"]) {
      expect(check(broken).review).toHaveLength(1);
    }
  }
});
