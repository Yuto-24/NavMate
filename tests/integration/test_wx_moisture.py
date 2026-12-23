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


def test_restore_only_retained_wind_runs_with_intact_window_inventory(tmp_path, monkeypatch):
    from scripts.static_ops import operations

    (tmp_path / "catalog.json").write_text(json.dumps({"assets": [{"run": RUN}]}))
    source = {}
    inventory = {}
    payload = (FIXTURES / "msm.npz").read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    asset = {"run": RUN, "bytes": len(payload), "file": f"{digest}.npz", "sha256": digest}
    for run, first in [(RUN, 0), (RUN, 12), ("20260911000000", 0)]:
        prefix = f"weather/msm/wx/{run}/{first}/"
        index = json.dumps({"model": "MSM", "asset": asset}).encode()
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


@pytest.mark.parametrize("model,regional,explicit,expected", [
    ("MSM", True, False, "national"), ("MSM", False, False, "default"),
    ("MSM", True, True, "explicit"), ("GSM", False, False, "default"),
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
    monkeypatch.setattr(prepare_wx_feed, "write_window",
                        lambda root, model, bounds, *args: observed.append(bounds))
    custom = Bounds(32, 33, 130, 131)
    assert prepare_wx_feed.generate(tmp_path, tmp_path, model, {RUN},
                                    custom if explicit else None) == 0
    expected_bounds = {"national": DOMAIN, "default": Bounds(), "explicit": custom}[expected]
    assert observed and all(bounds == expected_bounds for bounds in observed)
