"""Run-pinned, independently downloadable humidity and temperature windows."""

from __future__ import annotations

import json
import os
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
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from autonavlog.application.wx_profile import WxForecastStation
from autonavlog.domain.weather import ForecastModel
from autonavlog.weather.local_msm import PreparedAsset
from autonavlog.weather.msm_regions import REGION_COUNT, region_for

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
    region: int | None = Field(default=None, ge=0, lt=REGION_COUNT)


def station_coverage_json(stations: str) -> str:
    from autonavlog.weather.msm_grid import DOMAIN

    legacy = DOMAIN

    def coverage(station: dict[str, Any]) -> dict[str, int | bool | None]:
        point = WxForecastStation.model_validate(station)
        try:
            region = region_for(point.latitude, point.longitude)
        except ValueError:
            region = None
        legacy_covered = (
            legacy.lat_min <= point.latitude <= legacy.lat_max
            and legacy.lon_min <= point.longitude <= legacy.lon_max
        )
        return {"region": region, "legacy": legacy_covered}
    return json.dumps([coverage(station) for station in json.loads(stations)])


def prepare_window(
    model: ForecastModel, run: str, payload: bytes, sha256: str, stations: list[dict[str, Any]],
    region: int | None = None,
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
    if region is not None:
        if model != "MSM" or not 0 <= region < REGION_COUNT:
            raise ValueError("Invalid WX region")
        if any(region_for(s.latitude, s.longitude) != region for s in parsed):
            raise ValueError("WX stations do not belong to region")
        from autonavlog.weather.msm_grid import validate_grid
        validate_grid(data, region)
    if any(station.time.tzinfo is None for station in parsed):
        raise ValueError("WX station time requires a timezone")
    requirements = ForecastRequirements(tuple(s.time for s in parsed), WX_VARIABLES)
    forecast = client().prepare_run(
        selected, requirements, available_runs=(data.selection,), prepared_data=data
    )

    legacy_grids = None
    if model == "MSM" and region is None:
        legacy_grids = []
        for records in (data.surface, data.pressure):
            if records:
                _, lat, lon = next(iter(records.values()))
                legacy_grids.append((float(lat.min()), float(lat.max()),
                                     float(lon.min()), float(lon.max())))

    def sample(start: int, end: int) -> str:
        samples: list[dict[str, Any]] = []
        for station in parsed[start:end]:
            if legacy_grids is not None and not all(
                south <= station.latitude <= north and west <= station.longitude <= east
                for south, north, west, east in legacy_grids
            ):
                samples.append({"levels": []})
                continue
            samples.append(sample_station(forecast, station))
        return json.dumps(samples, allow_nan=False)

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
    model: ForecastModel, run: str, payload: Any, sha256: str, stations: str,
    region: int | None = None,
) -> Callable[[int, int], str]:
    return prepare_window(model, run, bytes(payload.to_py()), sha256, json.loads(stations), region)


def copy_windows(
    feed: Path, destination: Path, model: str, runs: set[str],
    *, msm_source_hashes: dict[str, dict[str, str]] | None = None,
) -> None:
    """Stage only verified windows for retained wind Runs into the Static app."""
    import hashlib
    import logging

    for run in runs:
        run_folder = Path(os.path.abspath(feed / "wx" / run))
        manifests = list(run_folder.glob("*/catalog.json"))
        if model == "MSM":
            manifests.extend(run_folder.glob("*/*/catalog.json"))
        for manifest in manifests:
            parts = manifest.relative_to(run_folder).parts
            first = parts[0]
            if first not in {str(hour) for hour in range(0, 265, 12)}:
                continue
            region = None
            if len(parts) == 3:
                if parts[1] not in {str(index) for index in range(REGION_COUNT)}:
                    continue
                region = int(parts[1])
            try:
                if manifest.resolve() != manifest or manifest.stat().st_size > 4096:
                    raise ValueError("Invalid WX manifest path or size")
                raw = manifest.read_bytes()
                window = MoistureWindow.model_validate_json(raw)
                asset = window.asset
                source = manifest.parent / asset.file
                if (
                    window.model != model
                    or window.region != region
                    or asset.run != run
                    or source.is_symlink()
                    or source.stat().st_size != asset.bytes
                    or asset.bytes > 25 * 1024**2
                ):
                    raise ValueError("WX asset identity or size mismatch")
                payload = source.read_bytes()
                if hashlib.sha256(payload).hexdigest() != asset.sha256:
                    raise ValueError("WX digest mismatch")
                if msm_source_hashes is not None and model == "MSM":
                    # The optional generator can time out before replacing an old window.
                    # Never publish stale source data beside the current regional wind Run.
                    data = MsmPreparedData.from_bytes(payload, expected_sha256=asset.sha256)
                    expected = msm_source_hashes.get(run)
                    if (not expected or data.source_hashes != expected
                            or str(RunId(data.selection.run_utc)) != run):
                        raise ValueError("WX source differs from wind Run")
                    if region is not None:
                        from autonavlog.weather.msm_grid import validate_grid
                        validate_grid(data, region)
                folder = destination / "wx" / run / first
                if region is not None:
                    folder /= str(region)
                folder.mkdir(parents=True, exist_ok=True)
                (folder / asset.file).write_bytes(payload)
                (folder / "catalog.json").write_bytes(raw)
            except (ValueError, OSError) as error:
                logging.warning("Skipping unavailable %s WX %s FH%s: %s", model, run, first, error)
