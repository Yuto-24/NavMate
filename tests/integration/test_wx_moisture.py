"""Run-pinned public pressure-level queries and optional Static staging."""
import hashlib
import json
from pathlib import Path

import pytest

from autonavlog.weather.wx_moisture import copy_windows, prepare_window

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures/wx-moisture"
RUN = "20260912000000"
STATION = {"latitude": 32.0, "longitude": 131.1, "time": "2026-09-12T03:00:00Z"}


@pytest.mark.parametrize(("model", "rh", "kelvin"), [
    ("MSM", 80.057825, 298.642603), ("GSM", 81.652493, 298.931909),
])
def test_wx_native_levels_and_missing_surface(model, rh, kelvin):
    raw = (FIXTURES / f"{model.lower()}.npz").read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    sample = prepare_window(model, RUN, raw, digest, [STATION] * 2)
    [station] = json.loads(sample(1, 2))
    below, first, *_ = station["levels"]
    assert below["reason"] == "BELOW_MODEL_SURFACE"
    assert below["temperature_k"] is below["rh"] is None
    assert first["temperature_k"] == pytest.approx(kelvin)
    assert first["rh"] == pytest.approx(rh)
    with pytest.raises(ValueError, match="Run differs"):
        prepare_window(model, "20260912120000", raw, digest, [STATION])


def test_staging_skips_corrupt_optional_window_and_keeps_verified_neighbors(tmp_path):
    raw = (FIXTURES / "msm.npz").read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    name = f"{digest}.npz"
    feed = tmp_path / "feed"
    target = tmp_path / "staged"
    for first, body in [(0, raw), (12, b"x" * len(raw))]:
        folder = feed / "wx" / RUN / str(first)
        folder.mkdir(parents=True)
        (folder / name).write_bytes(body)
        start = f"2026-09-12T{first:02d}:00:00Z"
        (folder / "catalog.json").write_text(json.dumps({
            "schema_version": 1, "model": "MSM", "start": start, "end": start,
            "asset": {"run": RUN, "bytes": len(raw), "file": name, "sha256": digest},
        }))
    copy_windows(feed, target, "MSM", {RUN})
    assert (target / "wx" / RUN / "0" / name).read_bytes() == raw
    assert not (target / "wx" / RUN / "12").exists()


def test_staging_keeps_legacy_partial_grid_with_matching_wind_source(tmp_path):
    from jma_gpv_weather import MsmPreparedData

    raw = (FIXTURES / "msm.npz").read_bytes()
    data = MsmPreparedData.from_bytes(raw)
    digest = hashlib.sha256(raw).hexdigest()
    name = f"{digest}.npz"
    feed = tmp_path / "feed"
    # The legacy partial grid is valid, but cannot be labeled as Hokkaido region 39.
    for region in (None, 39):
        folder = feed / "wx" / RUN / "0"
        if region is not None:
            folder /= str(region)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(raw)
        (folder / "catalog.json").write_text(json.dumps({
            "schema_version": 1, "model": "MSM",
            "start": "2026-09-12T00:00:00Z", "end": "2026-09-12T00:00:00Z",
            "asset": {"run": RUN, "bytes": len(raw), "file": name, "sha256": digest},
            **({"region": region} if region is not None else {}),
        }))
    target = tmp_path / "published"
    copy_windows(feed, target, "MSM", {RUN}, msm_source_hashes={RUN: data.source_hashes})
    assert (target / "wx" / RUN / "0" / name).read_bytes() == raw
    assert not (target / "wx" / RUN / "0" / "39").exists()
    incompatible = tmp_path / "incompatible"
    copy_windows(feed, incompatible, "MSM", {RUN},
                 msm_source_hashes={RUN: {"changed": "0" * 64}})
    assert not list(incompatible.rglob("catalog.json"))


def test_restore_only_retained_wind_runs_with_intact_window_inventory(tmp_path, monkeypatch):
    from scripts.static_ops import operations

    (tmp_path / "catalog.json").write_text(json.dumps({"assets": [{"run": RUN}]}))
    source = {}
    inventory = {}
    payload = (FIXTURES / "msm.npz").read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    asset = {"run": RUN, "bytes": len(payload), "file": f"{digest}.npz", "sha256": digest}
    for run, first, region in [(RUN, 0, None), (RUN, 12, None), (RUN, 0, 39),
                               (RUN, 12, 40), ("20260911000000", 0, None)]:
        prefix = f"weather/msm/wx/{run}/{first}/"
        if region is not None:
            prefix += f"{region}/"
        index = json.dumps({"model": "MSM", "asset": asset,
                            **({"region": region} if region is not None else {})}).encode()
        for name, raw in [("catalog.json", index), (asset["file"], payload)]:
            inventory[prefix + name] = {
                "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(),
            }
            source[prefix + name] = b"bad" if first == 12 and name.endswith(".npz") else raw
    source["release.json"] = json.dumps({"files": inventory}).encode()

    def fetch(url, limit):
        assert "20260911000000" not in url
        return source[url.removeprefix("https://example.com/")]

    monkeypatch.setattr(operations, "fetch", fetch)
    operations.restore_wx("https://example.com", tmp_path)
    assert (tmp_path / "wx" / RUN / "0" / asset["file"]).read_bytes() == payload
    assert not (tmp_path / "wx" / RUN / "12" / "catalog.json").exists()
    assert (tmp_path / "wx" / RUN / "0" / "39" / asset["file"]).read_bytes() == payload
    assert not (tmp_path / "wx" / RUN / "12" / "40" / "catalog.json").exists()



def test_station_regions_cover_hokkaido_and_shared_boundaries():
    from autonavlog.weather.wx_moisture import station_coverage_json

    stations = [{**STATION, "latitude": lat, "longitude": lon}
                for lat, lon in [(42.8, 141.7), (42.7, 143.2), (42.8, 143), (0, 0), (32, 131)]]
    assert json.loads(station_coverage_json(json.dumps(stations))) == [
        {"region": 39, "legacy": True}, {"region": 40, "legacy": True},
        {"region": 40, "legacy": True}, {"region": None, "legacy": False},
        {"region": 16, "legacy": True},
    ]


def test_nationwide_windows_crop_shared_grid_and_query_hokkaido(tmp_path):
    from datetime import datetime
    from types import SimpleNamespace

    import numpy as np
    from jma_gpv_weather import MsmPreparedData

    from autonavlog.weather.msm_grid import DOMAIN
    from scripts.prepare_wx_feed import write_regional_window

    raw = (FIXTURES / "msm.npz").read_bytes()
    fixture = MsmPreparedData.from_bytes(raw)
    def records(source, step):
        lat, lon = np.meshgrid(np.arange(952, 447, -step) / 20,
                              np.arange(1920, 2401, step) / 16, indexing="ij")
        return {key: (np.full(lat.shape, float(np.nanmean(values))), lat, lon)
                for key, (values, _, _) in source.items()}

    full = SimpleNamespace(selection=fixture.selection, source_hashes=fixture.source_hashes,
                           surface=records(fixture.surface, 1),
                           pressure=records(fixture.pressure, 2))
    calls = []
    def prepare(*args, **kwargs):
        calls.append((args, kwargs))
        return full
    valid = datetime.fromisoformat(STATION["time"])
    assert write_regional_window(tmp_path, SimpleNamespace(prepare_run=prepare),
                                 fixture.selection, [valid], 0, DOMAIN) == 0
    folder = tmp_path / "wx" / RUN / "0"
    assert len(list(folder.glob("*/catalog.json"))) == 49
    assert len(calls) == 1
    legacy = json.loads((folder / "catalog.json").read_text())
    assert "region" not in legacy
    asset = legacy["asset"]
    sample = prepare_window("MSM", RUN, (folder / asset["file"]).read_bytes(),
                            asset["sha256"], [{**STATION, "latitude": 42.8, "longitude": 141.7}])
    assert any(level["rh"] is not None for level in json.loads(sample(0, 1))[0]["levels"])
    for region, lat, lon in [(39, 42.8, 141.7), (40, 42.7, 143.2), (40, 42.8, 143)]:
        window = folder / str(region)
        index = json.loads((window / "catalog.json").read_text())
        assert index["region"] == region and index["model"] == "MSM"
        assert index["asset"]["run"] == RUN
        asset = index["asset"]
        payload = (window / asset["file"]).read_bytes()
        assert len(payload) == asset["bytes"] <= 25 * 1024**2
        sample = prepare_window("MSM", RUN, payload, asset["sha256"],
                                [{**STATION, "latitude": lat, "longitude": lon}], region)
        [response] = json.loads(sample(0, 1))
        assert any(level["rh"] is not None for level in response["levels"])
        with pytest.raises(ValueError, match="region"):
            prepare_window("MSM", RUN, payload, asset["sha256"], [STATION], region)

    from jma_gpv_weather import MsmClient

    from scripts.prepare_wx_feed import reusable_msm_window

    class OfflineClient(MsmClient):
        def prepare_run(self, *args, **kwargs):
            assert kwargs.get("prepared_data") is not None
            return super().prepare_run(*args, **kwargs)

    client = OfflineClient(tmp_path, DOMAIN)
    valid_args = (tmp_path, client, fixture.selection, [valid], 0)
    assert reusable_msm_window(*valid_args, None, fixture.source_hashes) is not None
    assert reusable_msm_window(*valid_args, 39, fixture.source_hashes) is not None
    relative = Path(__import__("os").path.relpath(tmp_path))
    assert reusable_msm_window(
        relative, *valid_args[1:], 39, fixture.source_hashes
    ) is not None
    assert reusable_msm_window(*valid_args, 39, {}) is None
    assert reusable_msm_window(*valid_args, 0, {}) is None
    manifest = folder / "39" / "catalog.json"
    raw_catalog = manifest.read_bytes()
    altered = json.loads(raw_catalog)
    altered["asset"]["bytes"] += 1
    manifest.write_text(json.dumps(altered))
    assert reusable_msm_window(*valid_args, 39, fixture.source_hashes) is None
    manifest.write_bytes(raw_catalog)

    staged = tmp_path / "published"
    copy_windows(tmp_path, staged, "MSM", {RUN}, msm_source_hashes={RUN: fixture.source_hashes})
    assert len(list((staged / "wx" / RUN / "0").glob("*/catalog.json"))) == 49
    incompatible = tmp_path / "incompatible"
    copy_windows(tmp_path, incompatible, "MSM", {RUN},
                 msm_source_hashes={RUN: {"changed": "0" * 64}})
    assert not list(incompatible.rglob("catalog.json"))
    assert manifest.is_file()  # The previous data remains intact, but cannot be published.


def test_regional_windows_reuse_run_and_select_only_requested_records(tmp_path, monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace

    from jma_gpv_weather import Bounds, MsmPreparedData

    from scripts import prepare_wx_feed

    fixture = MsmPreparedData.from_bytes((FIXTURES / "msm.npz").read_bytes())
    initial = fixture.selection.run_utc
    early, late = initial + timedelta(hours=3), initial + timedelta(hours=15)
    records = {(time, "rh"): object() for time in (early, late)}
    full = SimpleNamespace(surface=records, pressure=records, selection=fixture.selection,
                           source_hashes=fixture.source_hashes)
    monkeypatch.setattr(prepare_wx_feed, "crop_records_at_bounds", lambda records, _: records)
    monkeypatch.setattr(prepare_wx_feed, "crop_records", lambda records, _: records)
    writes = []
    monkeypatch.setattr(prepare_wx_feed, "write_payload",
                        lambda _, model, run, times, first, data, region, **kwargs:
                        writes.append((first, region, set(data.pressure), set(data.surface))))
    for first, time in [(0, early), (12, late)]:
        assert prepare_wx_feed.write_regional_window(
            tmp_path, None, fixture.selection, [time], first, Bounds(), full
        ) == 0
    assert len(writes) == 100
    assert all(p == s == {(early if first == 0 else late, "rh")}
               for first, _, p, s in writes)



def test_pooled_wx_fetch_preserves_size_limit_redirect_and_credentials():
    import httpx

    from scripts.static_ops.operations import StaticRedirectError, pooled_wx_fetch

    requests = []
    def reply(request):
        requests.append(request)
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"location": "https://example.net/"})
        return httpx.Response(200, stream=httpx.ByteStream(b"1234"),
                              headers={"set-cookie": "irrelevant=1"})

    with httpx.Client(transport=httpx.MockTransport(reply)) as client:
        assert pooled_wx_fetch(client, "https://example.com/wx", 4) == b"1234"
        assert pooled_wx_fetch(client, "https://example.com/wx", 4) == b"1234"
        assert all("cookie" not in r.headers for r in requests)
        with pytest.raises(ValueError, match="byte budget"):
            pooled_wx_fetch(client, "https://example.com/wx", 3)
        with pytest.raises(StaticRedirectError):
            pooled_wx_fetch(client, "https://example.com/redirect", 4)
        with pytest.raises(ValueError, match="credential-free"):
            pooled_wx_fetch(client, "https://user@example.com/wx", 4)


@pytest.mark.parametrize("model,regional,explicit,expected", [
    ("MSM", True, False, "national"), ("MSM", False, False, "default"),
    ("MSM", True, True, "explicit"), ("MSM", False, True, "explicit"),
    ("GSM", False, False, "default"), ("GSM", False, True, "explicit"),
])
def test_moisture_bounds_follow_regional_msm_wind(tmp_path, monkeypatch,
                                                  model, regional, explicit, expected):
    from types import SimpleNamespace

    from jma_gpv_weather import Bounds, MsmPreparedData

    from autonavlog.weather.msm_grid import DOMAIN
    from scripts import prepare_wx_feed

    fixture = MsmPreparedData.from_bytes((FIXTURES / "msm.npz").read_bytes())
    raw = b"fixture"
    digest = hashlib.sha256(raw).hexdigest()
    item = {"run": RUN, "file": f"{digest}.npz", "sha256": digest, "bytes": len(raw)}
    if regional:
        item["region"] = 39
    (tmp_path / item["file"]).write_bytes(raw)
    (tmp_path / "catalog.json").write_text(json.dumps({
        "schema_version": 1, "generated_at": "2026-09-12T00:00:00Z",
        "expires_at": "2026-09-12T01:00:00Z", "listings": {}, "assets": [item],
    }))
    monkeypatch.setattr(prepare_wx_feed, "MsmPreparedData",
                        SimpleNamespace(from_bytes=lambda *args, **kwargs: fixture))
    monkeypatch.setattr(prepare_wx_feed, "GsmPreparedData",
                        SimpleNamespace(from_bytes=lambda *args, **kwargs: fixture))
    monkeypatch.setattr(prepare_wx_feed, "MsmClient", lambda cache, bounds: bounds)
    monkeypatch.setattr(prepare_wx_feed, "GsmClient", lambda cache, bounds: bounds)
    observed = []
    monkeypatch.setattr(prepare_wx_feed, "write_regional_window",
                        lambda root, client, selection, valid, first, bounds, forecast:
                        observed.append(bounds) or 0)
    monkeypatch.setattr(prepare_wx_feed, "write_window",
                        lambda root, model, bounds, *args: observed.append(bounds))
    custom = Bounds(32, 33, 130, 131)
    assert prepare_wx_feed.generate(tmp_path, tmp_path, model, {RUN},
                                    custom if explicit else None) == 0
    expected_bounds = {"national": DOMAIN, "default": Bounds(), "explicit": custom}[expected]
    assert observed and all(bounds == expected_bounds for bounds in observed)



def test_generate_regional_msm_from_verified_retained_national(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from jma_gpv_weather import MsmPreparedData

    from scripts import prepare_wx_feed as wx

    fixture = MsmPreparedData.from_bytes((FIXTURES / "msm.npz").read_bytes())
    raw = b"wind"
    digest = hashlib.sha256(raw).hexdigest()
    item = {"run": RUN, "file": f"{digest}.npz", "sha256": digest, "bytes": len(raw), "region": 39}
    (tmp_path / item["file"]).write_bytes(raw)
    (tmp_path / "catalog.json").write_text(json.dumps({
        "schema_version": 1, "generated_at": "2026-09-12T00:00:00Z",
        "expires_at": "2026-09-12T01:00:00Z", "listings": {}, "assets": [item],
    }))
    monkeypatch.setattr(wx, "MsmPreparedData", SimpleNamespace(from_bytes=lambda *a, **k: fixture))

    def no_acquisition(*args, **kwargs):
        pytest.fail("retained windows must not acquire or decode GRIB")

    monkeypatch.setattr(wx, "MsmClient",
                        lambda *a: SimpleNamespace(prepare_run=no_acquisition))
    retained = object()
    monkeypatch.setattr(wx, "reusable_msm_window",
                        lambda root, client, selection, valid, first, region, hashes:
                        None if region == 40 else retained)
    writes = []
    monkeypatch.setattr(wx, "write_regional_window", lambda *args, **kwargs:
                        writes.append((args[-1], kwargs["regions"])) or 0)
    assert wx.generate(tmp_path, tmp_path, "MSM", {RUN}) == 0
    assert writes and all(value is retained and regions == [40] for value, regions in writes)
    writes.clear()
    monkeypatch.setattr(wx, "reusable_msm_window", lambda *args: retained)
    assert wx.generate(tmp_path, tmp_path, "MSM", {RUN}) == 0
    assert not writes


def test_legacy_kyushu_window_preserves_covered_station_in_mixed_route():
    raw = (FIXTURES / "msm.npz").read_bytes()
    sample = prepare_window("MSM", RUN, raw, hashlib.sha256(raw).hexdigest(),
                            [STATION, {**STATION, "latitude": 42.8, "longitude": 141.7}])
    covered, outside = json.loads(sample(0, 2))
    assert any(level["rh"] is not None for level in covered["levels"])
    assert outside == {"levels": []}



def test_legacy_window_checks_pressure_grid_boundary_not_only_surface():
    from jma_gpv_weather import MsmPreparedData

    fixture = MsmPreparedData.from_bytes((FIXTURES / "msm.npz").read_bytes())
    pressure = {key: (values[:-1, :], lat[:-1, :], lon[:-1, :])
                for key, (values, lat, lon) in fixture.pressure.items()}
    payload = MsmPreparedData(fixture.selection, fixture.surface, pressure,
                              fixture.source_hashes).to_bytes()
    edge = float(next(iter(fixture.surface.values()))[1][-1, 0])
    sample = prepare_window("MSM", RUN, payload, hashlib.sha256(payload).hexdigest(),
                            [STATION, {**STATION, "latitude": edge}])
    covered, outside = json.loads(sample(0, 2))
    assert any(level["rh"] is not None for level in covered["levels"])
    assert outside == {"levels": []}

def test_default_national_payload_rejects_partial_grid(tmp_path):
    from datetime import datetime

    from jma_gpv_weather import MsmPreparedData

    from scripts.prepare_wx_feed import write_payload

    fixture = MsmPreparedData.from_bytes((FIXTURES / "msm.npz").read_bytes())
    valid = datetime.fromisoformat(STATION["time"])
    with pytest.raises(ValueError, match="MSM grid differs"):
        write_payload(tmp_path, "MSM", RUN, [valid], 0, fixture, nationwide=True)
    assert not list(tmp_path.rglob("catalog.json"))
    # The existing explicitly bounded legacy flow is deliberately unchanged.
    write_payload(tmp_path, "MSM", RUN, [valid], 0, fixture)
    assert (tmp_path / "wx" / RUN / "0" / "catalog.json").is_file()
