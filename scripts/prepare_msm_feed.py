"""Produce a rolling MSM feed or explicit on-demand GSM feed via the upstream API.

This offline publisher has no HTTP endpoint and receives no Project data. Serve the
output as ordinary static files; the browser owns calculation and interpolation.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import perf_counter
from typing import Any
from urllib.error import HTTPError
from urllib.request import urlopen

from jma_gpv_weather import Bounds, ForecastRequirements, MsmClient, MsmPreparedData, RunId
from jma_gpv_weather import WeatherVariable as Variable
from jma_gpv_weather.msm.spec import MAX_FORECAST_HOURS

from autonavlog.weather.local_msm import PreparedAsset, RegionalAsset, WeatherCatalog
from autonavlog.weather.msm_grid import DOMAIN, REGIONS, crop_records, validate_grid
from autonavlog.weather.msm_regions import forecast_end


def forecast_requirements(start: datetime, hours: int) -> ForecastRequirements:
    return ForecastRequirements(
        tuple(start + timedelta(hours=index) for index in range(hours + 1)),
        frozenset({Variable.ALOFT_WIND, Variable.ALOFT_TEMPERATURE, Variable.SURFACE_TEMPERATURE}),
    )


def diagnostic_run_id(value: str | None) -> str | None:
    """Log only canonical Run IDs, never arbitrary CLI input."""
    if value is None or len(value) != 14 or not value.isascii() or not value.isdigit():
        return None
    try:
        datetime.strptime(value, "%Y%m%d%H%M%S")
    except ValueError:
        return None
    return value


def log_run_discovery(
    requirements: ForecastRequirements, listings: dict[str, str], *, stage: str,
    expected_run: str | None = None, discovered_run: str | None = None,
    failed: bool = False,
) -> None:
    """Describe acquired discovery inputs without URLs, response bodies or extra reads."""
    summaries = []
    for url, listing in sorted(listings.items()):
        payload = listing.encode("utf-8")
        summaries.append({
            "url_sha256": hashlib.sha256(url.encode("utf-8")).hexdigest(),
            "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
        })
    start, end = min(requirements.valid_times), max(requirements.valid_times)
    print(json.dumps({
        "event": "run_discovery", "stage": stage,
        "status": "FAILED" if failed else "DISCOVERED",
        "checked_at": datetime.now(UTC).isoformat(),
        "expected_run": diagnostic_run_id(expected_run),
        "discovered_run": diagnostic_run_id(discovered_run),
        "valid_start": start.isoformat(), "valid_end": end.isoformat(),
        "hours": (end - start).total_seconds() / 3600,
        "listing_count": len(summaries),
        "listing_bytes": sum(item["bytes"] for item in summaries),
        "listings": summaries,
    }), file=sys.stderr)


def full_run_requirements(client: MsmClient, run: RunId, start: datetime) -> ForecastRequirements:
    """Use the library's per-Run horizon, not a fixed horizon that excludes short Runs."""
    times = []
    for hour in range(MAX_FORECAST_HOURS + 1):
        valid = start + timedelta(hours=hour)
        candidate = forecast_requirements(valid, 0)
        if client.check_coverage(candidate, run=run).outside_spec:
            break
        times.append(valid)
    if not times:
        raise ValueError(f"Run {run} has no publishable coverage from {start.isoformat()}")
    return ForecastRequirements(tuple(times), candidate.variables)


def summary_module():
    # The standalone weather-feed image has no publication tooling.
    if __package__:
        from scripts.static_ops import msm_summary
    else:
        from static_ops import msm_summary
    return msm_summary


def acquire_listings(
    client: MsmClient, requirements: ForecastRequirements, *, require_content: bool = False,
    existing: dict[str, str] | None = None,
) -> dict[str, str]:
    listings = dict(existing or {})
    report = os.environ.get("MSM_SUMMARY_STAGE") in {"preflight", "generate"}
    for url in client.listing_urls(requirements):
        if url in listings:
            continue
        status = None
        success = False
        try:
            with urlopen(url + "/", timeout=60) as response:
                status = getattr(response, "status", None)
                payload = response.read(8 * 1024 * 1024 + 1)
                if len(payload) > 8 * 1024 * 1024:
                    raise ValueError("MSM listing exceeds byte budget")
                listings[url] = payload.decode("ascii")
                if require_content and not listings[url].strip():
                    raise ValueError("Empty upstream response is not confirmed absence")
            success = True
        except HTTPError as error:
            status = error.code
            if error.code != 404:
                raise
            # An observed absent directory is distinct from a failed listing.
            listings[url] = ""
        finally:
            if report:
                summary_module().listing(url, status, failed=not success)
    return listings


def payloads(forecast: Any, codec: Any, regional: bool) -> Iterator[tuple[int | None, bytes]]:
    if not regional:
        yield None, codec.from_forecast(forecast).to_bytes()
        return
    for region in range(len(REGIONS)):
        data = MsmPreparedData(
            forecast.selection, crop_records(forecast.surface, region),
            crop_records(forecast.pressure, region), forecast.source_hashes,
        )
        validate_grid(data, region)
        yield region, data.to_bytes()


def produce(
    output: Path,
    cache: Path,
    start: datetime,
    hours: int,
    bounds: Bounds,
    *,
    now: datetime | None = None,
    max_runs: int = 2,
    model: str = "MSM",
    expected_run: str | None = None,
    full_run: bool = False,
    regional: bool = False,
) -> dict[str, object]:
    if full_run and model != "MSM":
        raise ValueError("full_run is only supported for MSM")
    if regional:
        if model != "MSM":
            raise ValueError("Regional feed requires MSM")
        bounds = DOMAIN
    started = perf_counter()
    generated = now or datetime.now(UTC)
    requirements = forecast_requirements(start, hours)
    codec = MsmPreparedData
    if model == "GSM":
        from jma_gpv_weather import GsmClient, GsmPreparedData

        client = GsmClient(cache, bounds)
        codec = GsmPreparedData
    elif model == "MSM":
        client = MsmClient(cache, bounds)
    else:
        raise ValueError("model must be MSM or GSM")
    listings: dict[str, str] = {}
    try:
        listings = acquire_listings(client, requirements)
        runs = client.discover_runs(requirements, listings=listings)
    except Exception:
        log_run_discovery(requirements, listings, stage="generation", expected_run=expected_run,
                          failed=True)
        raise
    discovered = max((str(RunId(run.run_utc)) for run in runs), default=None)
    log_run_discovery(requirements, listings, stage="generation", expected_run=expected_run,
                      discovered_run=discovered)
    if expected_run is not None and discovered != expected_run:
        raise ValueError(
            "Discovered Run changed since admission; no payload work permitted"
            f"; expected_run={diagnostic_run_id(expected_run)}; discovered_run={discovered}")
    output.mkdir(parents=True, exist_ok=True)
    assets: dict[str, list[PreparedAsset]] = {}
    retained_listings: dict[str, str] = {}
    cutoff = generated - timedelta(days=7)
    def keep_run(run: str) -> bool:
        if model == "MSM":
            return forecast_end(run) >= generated
        return datetime.strptime(run, "%Y%m%d%H%M%S").replace(tzinfo=UTC) >= (
            cutoff + timedelta(minutes=30)
        )

    previous_path = output / "catalog.json"
    if previous_path.exists():
        previous = WeatherCatalog.model_validate_json(previous_path.read_text())
        for asset in previous.assets:
            if not regional and isinstance(asset, RegionalAsset):
                continue
            if not keep_run(asset.run):
                continue
            path = output / asset.file
            if not path.is_file():
                if isinstance(asset, RegionalAsset):
                    raise ValueError("Missing retained MSM region")
                continue
            if path.stat().st_size != asset.bytes:
                raise ValueError(f"Retained {model} payload size mismatch: {asset.file}")
            data = codec.from_bytes(path.read_bytes(), expected_sha256=asset.sha256)
            assets.setdefault(asset.run, []).append(asset)
            retained_requirements = ForecastRequirements(
                tuple(sorted({key[0] for key in (*data.surface, *data.pressure)})),
                requirements.variables,
            )
            for url in client.listing_urls(retained_requirements):
                if url in previous.listings:
                    retained_listings[url] = previous.listings[url]
        del previous
    selected = list(runs[:max_runs])
    expanded = {}
    if full_run and runs:
        expanded = {
            selection.run_utc: full_run_requirements(client, RunId(selection.run_utc), start)
            for selection in runs
        }
        # Keep the latest long-horizon Run even when the newest two are short Runs.
        longest = max(runs, key=lambda item: (
            expanded[item.run_utc].valid_times[-1], item.run_utc))
        if longest not in selected:
            selected.append(longest)
        listings = acquire_listings(client, expanded[longest.run_utc], existing=listings)
    report_runs = []
    for selection in selected:
        before = perf_counter()
        run_requirements = expanded.get(selection.run_utc, requirements)
        available = (client.discover_runs(run_requirements, listings=listings)
                     if full_run else runs)
        forecast = client.prepare_run(
            RunId(selection.run_utc),
            run_requirements,
            available_runs=available,
        )
        run = str(RunId(selection.run_utc))
        assets[run] = []
        for region, payload in payloads(forecast, codec, regional):
            digest = hashlib.sha256(payload).hexdigest()
            codec.from_bytes(payload, expected_sha256=digest)
            fields = dict(run=run, file=f"{digest}.npz", sha256=digest, bytes=len(payload))
            asset = (PreparedAsset.model_validate(fields) if region is None else
                     RegionalAsset.model_validate({**fields, "region": region}))
            temporary = output / f"{digest}.tmp"
            temporary.write_bytes(payload)
            temporary.replace(output / asset.file)
            assets[run].append(asset)
        report_runs.append(
            {
                "run": run,
                "bytes": sum(item.bytes for item in assets[run]),
                "sources": [remote.url for remote in forecast.selection.files],
                "valid_start": run_requirements.valid_times[0].isoformat(),
                "valid_end": run_requirements.valid_times[-1].isoformat(),
                "prepare_seconds": perf_counter() - before,
            }
        )
        del forecast, payload
    assets = {
        run: asset
        for run, asset in assets.items()
        if keep_run(run)
    }
    catalog = WeatherCatalog(
        schema_version=1,
        generated_at=generated,
        expires_at=generated + timedelta(hours=6),
        listings={**retained_listings, **listings},
        assets=[item for group in assets.values() for item in group],
    )
    temporary_catalog = output / "catalog.json.tmp"
    temporary_catalog.write_text(catalog.model_dump_json(indent=2) + "\n")
    temporary_catalog.replace(previous_path)
    # Remove only content-addressed feed files no longer referenced by this index.
    retained = {asset.file for asset in catalog.assets}
    for path in output.glob("*.npz"):
        if len(path.stem) == 64 and all(c in "0123456789abcdef" for c in path.stem):
            if path.name not in retained and path.stat().st_mtime < cutoff.timestamp():
                path.unlink()
    return {
        "model": model,
        "full_run": full_run,
        "generated_at": generated.isoformat(),
        "valid_start": start.isoformat(),
        "hours": hours,
        "bounds": bounds.__dict__,
        "runs": report_runs,
        "seconds": perf_counter() - started,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=["MSM", "GSM"], default="MSM")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--start", type=datetime.fromisoformat)
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--max-runs", type=int, default=2)
    parser.add_argument("--expected-run")
    parser.add_argument("--full-run", action="store_true")
    parser.add_argument(
        "--bounds", type=float, nargs=4, metavar=("LAT_MIN", "LAT_MAX", "LON_MIN", "LON_MAX")
    )
    parser.add_argument("--legacy-msm", action="store_true",
                        help="Build for an approved application without regional support")
    args = parser.parse_args()
    start = args.start or datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    if start.tzinfo is None or not 1 <= args.hours <= 48 or not 1 <= args.max_runs <= 32:
        parser.error("start requires a timezone; hours must be 1–48; max-runs must be 1–32")
    bounds = Bounds(*args.bounds) if args.bounds else Bounds()
    try:
        report = produce(args.output, args.cache, start, args.hours, bounds,
                         max_runs=args.max_runs, model=args.model, expected_run=args.expected_run,
                         full_run=args.full_run,
                         regional=args.full_run and not args.bounds and not args.legacy_msm)
    except Exception as error:
        if os.environ.get("MSM_SUMMARY_STAGE") == "generate":
            msm_summary = summary_module()
            msm_summary.write(f"生成エラー — {msm_summary.detail(error)}")
        print(
            json.dumps(
                {"status": "FAILED", "error_type": type(error).__name__, "message": str(error)}
            ),
            file=sys.stderr,
        )
        raise SystemExit(1) from error
    # The wind catalog is already complete. Limit optional processing within
    # the publisher's 30-minute freshness window, retaining finished WX windows.
    if report["runs"]:
        command = [sys.executable, str(Path(__file__).with_name("prepare_wx_feed.py")),
                   "--feed", str(args.output), "--cache", str(args.cache), "--model", args.model,
                   "--runs", *(item["run"] for item in report["runs"])]
        if args.bounds:
            command.extend(["--bounds", *(str(value) for value in args.bounds)])
        try:
            subprocess.run(command, check=True, timeout=120, stdout=sys.stderr)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"Optional WX generation incomplete: {error}", file=sys.stderr)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
