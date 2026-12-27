import { expect, test } from "@playwright/test";
import { wbMslpTarget, wbQnhHalfUpCandidate, type WbMslpSample } from "../src/weightBalanceQnh";
import { LocalClient } from "../src/localClient";
import { acquireMoisture } from "../src/wxMoisture";
import { LocalWeatherTransport, runWxWeather, WeatherError, type PreparedAsset } from "../src/localWeather";

const digest = "a".repeat(64);
const asset: PreparedAsset = {
  file: `${digest}.npz`,
  sha256: digest,
  bytes: 4,
  run: "20260915210000",
};
const base = new URL("https://weather.example/msm/");
const assetUrl = new URL(asset.file, base);

function key(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : input.toString();
}

class MemoryCache {
  private readonly entries = new Map<string, Response>();

  async match(input: RequestInfo | URL) {
    return this.entries.get(key(input))?.clone();
  }

  async put(input: RequestInfo | URL, response: Response) {
    this.entries.set(key(input), response.clone());
  }

  async delete(input: RequestInfo | URL) {
    return this.entries.delete(key(input));
  }

  async keys() {
    return [...this.entries.keys()].map(url => new Request(url));
  }
}

const cachedResponse = (bytes: Uint8Array) => new Response(bytes, { headers: {
  "Content-Length": String(bytes.byteLength),
  "X-AutoNavLog-Cached-At": String(Date.now()),
} });

const cachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");

test.afterEach(() => {
  if (cachesDescriptor) Object.defineProperty(globalThis, "caches", cachesDescriptor);
  else Reflect.deleteProperty(globalThis, "caches");
  if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  else Reflect.deleteProperty(globalThis, "fetch");
});

function install(cache: MemoryCache, fetcher: typeof fetch) {
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { open: async () => cache },
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: fetcher,
  });
}

test("LocalClient appends weather error codes once and leaves other errors unchanged", async () => {
  const outage = "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。";
  const discovery = `${outage}（エラーコード: WEATHER_DISCOVERY_FAILED）`;
  const coverage = "この経路の飛行時間帯が、使用中の気象予報の対象範囲外です。出発日時や経路を確認してください。";
  for (const [code, message, expected] of [
    ["WEATHER_DISCOVERY_FAILED", outage, discovery],
    ["WEATHER_DISCOVERY_FAILED", discovery, discovery],
    ["FORECAST_RUN_OUT_OF_COVERAGE", coverage, `${coverage}（エラーコード: FORECAST_RUN_OUT_OF_COVERAGE）`],
    ["FORECAST_PREPARE_FAILED", outage, outage],
  ]) {
    const details = { source: "fixture" };
    // Stub the Worker reply without creating a browser Worker.
    const client: LocalClient = Object.assign(Object.create(LocalClient.prototype), {
      remote: { request: async () => JSON.stringify({ error: { code, message, details } }) },
      failed: new Promise<never>(() => {}),
    });
    await expect(client.request("calculate")).rejects.toMatchObject({
      name: "ApplicationError", code, message: expected, details,
    });
  }
});

test("corrupt prepared cache is reacquired once and reports cache corruption if reacquisition fails", async () => {
  const cache = new MemoryCache();
  await cache.put(assetUrl, cachedResponse(Uint8Array.of(9)));
  let fetches = 0;
  install(cache, async () => {
    fetches++;
    return new Response(Uint8Array.of(1, 2, 3, 4), {
      status: 200,
      headers: { "Content-Length": "4" },
    });
  });

  const transport = new LocalWeatherTransport(base);
  let accepted = 0;
  await transport.prepared(asset, bytes => {
    accepted++;
    expect([...bytes]).toEqual([1, 2, 3, 4]);
  });
  expect(fetches).toBe(1);
  expect(accepted).toBe(1);

  await cache.put(assetUrl, cachedResponse(Uint8Array.of(9)));
  install(cache, async () => {
    fetches++;
    return new Response("", { status: 503 });
  });

  await expect(transport.prepared(asset, () => {})).rejects.toMatchObject({
    code: "WEATHER_CACHE_CORRUPT",
    message: "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。",
  });
  expect(fetches).toBe(2);

  await cache.put(assetUrl, cachedResponse(Uint8Array.of(9)));
  install(cache, async () => {
    fetches++;
    throw new TypeError("offline");
  });

  await expect(transport.prepared(asset, () => {})).rejects.toMatchObject({
    code: "WEATHER_CACHE_CORRUPT",
    message: "気象データを取得できませんでした。通信環境を確認してもう一度お試しください。",
  });
  expect(fetches).toBe(3);
});

test("interrupted forecast reception reports the transport error in Japanese", async () => {
  install(new MemoryCache(), async () => new Response(new ReadableStream({
    pull(controller) { controller.error(new Error("connection interrupted")); },
  })));
  await expect(new LocalWeatherTransport(base).prepared(asset, () => {})).rejects.toMatchObject({
    code: "WEATHER_TRANSPORT_FAILED",
    message: "気象データを取得できませんでした。通信環境を確認してもう一度お試しください。",
  });
});

test("invalid forecast asset reports the catalog error in Japanese", async () => {
  await expect(new LocalWeatherTransport(base).prepared({ ...asset, file: "other.npz" }, () => {}))
    .rejects.toMatchObject({
      code: "WEATHER_CATALOG_INVALID",
      message: "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。",
    });
});

test("valid cached payload outside prepared coverage stays cached and is not reacquired", async () => {
  const cache = new MemoryCache();
  const bytes = Uint8Array.of(1, 2, 3, 4);
  await cache.put(assetUrl, cachedResponse(bytes));
  let fetches = 0;
  install(cache, async () => {
    fetches++;
    throw new Error("offline");
  });
  const transport = new LocalWeatherTransport(base);
  await expect(transport.prepared(asset, actual => {
    expect([...actual]).toEqual([...bytes]);
    throw new WeatherError("WEATHER_PREPARED_UNAVAILABLE", "unprepared test time");
  })).rejects.toMatchObject({ code: "WEATHER_PREPARED_UNAVAILABLE" });
  expect(fetches).toBe(0);
  expect(await cache.match(assetUrl)).toBeDefined();
  // A subsequent covered request still uses the same valid cached snapshot.
  let accepted = false;
  await transport.prepared(asset, () => { accepted = true; });
  expect(accepted).toBe(true);
  expect(fetches).toBe(0);
});

test("catalog expiry does not discard offline candidates or renew cached timestamps", async () => {
  const cache = new MemoryCache();
  const url = new URL("catalog.json", base);
  const text = JSON.stringify({ generated_at: "2026-09-16T00:00:00Z", expires_at: "2026-09-16T06:00:00Z" });
  const storedAt = Date.now() - 24 * 60 * 60_000;
  await cache.put(url, new Response(text, { headers: {
    "Content-Length": String(text.length), "X-AutoNavLog-Cached-At": String(storedAt),
  } }));
  install(cache, async () => { throw new Error("offline"); });
  const candidates: [string, boolean][] = [];
  await new LocalWeatherTransport(base).catalog((value, current) => { candidates.push([value, current]); });
  expect(candidates).toEqual([[text, false]]);
  expect((await cache.match(url))?.headers.get("X-AutoNavLog-Cached-At")).toBe(String(storedAt));
});

test("each action checks the server and retains a validated previous catalog", async () => {
  const cache = new MemoryCache();
  const url = new URL("catalog.json", base);
  await cache.put(url, cachedResponse(new TextEncoder().encode('{"run":"old"}')));
  let fetches = 0;
  install(cache, async () => {
    fetches++;
    return new Response('{"run":"new"}');
  });
  const candidates: [string, boolean][] = [];
  const transport = new LocalWeatherTransport(base);
  await transport.catalog((value, current) => { candidates.push([value, current]); });
  expect(candidates).toEqual([['{"run":"new"}', true], ['{"run":"old"}', false]]);
  expect(await (await cache.match(new URL("catalog.previous.json", base)))?.text()).toBe('{"run":"old"}');
  candidates.length = 0;
  await transport.catalog((value, current) => { candidates.push([value, current]); });
  expect(fetches).toBe(2);
  expect(candidates).toEqual([['{"run":"new"}', true], ['{"run":"old"}', false]]);
});

test("invalid server catalog preserves a healthy cached candidate", async () => {
  const cache = new MemoryCache();
  const url = new URL("catalog.json", base);
  await cache.put(url, cachedResponse(new TextEncoder().encode('{"valid":true}')));
  install(cache, async () => new Response('{"valid":false}'));
  const accepted: boolean[] = [];
  await new LocalWeatherTransport(base).catalog((text, current) => {
    if (!JSON.parse(text).valid) throw new WeatherError("WEATHER_CATALOG_INVALID", "invalid fixture");
    accepted.push(current);
  });
  expect(accepted).toEqual([false]);
  expect(await (await cache.match(url))?.text()).toBe('{"valid":true}');
});

test("WX only samples matching Run windows and reuses validated offline data", async () => {
  const { acquireMoisture } = await import("../src/wxMoisture");
  const cache = new MemoryCache();
  let payloadRequests = 0;
  const input = {
    model: "MSM" as const, run: asset.run, moisture: true as const,
    stations: ["2026-09-15T22:00:00Z", "2026-09-16T10:00:00Z"].map(time => ({
      time, latitude: 32, longitude: 131,
    })),
  };
  install(cache, async url => {
    if (String(url).endsWith(".npz")) {
      payloadRequests++;
      return new Response(Uint8Array.of(1, 2, 3, 4));
    }
    const first = String(url).endsWith("/0/catalog.json");
    return Response.json({ schema_version: 1, model: "MSM",
      asset: first ? asset : { ...asset, run: "20260915000000" },
      start: "2026-09-15T21:00:00Z", end: "2026-09-16T09:00:00Z" });
  });
  const transport = new LocalWeatherTransport(base);
  const available = { levels: [{ height_gpm: 100, temperature_k: 287, rh: 90, reason: null }] };
  const acquire = () => acquireMoisture(input, transport, new AbortController().signal, async () => [available]);
  const cold = await acquire();
  expect(cold.stations).toEqual([available, { levels: [] }]);
  expect(cold.sources).toEqual([digest]);
  expect(cold.errors).toEqual(["WEATHER_CATALOG_INVALID"]);
  expect(payloadRequests).toBe(1);
  install(cache, async () => { throw new TypeError("offline"); });
  const warm = await acquire();
  expect(warm.stations).toEqual(cold.stations);
  expect(warm.errors).toEqual(["WEATHER_COMMUNICATION_FAILED"]);
});

test("optional WX payload cannot evict wind or last-good WX when it cannot fit", async () => {
  const cache = new MemoryCache();
  const wind = new URL("wind.npz", base);
  const oldWx = new URL("wx/old.npz", base);
  for (const [url, size] of [[wind, 128 * 1024 ** 2 - 2], [oldWx, 1]] as const) {
    await cache.put(url, new Response("x", { headers: { "Content-Length": String(size) } }));
  }
  install(cache, async () => new Response(Uint8Array.of(1, 2, 3, 4)));
  await new LocalWeatherTransport(base).moistureWindow(asset.run, 0).prepared(asset, () => {});
  expect((await cache.keys()).map(k => k.url)).toEqual([wind.href, oldWx.href]);
});

test("WX can finish a third 43-region Run after two last-region failures", async () => {
  const runs = ["20260915210000", "20260915180000", "20260915150000"];
  const failures = new Set<string>();
  let acquired = 0;
  const result = await runWxWeather(() => {
    if (!acquired) return JSON.stringify({ weather_request: { model: "MSM", kind: "catalog" } });
    const run = runs.find(candidate => !failures.has(candidate));
    if (acquired === 1 + 43 * runs.length) return JSON.stringify({ run });
    const sha256 = acquired.toString(16).padStart(64, "0");
    return JSON.stringify({ weather_request: {
      model: "MSM", kind: "prepared", asset: { ...asset, run, sha256, file: sha256 + ".npz" },
    } });
  }, async request => {
    // The worker records failed MSM payloads before replaying the Python query.
    if (request.asset && acquired % 43 === 0 && request.asset.run !== runs[2]) {
      failures.add(request.asset.run);
    }
    acquired++;
  }, new AbortController().signal);
  expect(JSON.parse(result)).toEqual({ run: runs[2] });
  expect(acquired).toBe(130);
});

test("WX stops on a repeated request or cancellation", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let calls = 0;
    const result = await runWxWeather(
      () => JSON.stringify({ weather_request: { model: "MSM", kind: "prepared", asset } }),
      async () => {
        if (++calls > 1) throw new Error("duplicate acquisition");
        if (cancel) controller.abort();
      }, controller.signal,
    );
    expect(JSON.parse(result).error.code).toBe(cancel ? "WX_STALE" : "WX_UNAVAILABLE");
    expect(calls).toBe(1);
  }
});

test("regional WX requests only the pinned time and requested regions, retaining station order", async () => {
  const run = "20260915210000";
  const initial = "2026-09-15T21:00:00Z";
  const end = "2026-09-16T09:00:00Z";
  const stations = [
    { latitude: 42.8, longitude: 141.7, time: initial },
    { latitude: 42.7, longitude: 143.2, time: initial },
    { latitude: 42.8, longitude: 143.0, time: initial },
  ];
  const paths: string[] = [];
  install(new MemoryCache(), async input => {
    const url = new URL(key(input));
    paths.push(url.pathname);
    const match = url.pathname.match(/\/wx\/20260915210000\/0\/(39|40)\/(catalog\.json|[a-f0-9]{64}\.npz)$/);
    if (!match) throw new Error("Unexpected WX request");
    if (match[2] === "catalog.json") {
      return new Response(JSON.stringify({ schema_version: 1, model: "MSM", asset,
        start: initial, end, region: Number(match[1]) }));
    }
    return new Response(Uint8Array.of(1, 2, 3, 4));
  });
  const sampled: number[] = [];
  const result = await acquireMoisture({ moisture: true, model: "MSM", run, stations },
    new LocalWeatherTransport(base), new AbortController().signal,
    async (_bytes, _asset, requested, region) => {
      sampled.push(region!);
      return requested.map(station => ({ levels: [{ height_gpm: 1000, temperature_k: 270,
        rh: station.longitude, reason: null }] }));
    }, [{ region: 39, legacy: false }, { region: 40, legacy: false }, { region: 40, legacy: false }]);
  expect(sampled).toEqual([39, 40]);
  expect(paths).toHaveLength(4);
  expect(result.stations.map(station => station.levels[0]?.rh)).toEqual(stations.map(s => s.longitude));
  expect(result.errors).toEqual([]);
});

for (const kyushuOnly of [true, false]) {
test(`missing regional WX can reuse ${kyushuOnly ? "Kyushu" : "national"} legacy window without changing Run`, async () => {
  const run = asset.run;
  const start = "2026-09-15T21:00:00Z";
  const end = "2026-09-16T09:00:00Z";
  const paths: string[] = [];
  install(new MemoryCache(), async input => {
    const path = new URL(key(input)).pathname;
    paths.push(path);
    if (path.includes("/39/") || path.includes("/16/")) return new Response("", { status: 404 });
    if (path.endsWith("catalog.json")) {
      return new Response(JSON.stringify({ schema_version: 1, model: "MSM", asset, start, end }));
    }
    return new Response(Uint8Array.of(1, 2, 3, 4));
  });
  const stations = [
    { latitude: 32, longitude: 131, time: start },
    { latitude: 42.8, longitude: 141.7, time: start },
    { latitude: 0, longitude: 0, time: start },
  ];
  const result = await acquireMoisture({ moisture: true, model: "MSM", run, stations },
    new LocalWeatherTransport(base), new AbortController().signal,
    async (_bytes, accepted, requested, region) => {
      expect(accepted.run).toBe(run);
      expect(requested).toEqual([stations[0], stations[1]]);
      expect(region).toBeUndefined();
      return requested.map(station => kyushuOnly && station.latitude > 40 ? { levels: [] } : ({ levels: [{ height_gpm: 1000, temperature_k: 270, rh: station.latitude, reason: null }] }));
    }, [{ region: 16, legacy: true }, { region: 39, legacy: true }, { region: null, legacy: false }]);
  expect(result.run).toBe(run);
  expect(paths).toHaveLength(4);
  expect(result.stations[0]?.levels[0]?.rh).toBe(32);
  expect(result.stations[1]?.levels[0]?.rh).toBe(kyushuOnly ? undefined : 42.8);
  expect(result.stations.slice(2)).toEqual([{ levels: [] }]);
  expect(result.errors).toEqual(kyushuOnly ? ["WX_OUTSIDE_COVERAGE", "WX_OUTSIDE_COVERAGE"] : ["WX_OUTSIDE_COVERAGE"]);
});
}

test.describe("wbQnhHalfUpCandidate", () => {
  const project = {
    selected_forecast_model: "MSM", selected_forecast_run_id: "20261227060000", weather_mode: "FORECAST",
    departure_airport_id: "RJFM", destination_airport_id: "RJAF", planned_departure_time_jst: "2026-12-28T00:30:00+09:00",
  } as const;
  const flight = { model: "MSM", runId: project.selected_forecast_run_id, etaUtc: "2026-12-27T17:00:00.000Z" } as const;
  const miyazaki = { id: "RJFM", latitudeDeg: 31.8772222222, longitudeDeg: 131.4486111111 };
  const matsumoto = { id: "RJAF", latitudeDeg: 36.1666666667, longitudeDeg: 137.9203333333 };
  const target = wbMslpTarget(project, flight, "departure", miyazaki);
  const sample: WbMslpSample = {
    model: "MSM", runId: flight.runId, airportId: miyazaki.id,
    latitudeDeg: miyazaki.latitudeDeg, longitudeDeg: miyazaki.longitudeDeg,
    validTimeUtc: "2026-12-27T15:30:00.000Z", usedTimesUtc: ["2026-12-27T15:00:00.000Z", "2026-12-27T16:00:00.000Z"],
    assetSha256: "3affa0281cfbd62263791b6a2e3198744dd8f71879e0977e2067411e31104f53", mslpPa: 102434.56709195503,
  };

  test("resolves departure and arrival QNH candidates across UTC date boundary and fractional seconds for a pinned MSM run", () => {
    expect(target).toMatchObject({ runId: flight.runId, airportId: "RJFM", validTimeUtc: sample.validTimeUtc });
    const nextDay = { ...flight, etaUtc: "2026-12-28T00:02:13.456Z" };
    expect(wbMslpTarget(project, nextDay, "arrival", matsumoto)).toEqual({
      model: "MSM", runId: flight.runId, airportId: "RJAF", latitudeDeg: matsumoto.latitudeDeg,
      longitudeDeg: matsumoto.longitudeDeg, validTimeUtc: nextDay.etaUtc,
    });
  });

  test("rejects FTD mode, GSM source, uncomputed state, mismatched run, and mismatched airport", () => {
    const ftd = wbMslpTarget({ ...project, weather_mode: "FTD" }, null, "departure", miyazaki);
    const gsmProject = { ...project, selected_forecast_model: "GSM" } as const;
    const gsm = wbMslpTarget(gsmProject, { ...flight, model: "GSM" }, "departure", miyazaki);
    expect(wbMslpTarget(gsmProject, null, "departure", miyazaki)).toEqual({
      source: "inapplicable", value: null, reason: "GSM",
    });
    for (const invalid of [ftd, gsm]) {
      expect(wbQnhHalfUpCandidate(invalid, sample)).toMatchObject({ source: "inapplicable", value: null });
    }
    for (const invalid of [
      wbMslpTarget(project, null, "departure", miyazaki),
      wbMslpTarget(project, { ...flight, runId: "20261227000000" }, "departure", miyazaki),
      wbMslpTarget(project, flight, "arrival", miyazaki),
      wbMslpTarget(project, { ...flight, etaUtc: "2026-12-27T17:00" }, "arrival", matsumoto),
    ]) expect(wbQnhHalfUpCandidate(invalid, sample)).toMatchObject({ source: "missing", value: null });
  });

  test("returns source-attributed estimated QNH values for the two measured MSM tiles (RJFM and RJAF)", () => {
    expect(wbQnhHalfUpCandidate(target, sample)).toEqual({
      source: "mslp-estimate", value: 30.25, hundredths: 3025, sample,
    });
    const other = wbMslpTarget(project, { ...flight, etaUtc: sample.validTimeUtc }, "arrival", matsumoto);
    const otherSample = {
      ...sample, airportId: matsumoto.id, latitudeDeg: matsumoto.latitudeDeg, longitudeDeg: matsumoto.longitudeDeg,
      assetSha256: "9af796a8fcbf39b884e23816c246c91c6eeb79d8e09df178ab496e4526fc3b29", mslpPa: 102050.4936929932,
    };
    expect(wbQnhHalfUpCandidate(other, otherSample)).toEqual({
      source: "mslp-estimate", value: 30.14, hundredths: 3014, sample: otherSample,
    });
    expect(wbQnhHalfUpCandidate(other, sample).value).toBeNull();
  });

  test("rounds estimated QNH values at exact decimal half-up boundaries", () => {
    const value = (mslpPa: number) => wbQnhHalfUpCandidate(target, { ...sample, mslpPa }).value;
    expect(value(100863.596364)).toBe(29.78);
    expect(value(100863.596365)).toBe(29.79);
    expect(value(100863.596366)).toBe(29.79);
  });

  test("uses a single slice at exact UTC hours and rejects interpolating across a missing hourly slice", () => {
    const onHour = { ...project, planned_departure_time_jst: "2026-12-28T00:00:00+09:00" };
    const exact = wbMslpTarget(onHour, flight, "departure", miyazaki);
    const validTimeUtc = sample.usedTimesUtc[0]!;
    const one = { ...sample, validTimeUtc, usedTimesUtc: [validTimeUtc], mslpPa: 102450.09921754694 };
    expect(wbQnhHalfUpCandidate(exact, one).value).toBe(30.25);
    for (const usedTimesUtc of [[], [validTimeUtc], [validTimeUtc, flight.etaUtc], [...sample.usedTimesUtc].reverse()]) {
      expect(wbQnhHalfUpCandidate(target, { ...sample, usedTimesUtc })).toMatchObject({ value: null, reason: "MSLP_TIME_GAP" });
    }
    expect(wbQnhHalfUpCandidate(exact, { ...one, usedTimesUtc: sample.usedTimesUtc }).value).toBeNull();
  });

  test("rejects stale responses, missing data, and invalid or non-finite values", () => {
    for (const change of [
      { runId: "20261227030000" }, { validTimeUtc: flight.etaUtc }, { longitudeDeg: 131.5 },
      { assetSha256: "" }, { mslpPa: NaN }, { mslpPa: Infinity }, { mslpPa: 0 }, { mslpPa: -1 },
    ]) expect(wbQnhHalfUpCandidate(target, { ...sample, ...change })).toMatchObject({ source: "missing", value: null });
    expect(wbQnhHalfUpCandidate(target, null).value).toBeNull();
    expect(wbQnhHalfUpCandidate(target, { reason: "OUTSIDE_COVERAGE" })).toEqual({
      source: "missing", value: null, reason: "OUTSIDE_COVERAGE",
    });
  });
});
