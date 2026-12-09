import airportsCsv from "../../data/reference/default/airports.csv";

import extraAirportCodes from "./airport-extra-codes.csv";

const AIRPORTS = new Set([
  ...airportsCsv.split(/\r?\n/).slice(1).map((row) => row.split(",", 2)[1]),
  ...extraAirportCodes.split(/\r?\n/).slice(1),
].filter((icao) => /^[A-Z]{4}$/.test(icao ?? "")));
const LOGIN = "https://top.swim.mlit.go.jp/swim/webapi/login";
const SEARCH = "https://web.swim.mlit.go.jp/f2dnrq/web/search";
const MAX_BODY = 8 * 1024 * 1024;
const REFRESH_TTL = 30 * 60_000;
const TICK_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const PUBLIC_MAX_BYTES = 2 * 1024 * 1024;
const iso = (ms) => new Date(ms).toISOString();
const compact = (ms) => iso(ms).slice(0, 16).replace(/[-:T]/g, "");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function reply(body, status = 200) {
  const headers = { "Cache-Control": "private, no-store" };
  return Response.json(body, { status, headers });
}
function problem(kind = "failed", status = { limited: 429, "auth-required": 403 }[kind] ?? 503) {
  return reply({ status: kind }, status);
}
function hour(value) {
  const ms = Date.parse(value.slice(0, 4) + "-" + value.slice(4, 6) + "-" +
    value.slice(6, 8) + "T" + value.slice(8, 10) + ":00:00Z");
  return Number.isFinite(ms) && compact(ms).slice(0, 10) === value ? ms : NaN;
}
function requestKey(url, method) {
  const match = /^\/api\/notam\/airports\/([A-Z]{4})\.json$/.exec(url.pathname);
  if (method !== "GET" || !match || !AIRPORTS.has(match[1])) return null;
  if (!url.search) return { airport: match[1] };
  const range = /^\?from=(\d{10})&to=(\d{10})$/.exec(url.search);
  if (!range) return null;
  const from = hour(range[1]), to = hour(range[2]);
  if (!(to > from && to - from <= 172_800_000)) return null;
  return { airport: match[1], from, to };
}
function configured(env) {
  return env.NOTAM_AIRPORT_FEED_ENABLED === "1" && env.ACCOUNT_ID && env.PASSWORD &&
    /^[1-9]\d{0,5}$/.test(env.NOTAM_S2019_DAILY_LIMIT ?? "") && env.PARSER && env.AIRPORT_NOTAM;
}

function refreshAirports(env) {
  const airfields = (env.NOTAM_REFRESH_AIRPORTS ?? "").split(",");
  return new Set(airfields).size === airfields.length &&
    airfields.every(airport => AIRPORTS.has(airport)) ? airfields : [];
}

async function boundedJson(response, maxBytes) {
  const type = response.headers.get("Content-Type")?.split(";")[0]?.trim();
  if (type !== "application/json" || !response.body ||
      Number(response.headers.get("Content-Length")) > maxBytes) throw new Error();
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const part of chunks) { data.set(part, offset); offset += part.byteLength; }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}

function session(headers) {
  const cookies = new Map();
  const lines = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie() : headers.getAll("Set-Cookie");
  for (const line of lines) {
    const pair = line.split(";")[0].trim(), eq = pair.indexOf("=");
    if (eq < 1) continue;
    const name = pair.slice(0, eq), value = pair.slice(eq + 1);
    if (name !== "MSMSI" && name !== "MSMAI") continue;
    if (cookies.has(name) || value.length > 3500 || !/^[!-~]+$/.test(value) ||
        /[,;"\\]/.test(value)) return null;
    cookies.set(name, value);
  }
  return cookies.size === 2 ? "MSMSI=" + cookies.get("MSMSI") + "; MSMAI=" + cookies.get("MSMAI") : null;
}
function httpKind(status) {
  return status === 401 || status === 403 ? "auth-required" : status === 429 ? "limited" : "failed";
}

export class AirportNotam {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const refresh = /^\/refresh\/([A-Z]{4})\/(\d{6,})$/.exec(url.pathname);
    if (request.method === "POST" && refresh && !url.search) {
      return this.refresh(refresh[1], Number(refresh[2]));
    }
    const query = requestKey(url, request.method);
    if (!query) return problem("failed", 404);
    return this.readSnapshot(query);
  }

  async readSnapshot({airport, from, to}) {
    if (!refreshAirports(this.env).includes(airport)) return problem("failed", 404);
    const entry = await this.ctx.storage.get("snapshot:" + airport);
    const now = Date.now();
    if (!entry || Date.parse(entry.expiresAtUtc) <= now) {
      const last = await this.ctx.storage.get("attempt:" + airport);
      return problem(last?.kind ?? "failed");
    }
    if (Date.parse(entry.retrievedAtUtc) > now ||
        (from !== undefined && Date.parse(entry.coverage.fromUtc) > from) ||
        (to !== undefined && Date.parse(entry.coverage.toUtc) < to)) return problem();
    return reply(entry);
  }

  async refresh(airport, tick) {
    if (!configured(this.env) || !refreshAirports(this.env).includes(airport)) return problem();
    const key = "snapshot:" + airport;
    // Reserve each airport's tick before external work, even if the runtime restarts.
    const job = this.queue.then(async () => {
      if (Math.floor(Date.now() / TICK_MS) !== tick) return "limited";
      const tickKey = "attempt:" + airport;
      const previous = await this.ctx.storage.get(tickKey);
      // A reservation without a terminal result can survive an interrupted refresh.
      if (previous?.tick >= tick) return previous.kind ?? "failed";
      await this.ctx.storage.put(tickKey, {tick});
      const hourFloor = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      const kind = await this.pull({key, airport, from: hourFloor - HOUR_MS, to: hourFloor + 25 * HOUR_MS})
        .catch(() => "failed");
      await this.ctx.storage.put(tickKey, {tick, kind});
      return kind;
    }).catch(() => "failed");
    this.queue = job;
    const failure = await job;
    return failure ? problem(failure) : new Response(null,{status:204});
  }

  async request(url, options) {
    const { day, used, nextAt } = await this.ctx.storage.get("budget") ?? {};
    if (nextAt > Date.now()) await delay(nextAt - Date.now());
    const now = Date.now(), utcDay = iso(now).slice(0, 10);
    const count = day === utcDay ? used : 0;
    if (count >= Number(this.env.NOTAM_S2019_DAILY_LIMIT)) return null;
    // One queue owns the budget. Account for attempted calls before sending them.
    await this.ctx.storage.put("budget", { day: utcDay, used: count + 1, nextAt: now + 1000 });
    await delay(1000);
    // A wait across midnight must reserve against the new UTC day as well.
    if (iso(Date.now()).slice(0, 10) !== utcDay) return this.request(url, options);
    const init = { ...options, redirect: "manual", signal: AbortSignal.timeout(8000) };
    return fetch(url, init);
  }

  async pull({ key, airport, from, to }) {
    const { ACCOUNT_ID, PASSWORD, PARSER } = this.env;
    const login = await this.request(LOGIN, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ id: ACCOUNT_ID, password: PASSWORD }),
    });
    if (!login) return "limited";
    if (!login.ok || login.status !== 200) return httpKind(login.status);
    const cookie = session(login.headers);
    const signed = await boundedJson(login, 32_768);
    if (!cookie || signed?.error_info?.error_code !== 0) return "failed";
    const url = new URL(SEARCH);
    const startUtc = compact(from), endUtc = compact(to);
    for (const [name, value] of Object.entries({
      userId: ACCOUNT_ID, display: "0", validDatetimeStart: startUtc,
      validDatetimeEnd: endUtc, location: airport,
    })) url.searchParams.set(name, value);
    const search = await this.request(url.toString(), { headers: { Cookie: cookie, Accept: "application/json" } });
    if (!search) return "limited";
    if (search.status !== 200) return httpKind(search.status);
    const data = await boundedJson(search, MAX_BODY);
    if (data?.query && typeof data.query === "object") delete data.query.userId;
    const parsed = await PARSER.fetch("https://parser.internal/normalize", {
      method: "POST", body: JSON.stringify({ airport, startUtc, endUtc, data }),
      signal: AbortSignal.timeout(8000),
    });
    if (!parsed.ok) return "failed";
    const result = await boundedJson(parsed, MAX_BODY);
    if (result.kind === "limited") return "limited";
    if (!["complete", "partial"].includes(result.kind) ||
        !Array.isArray(result.notices) || result.notices.length > 500) return "failed";
    const now = Date.now(), expires = now + REFRESH_TTL;
    const snapshot = { version: 1, status: result.kind, retrievedAtUtc: iso(now), expiresAtUtc: iso(expires),
      coverage: { fromUtc: iso(from), toUtc: iso(to) }, notices: result.notices };
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
    if (bytes > PUBLIC_MAX_BYTES) return "failed";
    const previous = await this.ctx.storage.get(key);
    if (snapshot.status === "partial" && previous?.status === "complete" &&
        Date.parse(previous.expiresAtUtc) > now) return "failed";
    await this.ctx.storage.put(key, snapshot);
    return null;
  }
}

export default {
  async scheduled(event, env) {
    if (env.NOTAM_AIRPORT_FEED_ENABLED !== "1") return;
    const airports = refreshAirports(env);
    if (!configured(env) || airports.length === 0) {
      throw new Error("Airport NOTAM scheduled refresh is not configured");
    }
    const tick = Math.floor(event.scheduledTime / TICK_MS);
    if (tick !== Math.floor(Date.now() / TICK_MS)) return;
    let instance;
    let failed = false;
    for (const airport of airports) {
      try {
        instance ??= env.AIRPORT_NOTAM.getByName("s2019-account");
        const result = await instance.fetch("https://airport-notam.internal/refresh/" + airport + "/" + tick, {method: "POST"});
        if (!result.ok) failed = true;
      } catch {
        // A rejected call can invalidate the stub. Do not retry this airport.
        instance = undefined;
        failed = true;
      }
    }
    if (failed) throw new Error("Airport NOTAM scheduled refresh incomplete");
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!requestKey(url, request.method)) return problem("failed", 404);
    if (!configured(env)) return problem();
    try {
      // Never relay incoming credentials, cookies or other client headers.
      return await env.AIRPORT_NOTAM.getByName("s2019-account")
        .fetch("https://airport-notam.internal" + url.pathname + url.search);
    } catch {
      return problem();
    }
  },
};
