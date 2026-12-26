"""Generate optional moisture windows from files used in a validated wind feed."""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
from datetime import timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile

from jma_gpv_weather import (
    Bounds,
    ForecastRequirements,
    GsmClient,
    GsmPreparedData,
    MsmClient,
    MsmPreparedData,
    RunId,
)
from jma_gpv_weather.gsm.spec import horizon as gsm_horizon
from jma_gpv_weather.msm.spec import required_valid_times

from autonavlog.domain.weather import ForecastModel
from autonavlog.weather.gsm_catalog import GsmCatalog
from autonavlog.weather.local_msm import PreparedAsset, RegionalAsset, WeatherCatalog
from autonavlog.weather.msm_grid import (
    DOMAIN,
    REGIONS,
    crop_records,
    crop_records_at_bounds,
    validate_grid,
)
from autonavlog.weather.wx_moisture import WX_VARIABLES, MoistureWindow


def atomic_write(path: Path, content: bytes) -> None:
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(content)
            temp.close()
            temporary.chmod(0o644)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def write_window(root: Path, model: ForecastModel, client, selection, times, first: int) -> None:
    run = RunId(selection.run_utc)
    req = ForecastRequirements(tuple(times), WX_VARIABLES)
    forecast = client.prepare_run(run, req, available_runs=(selection,))
    codec = MsmPreparedData if model == "MSM" else GsmPreparedData
    write_payload(root, model, str(run), times, first, codec.from_forecast(forecast))


def write_payload(root, model, run, times, first, data, region=None) -> None:
    codec = MsmPreparedData if model == "MSM" else GsmPreparedData
    payload = data.to_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if len(payload) > 25 * 1024**2:
        raise ValueError("WX window exceeds the Static asset limit")
    decoded = codec.from_bytes(payload, expected_sha256=digest)
    if region is not None:
        validate_grid(decoded, region)
    asset = PreparedAsset(run=run, file=f"{digest}.npz", sha256=digest, bytes=len(payload))
    window = MoistureWindow(
        schema_version=1, model=model, asset=asset, start=min(times), end=max(times), region=region
    )
    folder = root / "wx" / run / str(first)
    if region is not None:
        folder /= str(region)
    folder.mkdir(parents=True, exist_ok=True)
    atomic_write(folder / asset.file, payload)
    atomic_write(folder / "catalog.json", window.model_dump_json(exclude_none=True).encode())


def write_regional_window(
    root, client, selection, times, first, legacy_bounds, forecast=None
) -> int:
    run = RunId(selection.run_utc)
    req = ForecastRequirements(tuple(times), WX_VARIABLES)
    if forecast is None:
        forecast = client.prepare_run(run, req, available_runs=(selection,))
    needed = {t for group in required_valid_times(req).values() for t in group}
    surface_records = {key: record for key, record in forecast.surface.items() if key[0] in needed}
    pressure_records = {
        key: record for key, record in forecast.pressure.items() if key[0] in needed
    }
    failed = 0
    # The full-country decode is shared by all tiles. Keep the existing legacy
    # window for still-open previous app versions, without reacquiring GRIB.
    for region in (None, *range(len(REGIONS))):
        try:
            if region is None:
                surface = crop_records_at_bounds(surface_records, legacy_bounds)
                pressure = crop_records_at_bounds(pressure_records, legacy_bounds)
            else:
                surface = crop_records(surface_records, region)
                pressure = crop_records(pressure_records, region)
            data = MsmPreparedData(forecast.selection, surface, pressure, forecast.source_hashes)
            write_payload(root, "MSM", str(run), times, first, data, region)
        except Exception:
            logging.exception("WX unavailable: MSM %s FH%s region %s", run, first, region)
            failed += 1
    return failed


def generate(
    feed: Path, cache: Path, model: ForecastModel, runs: set[str], bounds: Bounds | None = None
) -> int:
    catalog = json.loads((feed / "catalog.json").read_bytes())
    schema = GsmCatalog if model == "GSM" and catalog.get("schema_version") == 2 else WeatherCatalog
    assets = schema.model_validate(catalog).assets
    if model == "MSM":
        assets = sorted(assets, key=lambda asset: asset.run, reverse=True)
    default_bounds = bounds or Bounds()
    codec, client = (
        (MsmPreparedData, MsmClient(cache, default_bounds))
        if model == "MSM"
        else (GsmPreparedData, GsmClient(cache, default_bounds))
    )
    failed = 0
    nationwide_client = MsmClient(cache, DOMAIN) if model == "MSM" else None
    processed_msm: set[str] = set()
    for asset in assets:
        item = asset.model_dump()
        run = item["run"]
        if runs and run not in runs:
            continue
        # All MSM regions share the same source files and forecast times.
        if model == "MSM":
            if run in processed_msm:
                continue
            processed_msm.add(run)
        wind = codec.from_bytes((feed / item["file"]).read_bytes(), expected_sha256=item["sha256"])
        initial = wind.selection.run_utc
        if str(RunId(initial)) != run:
            raise ValueError("Wind asset Run mismatch")
        times = sorted({key[0] for key in wind.surface})
        selection = wind.selection
        del wind
        if "first_hour" in item:
            begin, end = item["first_hour"], item["last_hour"]
        else:
            begin, end = (int((t - initial).total_seconds() // 3600) for t in (times[0], times[-1]))
        # A schema-2 GSM asset ending at 23h still needs the adjacent surface
        # endpoint at 24h. Restrict the final window to the official Run horizon.
        last_endpoint = min(end + 1, gsm_horizon(initial)) if "first_hour" in item else end
        regional_forecast = None
        if isinstance(asset, RegionalAsset):
            try:
                req = ForecastRequirements(
                    tuple(initial + timedelta(hours=h) for h in range(begin, end + 1)),
                    WX_VARIABLES,
                )
                regional_forecast = nationwide_client.prepare_run(
                    RunId(initial), req, available_runs=(selection,)
                )
            except Exception:
                # A missing field in one period must not discard other windows.
                logging.exception("WX full Run unavailable: MSM %s; retrying by window", run)
        for first in range(begin // 12 * 12, end + 1, 12):
            # Include the upper endpoint for fractional passage times. GSM wind
            # windows contain the interpolation endpoint beyond their last_hour.
            hours = range(max(begin, first), min(first + 12, last_endpoint) + 1)
            try:
                valid = [initial + timedelta(hours=h) for h in hours]
                if isinstance(asset, RegionalAsset):
                    failed += write_regional_window(
                        feed, nationwide_client, selection, valid, first, bounds or DOMAIN,
                        regional_forecast
                    )
                else:
                    write_window(feed, model, client, selection, valid, first)
            except Exception:
                logging.exception("WX unavailable: %s %s FH%s", model, run, first)
                failed += 1
    return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--model", choices=("MSM", "GSM"), required=True)
    parser.add_argument("--runs", nargs="+", default=[])
    parser.add_argument("--bounds", type=float, nargs=4)
    args = parser.parse_args()
    bounds = Bounds(*args.bounds) if args.bounds else None
    raise SystemExit(bool(generate(args.feed, args.cache, args.model, set(args.runs), bounds)))
