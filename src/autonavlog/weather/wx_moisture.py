"""Run-pinned, independently downloadable humidity and temperature windows."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import UTC
from pathlib import Path
from typing import Any, Literal

from jma_gpv_weather import (
    ForecastRequirements,
    GsmClient,
    GsmPreparedData,
    HumidityProfileQuery,
    MsmClient,
    MsmPreparedData,
    RunId,
    WeatherVariable,
)
from pydantic import AwareDatetime, BaseModel, ConfigDict

from autonavlog.application.wx_profile import WxForecastStation
from autonavlog.domain.weather import ForecastModel
from autonavlog.weather.local_msm import PreparedAsset

WX_VARIABLES = frozenset(
    {WeatherVariable.PRESSURE_RELATIVE_HUMIDITY, WeatherVariable.ALOFT_TEMPERATURE}
)


class MoistureWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1]
    model: ForecastModel
    asset: PreparedAsset
    start: AwareDatetime
    end: AwareDatetime


def prepare_window(
    model: ForecastModel, run: str, payload: bytes, sha256: str, stations: list[dict[str, Any]]
) -> Callable[[int, int], str]:
    if model not in {"MSM", "GSM"}:
        raise ValueError("Invalid WX model")
    if not 1 <= len(stations) <= 160:
        raise ValueError("Invalid WX station count")
    codec, client = (MsmPreparedData, MsmClient) if model == "MSM" else (GsmPreparedData, GsmClient)
    data = codec.from_bytes(payload, expected_sha256=sha256)
    selected = RunId(data.selection.run_utc)
    if str(selected) != run:
        raise ValueError("WX payload Run differs from wind")
    parsed = [WxForecastStation.model_validate(station) for station in stations]
    if any(station.time.tzinfo is None for station in parsed):
        raise ValueError("WX station time requires a timezone")
    requirements = ForecastRequirements(tuple(s.time for s in parsed), WX_VARIABLES)
    forecast = client().prepare_run(
        selected, requirements, available_runs=(data.selection,), prepared_data=data
    )

    def sample(start: int, end: int) -> str:
        return json.dumps(
            [sample_station(forecast, station) for station in parsed[start:end]], allow_nan=False
        )

    return sample


def sample_station(forecast: Any, station: WxForecastStation) -> dict[str, Any]:
    profile = forecast.query(
        HumidityProfileQuery(
            station.latitude,
            station.longitude,
            station.time.astimezone(UTC),
            include_temperature=True,
        )
    )
    levels = []
    for sample in profile.levels:
        available = sample.availability == "available"
        levels.append(
            {
                "height_gpm": sample.values.get("geopotential_height_gpm"),
                "rh": sample.values.get("relative_humidity_percent") if available else None,
                "temperature_k": sample.values.get("temperature_k") if available else None,
                "reason": sample.reason_code,
            }
        )
    return {"levels": levels}


def prepare_window_json(
    model: ForecastModel, run: str, payload: Any, sha256: str, stations: str
) -> Callable[[int, int], str]:
    return prepare_window(model, run, bytes(payload.to_py()), sha256, json.loads(stations))


def copy_windows(feed: Path, destination: Path, model: str, runs: set[str]) -> None:
    """Stage only verified windows for retained wind Runs into the Static app."""
    import hashlib
    import logging

    for run in runs:
        for manifest in (feed / "wx" / run).glob("*/catalog.json"):
            first = manifest.parent.name
            if not first.isascii() or not first.isdigit() or int(first) not in range(0, 265, 12):
                continue
            try:
                if manifest.resolve() != manifest or manifest.stat().st_size > 4096:
                    raise ValueError("Invalid WX manifest path or size")
                raw = manifest.read_bytes()
                window = MoistureWindow.model_validate_json(raw)
                asset = window.asset
                source = manifest.parent / asset.file
                if (
                    window.model != model
                    or asset.run != run
                    or source.is_symlink()
                    or source.stat().st_size != asset.bytes
                    or asset.bytes > 25 * 1024**2
                ):
                    raise ValueError("WX asset identity or size mismatch")
                payload = source.read_bytes()
                if hashlib.sha256(payload).hexdigest() != asset.sha256:
                    raise ValueError("WX digest mismatch")
                folder = destination / "wx" / run / first
                folder.mkdir(parents=True, exist_ok=True)
                (folder / asset.file).write_bytes(payload)
                (folder / "catalog.json").write_bytes(raw)
            except (ValueError, OSError) as error:
                logging.warning("Skipping unavailable %s WX %s FH%s: %s", model, run, first, error)
