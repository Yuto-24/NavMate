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

test("FIR screening does not turn later distant notices into review when earlier notices consume the old shared budget", () => {
  const longRoute: NotamCoordinate[] = Array.from({ length: 301 }, (_, i) => [31, 130 + i / 300] as const);
  const notices = Array.from({ length: 110 }, (_, i) => ({
    ...field, id: `FAR-${i}`, location: {
      kind: "geographic", geometries: [{ kind: "point", at: [37, 135], radiusM: 0 }],
    },
  }));
  const response = decodeNotamSnapshot({ ...fixture, notices: [...notices, field] }, true);
  if (!("snapshot" in response)) throw new Error("bad fixture");
  const checked = screenNotamSnapshot(response, longRoute, undefined);
  expect(checked.review.map(x => x.notice.id)).toEqual([]);
  expect(checked.relevant.map(x => x.notice.id)).toEqual(["TEST-1"]);
});

test("FIR uses a complete text-only wide-area boundary but retains ambiguous or unlocated notices", () => {
  const near = "AREA: BOUNDED BY FLW POINTS\n305500N1302300E - 310500N1302300E - 310000N1303600E";
  const far = "AREA: BOUNDED BY FLW POINTS\n355500N1342300E - 360500N1342300E - 360000N1343600E";
  const wide = { kind: "unresolved", reason: "wide-area" };
  const response = decodeNotamSnapshot({ ...fixture, notices: [
    { ...field, id: "NEAR-TEXT", text: near, location: wide },
    { ...field, id: "FAR-TEXT", text: far, location: wide },
    { ...field, id: "MIXED-TEXT", text: `ADDITIONAL AREA POSSIBLE\n${far}`, location: wide },
    { ...field, id: "NO-PLACE", location: wide },
  ] });
  if (!("snapshot" in response)) throw new Error("bad fixture");
  const checked = screenNotamSnapshot(response, route, undefined);
  expect(checked.relevant.map(x => x.notice.id)).toEqual(["NEAR-TEXT"]);
  expect(checked.review.map(x => x.notice.id)).toEqual(["MIXED-TEXT", "NO-PLACE"]);
});
