"""Validate an MSM feed across fresh generation and compatible reuse modes."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

# The workflow's tooling checkout owns the validation code, not the app candidate.
ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]

from jma_gpv_weather import ForecastRequirements, MsmClient, MsmPreparedData, RunId  # noqa: E402
from jma_gpv_weather import WeatherVariable as Variable  # noqa: E402
from jma_gpv_weather.errors import MsmError  # noqa: E402
from jma_gpv_weather.msm.spec import parse_listing, select_compatible_runs  # noqa: E402

from autonavlog.weather.local_msm import RegionalAsset, WeatherCatalog  # noqa: E402
from autonavlog.weather.msm_grid import REGIONS, validate_grid  # noqa: E402
from autonavlog.weather.msm_regions import forecast_end  # noqa: E402
from scripts.prepare_msm_feed import full_run_requirements  # noqa: E402
from scripts.static_ops import msm_summary  # noqa: E402
from scripts.static_ops.preflight_feed import ReuseWindowClosed, preflight_catalog  # noqa: E402


def coverage_runs(catalog: WeatherCatalog) -> set[str]:
    runs = {a.run for a in catalog.assets}
    return {max(runs), max(runs, key=forecast_end)}


def try_reuse(output: Path, app: Path, now: datetime) -> dict | None:
    try:
        raw = (output / "catalog.json").read_bytes()
        catalog = WeatherCatalog.model_validate_json(raw)
        if not catalog.assets or catalog.expires_at < now + timedelta(hours=2):
            return None
        regional = (app / "src/autonavlog/weather/msm_regions.py").is_file()
        required = coverage_runs(catalog)
        for asset in catalog.assets:
            if (not regional or asset.run in required) and (
                isinstance(asset, RegionalAsset) != regional
            ):
                return None
        if preflight_catalog(raw, now)["status"] != "NO_NEW_RUN":
            return None
        report = {"reused_catalog_sha256": hashlib.sha256(raw).hexdigest()}
        validate_feed(output, report, now, reused=True)
        return report
    except (ValueError, OSError, MsmError):
        return None


def validate_lifetime(generated: datetime, expires: datetime, now: datetime,
                      *, reused: bool) -> None:
    if (generated > now
            or (not reused and generated < now - timedelta(minutes=30))
            or expires - generated != timedelta(hours=6)):
        raise ValueError("MSM catalog freshness/lifetime invalid")
    if expires < now + timedelta(hours=2):
        error = ReuseWindowClosed if reused else ValueError
        raise error("MSM catalog freshness/lifetime invalid")


def validate_feed(output: Path, report: dict, now: datetime, *, horizon_hours: int = 24,
                  reused: bool = False) -> dict:
    raw = (output / "catalog.json").read_bytes()
    catalog = WeatherCatalog.model_validate_json(raw)
    if reused and report != {"reused_catalog_sha256": hashlib.sha256(raw).hexdigest()}:
        raise ValueError("MSM catalog does not match the delivered feed.")
    validate_lifetime(catalog.generated_at, catalog.expires_at, now, reused=reused)
    start = now.replace(minute=0, second=0, microsecond=0)
    requirements = ForecastRequirements(
        tuple(start + timedelta(hours=i) for i in range(horizon_hours + 1)),
        frozenset({Variable.ALOFT_WIND, Variable.ALOFT_TEMPERATURE,
                   Variable.SURFACE_TEMPERATURE}),
    )
    new_runs = {item["run"] for item in report.get("runs", [])}
    runs = {a.run for a in catalog.assets}
    if reused and runs:
        checked_runs = coverage_runs(catalog)
    elif new_runs and new_runs <= runs:
        checked_runs = new_runs
    else:
        raise ValueError("Newly prepared real MSM Runs required")
    regions: dict[str, set[int]] = {}
    sources: dict[str, dict[str, str]] = {}
    for asset in catalog.assets:
        run = datetime.strptime(asset.run, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
        if run > catalog.generated_at or forecast_end(asset.run) < catalog.generated_at:
            raise ValueError("MSM Run outside retention or in future")
        path = output / asset.file
        if path.is_symlink():
            raise ValueError("MSM payload symlink forbidden")
        payload = path.read_bytes()
        if len(payload) != asset.bytes:
            raise ValueError("MSM payload byte length mismatch")
        data = MsmPreparedData.from_bytes(payload, expected_sha256=asset.sha256)
        if data.selection.run_utc != run:
            raise ValueError("MSM payload Run differs from catalog")
        if isinstance(asset, RegionalAsset):
            validate_grid(data, asset.region)
            regions.setdefault(asset.run, set()).add(asset.region)
            if sources.setdefault(asset.run, data.source_hashes) != data.source_hashes:
                raise ValueError("Inconsistent MSM region sources")
        if asset.run in checked_runs:
            # Validate the real library's surface/pressure variables and time coverage.
            client = MsmClient()
            client.prepare_run(RunId(run), requirements,
                               available_runs=(data.selection,), prepared_data=data)
            if reused or report.get("full_run"):
                # Validate expanded coverage against the catalog, not just the NPZ's
                # self-description, while retaining the independent current-24h gate.
                expanded = full_run_requirements(
                    client, RunId(run),
                    start if reused else datetime.fromisoformat(report["valid_start"]))
                if reused:
                    url = client.source.directory_url(run.date())
                    files = parse_listing(catalog.listings.get(url, ""), url)
                    available = select_compatible_runs(
                        (file for file in files if file.run_utc == run), expanded)
                else:
                    available = client.discover_runs(expanded, listings=catalog.listings)
                client.prepare_run(RunId(run), expanded,
                                   available_runs=available, prepared_data=data)
    if any(len(group) != len(REGIONS) for group in regions.values()):
        raise ValueError("Incomplete MSM regions")
    return {"status": "OK", "new_runs": sorted(new_runs), "assets": len(catalog.assets),
            "coverage_start": start.isoformat(), "coverage_hours": horizon_hours,
            "expires_at": catalog.expires_at.isoformat()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("report", type=Path, nargs="?")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--try-reuse-for", type=Path)
    mode.add_argument("--reused", action="store_true")
    args = parser.parse_args()
    if args.try_reuse_for:
        result = try_reuse(args.output, args.try_reuse_for, datetime.now(UTC))
    elif args.report:
        with msm_summary.stage():
            result = validate_feed(args.output, json.loads(args.report.read_text()),
                                   datetime.now(UTC), reused=args.reused)
    else:
        parser.error("report required")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
