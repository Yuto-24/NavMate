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

from autonavlog.domain.weather import ForecastModel
from autonavlog.weather.gsm_catalog import GsmCatalog
from autonavlog.weather.local_msm import PreparedAsset, RegionalAsset, WeatherCatalog
from autonavlog.weather.msm_grid import DOMAIN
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
    payload = codec.from_forecast(forecast).to_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if len(payload) > 25 * 1024**2:
        raise ValueError("WX window exceeds the Static asset limit")
    codec.from_bytes(payload, expected_sha256=digest)
    asset = PreparedAsset(run=str(run), file=f"{digest}.npz", sha256=digest, bytes=len(payload))
    window = MoistureWindow(
        schema_version=1, model=model, asset=asset, start=min(times), end=max(times)
    )
    folder = root / "wx" / str(run) / str(first)
    folder.mkdir(parents=True, exist_ok=True)
    atomic_write(folder / asset.file, payload)
    atomic_write(folder / "catalog.json", window.model_dump_json().encode())


def generate(
    feed: Path, cache: Path, model: ForecastModel, runs: set[str], bounds: Bounds | None = None
) -> int:
    catalog = json.loads((feed / "catalog.json").read_bytes())
    schema = GsmCatalog if model == "GSM" and catalog.get("schema_version") == 2 else WeatherCatalog
    assets = schema.model_validate(catalog).assets
    if model == "MSM":
        # Finish the newest optional Run first within the existing time limit.
        assets = sorted(assets, key=lambda asset: asset.run, reverse=True)
    default_bounds = bounds or Bounds()
    codec, client = (
        (MsmPreparedData, MsmClient(cache, default_bounds))
        if model == "MSM"
        else (GsmPreparedData, GsmClient(cache, default_bounds))
    )
    national_client = MsmClient(cache, DOMAIN) if model == "MSM" and bounds is None else client
    failed = 0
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
        for first in range(begin // 12 * 12, end + 1, 12):
            # Include the upper endpoint for fractional passage times. GSM wind
            # windows contain the interpolation endpoint beyond their last_hour.
            hours = range(max(begin, first), min(first + 12, last_endpoint) + 1)
            try:
                write_window(
                    feed,
                    model,
                    national_client if isinstance(asset, RegionalAsset) else client,
                    selection,
                    [initial + timedelta(hours=h) for h in hours],
                    first,
                )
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
