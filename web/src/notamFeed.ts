import { balloonReleasePoints, notamCircleExclusionEnvelope, notamPolygonExclusionEnvelopes, notamTextGeometries, notamObstacleExclusionEnvelope } from "./notamPresentation";
import { assessNotamRoute, type NotamCandidate, type NotamCoordinate, type NotamFlightWindow,
  type NotamGeometry, type NotamLocation, type NotamResult, type NotamSource, type NotamValidity } from "./notamRoute";

export const notamFirPath = "/api/notam/fir/RJJJ.json";
export function notamAirportPath(code: string | undefined): string | null {
  return code && /^[A-Z]{4}$/.test(code) ? `/api/notam/airports/${code}.json` : null;
}
export function notamRequestMaxWait(path: string): number {
  return path.split("?")[0] === notamFirPath ? 100_000 : 25_000;
}

export const notamSourceUrl = "https://top.swim.mlit.go.jp/swim/servicedetails/S2019";

export type FeedSnapshot = {
  retrievedAtUtc: string;
  expiresAtUtc: string;
  coverage: NotamFlightWindow;
  notices: NotamCandidate[];
  refreshing?: boolean;
  refreshFailure?: "auth-required" | "limited" | "failed";
};

export type NotamAcquisition =
  | { kind: "complete" | "partial"; snapshot: FeedSnapshot }
  | { kind: "auth-required" | "limited" | "failed" | "loading" };

const maxBodyBytes = 2 * 1024 * 1024;
const maxRecords = 500;
const maxVertices = 512;
const unresolvedReasons = ["missing", "unsupported", "aerodrome", "navigation-aid", "wide-area"] as const;
type UnknownObject = Record<string, unknown>;

function object(value: unknown): value is UnknownObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utc(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  const iso = date.toISOString();
  return value === iso || value === iso.replace(/\.000Z$/, "Z");
}

/** Disabled by default. Never sends a route or upstream credentials to the source. */
export function notamFeedPath(value: unknown): string | null {
  return typeof value === "string" && /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.json$/.test(value) ? value : null;
}

const hourMs = 3_600_000;
const timedPath = /^\/api\/notam\/(?:airports\/[A-Z]{4}|fir\/RJJJ)\.json$/;
const hourlyQuery = /^(\/api\/notam\/(?:airports\/[A-Z]{4}|fir\/RJJJ)\.json)\?from=[0-9]{10}&to=[0-9]{10}$/;

export function notamPaddedPath(path: string | null, flight: NotamFlightWindow | undefined): string | null {
  if (!path || !flight || !timedPath.test(path)) return path;
  const departure = Date.parse(flight.fromUtc);
  const arrival = Date.parse(flight.toUtc);
  if (!Number.isFinite(departure) || !Number.isFinite(arrival) || arrival <= departure) return path;
  const from = Math.floor(departure / hourMs) * hourMs - hourMs;
  const to = Math.ceil(arrival / hourMs) * hourMs + hourMs;
  if (to - from > 48 * hourMs) return null;
  const encode = (value: number) => new Date(value).toISOString().slice(0, 13).replace(/[-T]/g, "");
  return `${path}?from=${encode(from)}&to=${encode(to)}`;
}

export function notamDepartureUtc(localDeparture: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?(?:\+09:00)?$/.exec(localDeparture);
  if (!match) return undefined;
  const asUtc = `${match[1]}:${match[2] ?? "00"}Z`;
  if (!utc(asUtc)) return undefined;
  return new Date(Date.parse(asUtc) - 9 * 60 * 60 * 1000).toISOString();
}

export function notamFlightWindow(localDeparture: string, durationSeconds: number | null): NotamFlightWindow | undefined {
  const departureUtc = notamDepartureUtc(localDeparture);
  if (!departureUtc || durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return undefined;
  const departure = Date.parse(departureUtc);
  const arrival = new Date(departure + Math.ceil(durationSeconds * 1000));
  if (!Number.isFinite(arrival.getTime())) return undefined;
  return { fromUtc: new Date(departure).toISOString(), toUtc: arrival.toISOString() };
}

function coordinate(value: unknown): value is NotamCoordinate {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
    && Math.abs(value[0]) <= 90 && Math.abs(value[1]) <= 180;
}

function path(value: unknown): value is NotamCoordinate[] {
  return Array.isArray(value) && value.length <= maxVertices && value.every(coordinate);
}

function geometry(value: unknown): NotamGeometry | null {
  if (!object(value)) return null;
  if (value.kind === "point" && coordinate(value.at) && typeof value.radiusM === "number"
    && Number.isFinite(value.radiusM) && value.radiusM >= 0) return { kind: "point", at: value.at, radiusM: value.radiusM };
  if (value.kind === "line" && path(value.coordinates)) return { kind: "line", coordinates: value.coordinates };
  if (value.kind === "polygon" && Array.isArray(value.rings) && value.rings.length <= 16 && value.rings.every(path))
    return { kind: "polygon", rings: value.rings };
  return null;
}

function location(value: unknown): NotamLocation {
  if (!object(value)) return { kind: "unresolved", reason: "missing" };
  if (value.kind === "unresolved") {
    const reason = unresolvedReasons.find(r => r === value.reason) ?? "unsupported";
    return { kind: "unresolved", reason };
  }
  if (value.kind !== "geographic" || ("positiveOnly" in value && typeof value.positiveOnly !== "boolean")
    || !Array.isArray(value.geometries) || value.geometries.length > 16)
    return { kind: "unresolved", reason: "unsupported" };
  const geometries = value.geometries.map(geometry);
  if (!geometries.every((g): g is NotamGeometry => g !== null)) return { kind: "unresolved", reason: "unsupported" };
  return { kind: "geographic", geometries, ...(value.positiveOnly === true && { positiveOnly: true }) };
}

function validity(value: unknown): NotamValidity {
  if (!object(value)) return { startUtc: null, end: { kind: "unknown" } };
  const startUtc = utc(value.startUtc) ? value.startUtc : null;
  let end: NotamValidity["end"] = { kind: "unknown" };
  if (object(value.end)) {
    if (value.end.kind === "permanent") end = { kind: "permanent" };
    if ((value.end.kind === "fixed" || value.end.kind === "estimated") && utc(value.end.utc))
      end = { kind: value.end.kind, utc: value.end.utc };
  }
  return { startUtc, end, ...(typeof value.schedule === "string" && { schedule: value.schedule }) };
}

function receivedSource(value: unknown): NotamSource | undefined {
  if (!object(value) || typeof value.header !== "string" || !value.header.trim() || value.header.length > 2048) return undefined;
  const source: NotamSource = { header: value.header };
  for (const key of ["q", "a", "b", "c", "d", "f", "g"] as const) {
    const item = value[key];
    if (typeof item === "string" && item.trim() && item.length <= 2048) source[key] = item;
  }
  return source;
}

/** The normalized boundary is internal. No real notices are included in the application. */
export function decodeNotamSnapshot(value: unknown, fir = false): NotamAcquisition {
  if (!object(value) || value.version !== 1 || (value.status !== "complete" && value.status !== "partial")
    || !utc(value.retrievedAtUtc) || !utc(value.expiresAtUtc) || Date.parse(value.expiresAtUtc) <= Date.parse(value.retrievedAtUtc)
    || !object(value.coverage) || !utc(value.coverage.fromUtc) || !utc(value.coverage.toUtc)
    || Date.parse(value.coverage.toUtc) < Date.parse(value.coverage.fromUtc) || !Array.isArray(value.notices))
    return { kind: "failed" };
  const notices: NotamCandidate[] = [];
  const limit = fir ? 5000 : maxRecords;
  let partial = value.status === "partial" || value.notices.length > limit;
  for (const candidate of value.notices.slice(0, limit)) {
    if (!object(candidate) || typeof candidate.id !== "string" || candidate.id.trim() === "" || candidate.id.length > 80
      || typeof candidate.text !== "string" || candidate.text.trim() === "" || candidate.text.length > 16_384) {
      partial = true;
      continue;
    }
    const source = receivedSource(candidate.source);
    notices.push({
      ...(source && { source }),
      id: candidate.id, text: candidate.text,
      ...(typeof candidate.areaText === "string" && { areaText: candidate.areaText.slice(0, 300) }),
      ...(typeof candidate.altitudeText === "string" && { altitudeText: candidate.altitudeText.slice(0, 300) }),
      validity: validity(candidate.validity), location: location(candidate.location),
    });
  }
  return { kind: partial ? "partial" : "complete", snapshot: {
    retrievedAtUtc: value.retrievedAtUtc, expiresAtUtc: value.expiresAtUtc,
    coverage: { fromUtc: value.coverage.fromUtc, toUtc: value.coverage.toUtc }, notices,
    ...(value.refreshing === true && { refreshing: true }),
    ...((value.refreshFailure === "auth-required" || value.refreshFailure === "limited" || value.refreshFailure === "failed")
      && { refreshFailure: value.refreshFailure }),
  } };
}

async function readJson(response: Response, byteLimit: number): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
    || Number(response.headers.get("Content-Length")) > byteLimit || !response.body) {
    await response.body?.cancel();
    throw new Error("Invalid NOTAM response");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > byteLimit) throw new Error("NOTAM response exceeds limit");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export async function fetchNotamSnapshot(
  endpoint: string, signal: AbortSignal, fetcher: typeof fetch = fetch,
): Promise<NotamAcquisition> {
  const timed = hourlyQuery.exec(endpoint);
  const safePath = timed ? endpoint : notamFeedPath(endpoint);
  if (!safePath) return { kind: "failed" };
  try {
    const response = await fetcher(safePath, { credentials: "omit", cache: "no-store", redirect: "error", signal });
    if (response.status === 202) {
      await response.body?.cancel();
      return { kind: "loading" };
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) return { kind: "auth-required" };
      return { kind: response.status === 429 ? "limited" : "failed" };
    }
    const fir = (timed?.[1] ?? safePath) === notamFirPath;
    return decodeNotamSnapshot(await readJson(response, fir ? 8 * 1024 * 1024 : maxBodyBytes), fir);
  } catch { return { kind: "failed" }; }
}

type Listed = { notice: NotamCandidate; result: NotamResult };

export function screenNotamSnapshot(
  acquisition: Extract<NotamAcquisition, { snapshot: FeedSnapshot }>,
  route: readonly NotamCoordinate[],
  window: NotamFlightWindow | undefined,
) {
  const { snapshot } = acquisition;
  const assessment = assessNotamRoute(route, window);
  const assessPointExclusion = assessNotamRoute(route, window, 30 * 1852);
  const relevant: Listed[] = [];
  const review: Listed[] = [];
  for (const notice of snapshot.notices) {
    const textGeometries = [...notamTextGeometries(notice.text)];
    const result = assessment(notice, textGeometries);
    if (result.kind === "outside-corridor") {
      const official = notice.location.kind === "geographic" ? notice.location : null;
      const all = [...(official?.geometries ?? []), ...textGeometries];
      // A reference point beside a declared or unparsed area is not an area boundary.
      if ((official?.geometries.length || balloonReleasePoints(notice.text)) && !official?.positiveOnly
          && all.every(g => g !== "unsupported" && g.kind === "point" && g.radiusM === 0)
          && new Set(all.map(g => g !== "unsupported" && g.kind === "point" ? g.at.join(",") : "")).size > 1
          && assessPointExclusion(notice, textGeometries).kind !== "outside-corridor") {
        review.push({ notice, result: { kind: "manual-review", reason: "boundary" } });
      }
    }
    if (result.kind === "in-corridor") relevant.push({ notice, result });
    if (result.kind === "manual-review") {
      const envelope = notamCircleExclusionEnvelope(notice.text) ?? notamObstacleExclusionEnvelope(notice.text);
      const bounds = envelope ? [envelope] : notamPolygonExclusionEnvelopes(notice.text);
      if (!bounds || assessment(notice, bounds).kind !== "outside-corridor") review.push({ notice, result });
    }
  }
  const outsideCoverage = !!window && (Date.parse(window.fromUtc) < Date.parse(snapshot.coverage.fromUtc)
    || Date.parse(window.toUtc) > Date.parse(snapshot.coverage.toUtc));
  return { relevant, review, outsideCoverage };
}

export function notamSnapshotIsStale(snapshot: FeedSnapshot, now: number): boolean {
  return now >= Date.parse(snapshot.expiresAtUtc) || Date.parse(snapshot.retrievedAtUtc) > now;
}
