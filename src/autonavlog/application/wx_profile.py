"""Bounded, read-only route forecast samples using the existing GPV adapters."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from autonavlog.application.forecast_selection import select_forecast
from autonavlog.domain.enums import Availability, WeatherRequestKind
from autonavlog.domain.weather import (
    ForecastModel,
    ForecastRequirement,
    WeatherRequest,
)
from autonavlog.weather.local_forecast import LocalForecastWeather

WX_HEIGHTS_FT_MSL = tuple(range(1000, 11001, 1000))


class WxForecastStation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    time: datetime


class WxForecastInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stations: list[WxForecastStation] = Field(min_length=2, max_length=7)
    wind_stations: list[WxForecastStation] | None = Field(
        default=None, min_length=1, max_length=128
    )
    model: ForecastModel | None = None
    run: str | None = Field(default=None, pattern=r"^\d{14}$")


class WxWindSample(BaseModel):
    station: int
    altitude_ft_msl: int
    direction_from: float | None = None
    speed_kt: float | None = None
    reason: str | None = None


class WxForecastResult(BaseModel):
    model: ForecastModel
    run: str
    payload_sha256: str
    source: Literal["jma-gpv-weather"] = "jma-gpv-weather"
    stations: list[WxForecastStation]
    wind: list[WxWindSample]


def query_wx_profile(weather: LocalForecastWeather, request: WxForecastInput) -> WxForecastResult:
    # Whole-path coverage for model/Run selection; individual HGT/field gaps
    # remain blank below. Never advance a fixed NAV LOG or draft Run.
    stations = [*request.stations, *(request.wind_stations or [])]
    requirement = ForecastRequirement(
        valid_times_utc=tuple(station.time for station in stations),
        route_points=tuple((station.latitude, station.longitude) for station in stations),
        require_aloft_wind=True,
        require_aloft_temperature=True,  # v0.6.0 AloftQuery requires both
    )
    providers = weather.provider.models
    if request.run:
        model, run = request.model or "MSM", request.run
        providers[model].check_run(run, requirement)
    else:
        selected = select_forecast(providers, requirement)
        model, run = selected.model, selected.run_id
    source_hash = weather.clients[model].prepared_assets[run]
    wind_stations = request.wind_stations or request.stations
    queries = [
        WeatherRequest(request_id=f"{index}:{altitude}", kind=WeatherRequestKind.ALOFT,
                       latitude_deg=station.latitude, longitude_deg=station.longitude,
                       valid_time_utc=station.time, altitude_ft_msl=altitude)
        for index, station in enumerate(wind_stations)
        for altitude in WX_HEIGHTS_FT_MSL
    ]
    projected = providers[model].query_batch(run, queries)
    cells: list[WxWindSample] = []
    for result in projected:
        station, altitude = map(int, result.request_id.split(":"))
        values = result.values
        speed = values.get("wind_speed_kt")
        direction = values.get("wind_direction_deg_from")
        if (result.availability == Availability.AVAILABLE
                and isinstance(speed, (int, float)) and 0 <= speed < float("inf")
                and (speed == 0 or isinstance(direction, (int, float)) and 0 <= direction <= 360)):
            cells.append(WxWindSample(
                station=station, altitude_ft_msl=altitude, speed_kt=speed,
                direction_from=(
                    float(direction) if speed > 0 and isinstance(direction, (int, float)) else None
                ),
            ))
        else:
            cells.append(WxWindSample(
                station=station, altitude_ft_msl=altitude,
                reason=result.reason_code or "WIND_UNAVAILABLE",
            ))
    return WxForecastResult(model=model, run=run, payload_sha256=source_hash,
                            stations=request.stations, wind=cells)
