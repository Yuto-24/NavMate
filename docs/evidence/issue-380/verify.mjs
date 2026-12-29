import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import { loadPyodide } from "../../../web/node_modules/pyodide/pyodide.mjs";

const [wheel, compiled, cache] = process.argv.slice(2);
const { wbMslpTarget, wbQnhHalfUpCandidate } = createRequire(import.meta.url)(resolve(compiled));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const bytes = readFileSync(wheel);
assert.equal(sha(bytes), "117e9ed936bdff6e8384a44bdd8e4f2606645999ffc5c68b28227a7db847762b");
const lock = JSON.parse(readFileSync("web/node_modules/pyodide/pyodide-lock.json"));
const packages = ["numpy", "tzdata"];
for (const name of packages) {
  const pkg = lock.packages[name];
  assert.equal(sha(readFileSync(resolve(cache, pkg.file_name))), pkg.sha256);
}
const py = await loadPyodide({ indexURL: resolve(cache) + "/", packages });
py.FS.writeFile(basename(wheel), bytes);
py.globals.set("wheel", basename(wheel));
py.runPython(`
import json, sys
from dataclasses import replace
from datetime import datetime, timedelta, UTC
from hashlib import sha256
from pathlib import Path
sys.path.insert(0, wheel)
from jma_gpv_weather import Availability, MslpQuery, MsmPreparedData, RunId
from jma_gpv_weather import ForecastRequirements, MsmClient, WeatherVariable

def overlap(digest, narrow):
    tile = Path("tile.npz")
    data = MsmPreparedData.from_bytes(tile.read_bytes(), expected_sha256=digest)
    start = datetime(2026, 9, 16, 3, tzinfo=UTC)
    end = start + timedelta(hours=1)
    hour = (end - data.selection.run_utc) // timedelta(hours=1)
    original, = (f for f in data.selection.files if f.kind == "Lsurf")
    name = original.name.replace("00-15", f"{hour:02}-{hour:02}")
    extra = replace(original, name=name, url="https://fixture.invalid/" + name,
                    first_hour=hour, last_hour=hour)
    selection = replace(data.selection, files=(*data.selection.files, extra))
    data = replace(data, selection=selection, source_hashes={**data.source_hashes, extra.url: "a"*64})
    if narrow:
        req = ForecastRequirements((start, end), frozenset({WeatherVariable.SURFACE_TEMPERATURE}))
        forecast = MsmClient("unused").prepare_run(RunId(selection.run_utc), req,
            available_runs=(replace(selection, files=(original,)),), prepared_data=data)
        assert forecast.selection.files == (original,)
        data = MsmPreparedData.from_forecast(forecast)
    payload = data.to_bytes()
    tile.write_bytes(payload)
    return sha256(payload).hexdigest()

def iso(time):
    return datetime.fromisoformat(time).astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def query(request, digest):
    t = json.loads(request)
    data = MsmPreparedData.from_bytes(Path("tile.npz").read_bytes(), expected_sha256=digest)
    run = RunId(datetime.strptime(t["runId"], "%Y%m%d%H%M%S").replace(tzinfo=UTC))
    result = data.query_mslp(MslpQuery(t["latitudeDeg"], t["longitudeDeg"],
                                       datetime.fromisoformat(t["validTimeUtc"]), run))
    if result.availability != Availability.AVAILABLE:
        assert not result.values
        if result.reason_code == "SOURCE_UNAVAILABLE":
            assert not result.provenance.source_urls and not result.provenance.source_hashes
        return json.dumps({"reason": result.reason_code})
    p = result.provenance
    trace = p.trace
    assert p.source_urls and all("Lsurf" in u and t["runId"] in u and p.source_hashes[u] != digest
                                 for u in p.source_urls)
    assert result.values["mslp_hpa"] == result.values["mslp_pa"] / 100
    return json.dumps(dict(model=trace["model"], runId=p.initial_time_utc.strftime("%Y%m%d%H%M%S"),
        airportId=t["airportId"], latitudeDeg=trace["latitude"], longitudeDeg=trace["longitude"],
        validTimeUtc=iso(trace["valid_time_utc"]), usedTimesUtc=list(map(iso, trace["used_times_utc"])),
        mslpPa=result.values["mslp_pa"], assetSha256=digest))
`);
const query = py.globals.get("query");
const overlap = py.globals.get("overlap");
function candidateFor(target, digest) {
  return wbQnhHalfUpCandidate(target, JSON.parse(query(JSON.stringify(target), digest)));
}
const feed = "tests/fixtures/msm-portable/";
const { assets } = JSON.parse(readFileSync(feed + "catalog.json"));
const airports = [
  { id: "RJFM", latitudeDeg: 31.8772222222, longitudeDeg: 131.4486111111 },
  { id: "RJFS", latitudeDeg: 33.1497222222, longitudeDeg: 130.3022222222 },
];
for (const [runId, etaUtc, pa, hundredths] of [
  ["20260915210000", "2026-09-16T03:50:57.629Z", [101403.44571036019, 101412.63791714243], [2994, 2995]],
  ["20260915180000", "2026-09-16T03:51:00.523Z", [101368.71670645394, 101408.65748432341], [2993, 2995]],
]) {
  const asset = assets.find(a => a.run === runId);
  assert.equal(asset.file, asset.sha256 + ".npz");
  const payload = readFileSync(feed + asset.file);
  assert.equal(payload.length, asset.bytes);
  py.FS.writeFile("tile.npz", payload);
  const project = { weather_mode: "FORECAST", selected_forecast_model: "MSM", selected_forecast_run_id: runId,
    departure_airport_id: "RJFM", destination_airport_id: "RJFS", planned_departure_time_jst: "2026-09-16T12:00:00+09:00" };
  const flight = { model: "MSM", runId, etaUtc };
  for (const [i, end] of ["departure", "arrival"].entries()) {
    const target = wbMslpTarget(project, flight, end, airports[i]);
    const candidate = candidateFor(target, asset.sha256);
    assert.equal(candidate.source, "mslp-estimate");
    assert.equal(candidate.hundredths, hundredths[i]);
    assert.equal(candidate.value, hundredths[i] / 100);
    assert.equal(candidate.sample.assetSha256, asset.sha256);
    assert.ok(Math.abs(candidate.sample.mslpPa - pa[i]) < 1e-8);
    console.log(runId, target.airportId, target.validTimeUtc, candidate.sample.mslpPa, candidate.value);
    for (const [change, reason] of [
      [{ runId: "20260915150000" }, "RUN_MISMATCH"],
      [{ latitudeDeg: 36.1666666667, longitudeDeg: 137.9203333333 }, "LOCATION_NOT_PREPARED"],
      [{ validTimeUtc: "2026-09-16T07:00:00.000Z" }, "TIME_OUTSIDE_COVERAGE"],
    ]) {
      assert.deepEqual(candidateFor({ ...target, ...change }, asset.sha256), { source: "missing", reason, value: null });
    }
  }
  for (const narrow of [false, true]) {
    py.FS.writeFile("tile.npz", payload);
    const digest = overlap(asset.sha256, narrow);
    const departure = wbMslpTarget(project, flight, "departure", airports[0]);
    const arrival = wbMslpTarget(project, flight, "arrival", airports[1]);
    assert.equal(candidateFor(departure, digest).hundredths, hundredths[0]);
    assert.deepEqual(candidateFor(arrival, digest), { source: "missing", reason: "SOURCE_UNAVAILABLE", value: null });
  }
}
overlap.destroy();
py.FS.writeFile("tile.npz", readFileSync("tests/fixtures/wx-moisture/msm.npz"));
const missing = candidateFor({
  model: "MSM", runId: "20260912000000", latitudeDeg: 32, longitudeDeg: 131.1,
  airportId: "fixture", validTimeUtc: "2026-09-12T03:00:00.000Z",
}, "77f813f327d03e6d23458cf5888f05ad32d6f1a8427242ca07243d66ae7eb0c1");
assert.deepEqual(missing, { source: "missing", reason: "DATA_NOT_PREPARED", value: null });
query.destroy();
