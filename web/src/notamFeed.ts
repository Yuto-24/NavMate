import { assessNotamRoute, type NotamCandidate, type NotamCoordinate, type NotamFlightWindow,
  type NotamGeometry, type NotamLocation, type NotamResult, type NotamValidity } from "./notamRoute";

export const notamSourceUrl = "https://top.swim.mlit.go.jp/swim/servicedetails/S2019";

type FeedSnapshot = {
  retrievedAtUtc: string;
  expiresAtUtc: string;
  coverage: NotamFlightWindow;
  notices: NotamCandidate[];
};

export type NotamAcquisition =
  | { kind: "complete" | "partial"; snapshot: FeedSnapshot }
  | { kind: "auth-required" | "limited" | "failed" };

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

export function notamFlightWindow(localDeparture: string, durationSeconds: number | null): NotamFlightWindow | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?(?:\+09:00)?$/.exec(localDeparture);
  if (!match || durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return undefined;
  const asUtc = `${match[1]}:${match[2] ?? "00"}Z`;
  if (!utc(asUtc)) return undefined;
  const departure = Date.parse(asUtc) - 9 * 60 * 60 * 1000;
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
  if (value.kind !== "geographic" || !Array.isArray(value.geometries) || value.geometries.length > 16)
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

/** The normalized boundary is internal. No real notices are included in the application. */
export function decodeNotamSnapshot(value: unknown): NotamAcquisition {
  if (!object(value) || value.version !== 1 || (value.status !== "complete" && value.status !== "partial")
    || !utc(value.retrievedAtUtc) || !utc(value.expiresAtUtc) || Date.parse(value.expiresAtUtc) <= Date.parse(value.retrievedAtUtc)
    || !object(value.coverage) || !utc(value.coverage.fromUtc) || !utc(value.coverage.toUtc)
    || Date.parse(value.coverage.toUtc) < Date.parse(value.coverage.fromUtc) || !Array.isArray(value.notices))
    return { kind: "failed" };
  const notices: NotamCandidate[] = [];
  let partial = value.status === "partial" || value.notices.length > maxRecords;
  for (const candidate of value.notices.slice(0, maxRecords)) {
    if (!object(candidate) || typeof candidate.id !== "string" || candidate.id.trim() === "" || candidate.id.length > 80
      || typeof candidate.text !== "string" || candidate.text.trim() === "" || candidate.text.length > 16_384) {
      partial = true;
      continue;
    }
    notices.push({
      id: candidate.id, text: candidate.text,
      ...(typeof candidate.areaText === "string" && { areaText: candidate.areaText.slice(0, 300) }),
      ...(typeof candidate.altitudeText === "string" && { altitudeText: candidate.altitudeText.slice(0, 300) }),
      validity: validity(candidate.validity), location: location(candidate.location),
    });
  }
  return { kind: partial ? "partial" : "complete", snapshot: {
    retrievedAtUtc: value.retrievedAtUtc, expiresAtUtc: value.expiresAtUtc,
    coverage: { fromUtc: value.coverage.fromUtc, toUtc: value.coverage.toUtc }, notices,
  } };
}

async function readJson(response: Response): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
    || Number(response.headers.get("Content-Length")) > maxBodyBytes || !response.body) {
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
      if (bytes > maxBodyBytes) throw new Error("NOTAM response exceeds limit");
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
  const safePath = notamFeedPath(endpoint);
  if (!safePath) return { kind: "failed" };
  try {
    const response = await fetcher(safePath, { credentials: "omit", cache: "no-store", redirect: "error", signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) return { kind: "auth-required" };
      return { kind: response.status === 429 ? "limited" : "failed" };
    }
    return decodeNotamSnapshot(await readJson(response));
  } catch { return { kind: "failed" }; }
}

type Listed = { notice: NotamCandidate; result: NotamResult };

export function screenNotamSnapshot(
  acquisition: Extract<NotamAcquisition, { snapshot: FeedSnapshot }>,
  route: readonly NotamCoordinate[],
  window: NotamFlightWindow | undefined,
) {
  const { snapshot } = acquisition;
  const assessment = assessNotamRoute(route, window, 30_000);
  const relevant: Listed[] = [];
  const review: Listed[] = [];
  for (const notice of snapshot.notices) {
    const result = assessment(notice);
    if (result.kind === "in-corridor") relevant.push({ notice, result });
    if (result.kind === "manual-review") review.push({ notice, result });
  }
  const outsideCoverage = !!window && (Date.parse(window.fromUtc) < Date.parse(snapshot.coverage.fromUtc)
    || Date.parse(window.toUtc) > Date.parse(snapshot.coverage.toUtc));
  return { relevant, review, outsideCoverage };
}

export function notamSnapshotIsStale(snapshot: FeedSnapshot, now: number): boolean {
  return now >= Date.parse(snapshot.expiresAtUtc) || Date.parse(snapshot.retrievedAtUtc) > now;
}
