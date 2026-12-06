"""WX read-only forecast queries against real historical portable MSM."""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

from autonavlog.local import LocalWxProfileApplication

FEED = Path(__file__).resolve().parents[1] / "fixtures/msm-portable"


def _catalog() -> dict:
    now = datetime.now(UTC)
    value = json.loads((FEED / "catalog.json").read_text())
    return value | {
        "generated_at": (now - timedelta(seconds=1)).isoformat(),
        "expires_at": (now + timedelta(hours=1)).isoformat(),
    }


def _input(run: str | None = None) -> dict:
    return {
        "stations": [
            {"latitude": 31.877, "longitude": 131.448, "time": "2026-09-16T03:00:00Z"},
            {"latitude": 32.2, "longitude": 131.2, "time": "2026-09-16T03:20:00Z"},
        ],
        "model": "MSM" if run else None,
        "run": run,
    }


def _state() -> tuple[LocalWxProfileApplication, dict]:
    app = LocalWxProfileApplication()
    catalog = _catalog()
    assert json.loads(app.weather_catalog("MSM", json.dumps(catalog), current=True)) == {}
    return app, catalog


def test_pinned_wx_retains_exact_older_run_and_provenance() -> None:
    app, catalog = _state()
    run = "20260915180000"
    asset = next(item for item in catalog["assets"] if item["run"] == run)
    assert json.loads(app.query(_input(run)))["weather_request"]["asset"] == asset
    response = app.accept_weather("MSM", (FEED / asset["file"]).read_bytes(), asset["sha256"])
    assert json.loads(response) == {}
    result = json.loads(app.query(_input(run)))
    assert (result["model"], result["run"], result["payload_sha256"]) == (
        "MSM", run, asset["sha256"],
    )
    assert result["source"] == "jma-gpv-weather"
    assert len(result["wind"]) == 22
    assert {cell["altitude_ft_msl"] for cell in result["wind"]} == set(range(1000, 11001, 1000))
    assert len({cell["speed_kt"] for cell in result["wind"]}) > 10


def test_wx_samples_wind_at_an_independent_midpoint() -> None:
    app, catalog = _state()
    run = "20260915180000"
    asset = next(item for item in catalog["assets"] if item["run"] == run)
    raw_asset = (FEED / asset["file"]).read_bytes()
    assert json.loads(app.accept_weather("MSM", raw_asset, asset["sha256"])) == {}
    request = _input(run)
    base = json.loads(app.query(request))
    request["wind_stations"] = [
        {"latitude": 32.02, "longitude": 131.31, "time": "2026-09-16T03:10:00Z"},
    ]
    result = json.loads(app.query(request))
    assert result["stations"] == base["stations"]
    assert result["run"] == run
    assert len(result["wind"]) == 11
    assert all(cell["station"] == 0 and cell["speed_kt"] is not None for cell in result["wind"])
    assert result["wind"] != base["wind"][:11]


def test_pinned_wx_fit_failure_never_changes_run_or_model() -> None:
    app, catalog = _state()
    run = "20260915180000"
    asset = next(item for item in catalog["assets"] if item["run"] == run)
    app.weather_failed("MSM", asset["sha256"], "WEATHER_SOURCE_UNAVAILABLE", "offline")
    result = json.loads(app.query(_input(run)))
    assert result == {"error": {"code": "WEATHER_SOURCE_UNAVAILABLE"}}


def test_wx_validates_bounded_geometry_and_time() -> None:
    app = LocalWxProfileApplication()
    data = _input()
    data["stations"][0]["time"] = "2026-09-16T03:00:00"
    assert json.loads(app.query(data)) == {"error": {"code": "WX_UNAVAILABLE"}}
    data = _input()
    data["stations"] *= 4
    assert json.loads(app.query(data)) == {"error": {"code": "WX_UNAVAILABLE"}}
