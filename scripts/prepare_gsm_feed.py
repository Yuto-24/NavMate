"""Build a complete GSM snapshot from the latest short and long Japanese GPV runs."""

import argparse
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path

from jma_gpv_weather import Bounds, GsmClient, GsmPreparedData, RunId
from jma_gpv_weather.gsm import spec

from autonavlog.weather.gsm_catalog import GsmAsset, GsmCatalog
from scripts.prepare_msm_feed import acquire_listings, forecast_requirements


def generate(output: Path, cache: Path, now: datetime) -> None:
    client = GsmClient(cache, Bounds())
    listings = acquire_listings(client, forecast_requirements(now, 0))
    files = [f for url, listing in listings.items() for f in spec.parse_listing(listing, url)]
    output.mkdir(parents=True, exist_ok=True)
    assets = []
    published = {}
    horizons = set()
    for run in sorted({f.run_utc for f in files}, reverse=True):
        hours = spec.horizon(run)
        if hours in horizons or not now - timedelta(hours=24) <= run <= now:
            continue
        selections = spec.select_compatible_runs(
            (f for f in files if f.run_utc == run), forecast_requirements(run, hours)
        )
        if not selections:
            continue
        for first in range(0, hours + 1, 24):
            last = min(hours, first + 23)
            window = forecast_requirements(run + timedelta(hours=first), last - first)
            forecast = client.prepare_run(RunId(run), window, available_runs=selections)
            data = GsmPreparedData.from_forecast(forecast)
            payload = data.to_bytes()
            digest = hashlib.sha256(payload).hexdigest()
            GsmPreparedData.from_bytes(payload, expected_sha256=digest)
            asset = GsmAsset(
                run=str(RunId(run)),
                first_hour=first,
                last_hour=last,
                sha256=digest,
                bytes=len(payload),
                file=f"{digest}.npz",
            )
            (output / asset.file).write_bytes(payload)
            assets.append(asset)
        for source in selections[0].files:
            published.setdefault(source.url.rsplit("/", 1)[0], []).append(source.name)
        horizons.add(hours)
    if 264 not in horizons:
        raise ValueError("No recent complete long GSM Run")
    catalog = GsmCatalog(
        schema_version=2,
        generated_at=now,
        expires_at=now + timedelta(hours=12),
        listings={url: "\n".join(names) for url, names in published.items()},
        assets=assets,
    )
    temporary = output / "catalog.json.tmp"
    temporary.write_text(catalog.model_dump_json())
    temporary.replace(output / "catalog.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    generate(args.output, args.cache, datetime.now(UTC))
