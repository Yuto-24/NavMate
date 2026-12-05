"""Offline dew-point depression preview (isolated jma-gpv-weather 0.7.0 environment)."""

from __future__ import annotations

import argparse
import json
import math
import shutil
from datetime import UTC, datetime, timedelta
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from jma_gpv_weather import (
    Bounds,
    ForecastRequirements,
    HumidityProfileQuery,
    MsmClient,
    RunId,
    WeatherVariable,
)
from jma_gpv_weather.msm.spec import (
    LEVELS_HPA,
    parse_listing,
    required_valid_times,
    select_compatible_runs,
)
from jma_gpv_weather.wx import _sample

INIT = datetime(2026, 12, 1, 9, tzinfo=UTC)
RUN = INIT.strftime("%Y%m%d%H%M%S")
DIRECTORY = "https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/original/2026/12/01"


def prepare(raw: Path, through_hour: int) -> Any:
    names = ("L-pall_FH00-15", "Lsurf_FH00-15", "L-pall_FH18-33", "Lsurf_FH16-33")
    paths = [raw / f"Z__C_RJTD_{RUN}_MSM_GPV_Rjp_{suffix}_grib2.bin" for suffix in names]
    paths = [path for path in paths if path.is_file()]
    cache = raw / "cache"
    raw_cache = cache / "raw" / RUN
    raw_cache.mkdir(parents=True, exist_ok=True)
    for path in paths:
        target = raw_cache / path.name
        if not target.exists():
            shutil.copyfile(path, target)
    files = parse_listing(" ".join(path.name for path in paths), DIRECTORY)
    requirements = ForecastRequirements(
        tuple(INIT + timedelta(hours=hour) for hour in range(through_hour + 1)),
        frozenset({WeatherVariable.PRESSURE_RELATIVE_HUMIDITY, WeatherVariable.ALOFT_TEMPERATURE}),
    )
    available = select_compatible_runs(files, requirements)
    if not available:
        raise ValueError("Archived GRIBs do not cover the requested preview window")
    return MsmClient(cache, Bounds()).prepare_run(RunId(INIT), requirements, available)


def dew_point_spread(temperature_k: float, rh: float) -> float | None:
    """Approximate water dew point from MSM's water/mixed/ice-referenced RH."""
    temperature = temperature_k - 273.15
    if not (-40 <= temperature <= 60 and 0 < rh <= 100):
        return None
    # Alduchov & Eskridge (1996), water and ice Magnus approximations.
    water = 6.1094 * math.exp(17.625 * temperature / (243.04 + temperature))
    ice = 6.1121 * math.exp(22.587 * temperature / (273.86 + temperature))
    # JMA R6 §4.5 table 4.5.2: blend the two saturation references between -15 and 0 C.
    ice_fraction = min(1, max(0, -temperature / 15))
    vapor_pressure = rh / 100 * (water * (1 - ice_fraction) + ice * ice_fraction)
    gamma = math.log(vapor_pressure / 6.1094)
    td = 243.04 * gamma / (17.625 - gamma)
    return max(0, temperature - td) if td >= -40 else None


def dew_point(forecast: Any, request: dict[str, Any]) -> dict[str, Any]:
    stations = request.get("stations")
    if request.get("model") != "MSM" or request.get("run") != RUN:
        return {"model": "MSM", "run": RUN, "stations": []}
    if not isinstance(stations, list) or not 2 <= len(stations) <= 7:
        raise ValueError("Invalid station count")
    samples = []
    for station in stations:
        valid = datetime.fromisoformat(station["time"])
        latitude, longitude = float(station["latitude"]), float(station["longitude"])
        if valid.utcoffset() is None or not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            raise ValueError("Invalid station")
        query = HumidityProfileQuery(latitude, longitude, valid, LEVELS_HPA)
        result = forecast.query(query)
        needed = required_valid_times(ForecastRequirements(
            (valid,), frozenset({WeatherVariable.ALOFT_TEMPERATURE})))
        times = needed.get("L-pall", ())
        levels = []
        for level in result.levels:
            height = level.values.get("geopotential_height_gpm")
            relative = level.values.get("relative_humidity_percent")
            temperature_k = None
            if times and level.availability == "available":
                temperature_k, _, _ = _sample(
                    forecast.pressure, "tmp", level.values["pressure_hpa"], times, query
                )
            spread = (
                dew_point_spread(temperature_k, relative)
                if temperature_k is not None and relative is not None else None
            )
            levels.append({
                "height_ft_msl": float(height) / 0.3048
                    if isinstance(height, (int, float)) and math.isfinite(height) else None,
                "spread_c": spread,
                "temperature_c": (
                    float(temperature_k) - 273.15 if temperature_k is not None else None
                ),
            })
        samples.append({"levels": levels})
    return {"model": "MSM", "run": RUN, "stations": samples}


class PreviewHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, forecast: Any, **kwargs: Any) -> None:
        self.forecast = forecast
        super().__init__(*args, **kwargs)

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/_wx-preview/dew-point":
            self.send_error(404)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 16384 or self.headers.get_content_type() != "application/json":
                raise ValueError("Invalid request")
            document = json.loads(self.rfile.read(size))
            if not isinstance(document, dict):
                raise ValueError("Invalid request document")
            response = json.dumps(dew_point(self.forecast, document), allow_nan=False).encode()
        except (ValueError, TypeError, KeyError):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--site", required=True, type=Path)
    parser.add_argument("--port", type=int, default=43687)
    parser.add_argument("--through-hour", type=int, choices=(15, 18), default=18)
    args = parser.parse_args()
    forecast = prepare(args.archive, args.through_hour)
    handler = partial(PreviewHandler, forecast=forecast, directory=str(args.site))
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"Archived MSM {RUN} UTC: http://127.0.0.1:{args.port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
