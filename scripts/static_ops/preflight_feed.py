"""All feed renewals require new complete Runs; recheck canonical before upload."""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]

from jma_gpv_weather import MsmClient  # noqa: E402
from jma_gpv_weather.errors import NoCompatibleRunError  # noqa: E402
from jma_gpv_weather.msm.spec import parse_listing, select_compatible_runs  # noqa: E402

from autonavlog.weather.local_msm import WeatherCatalog  # noqa: E402
from scripts.prepare_msm_feed import (  # noqa: E402
    acquire_listings,
    forecast_requirements,
    log_run_discovery,
)
from scripts.static_ops import msm_summary  # noqa: E402
from scripts.static_ops.operations import fetch  # noqa: E402
from scripts.static_ops.refresh_feed import PUBLICATION_GENERATION_HOURS  # noqa: E402

# Match the whole observed RISH autoindex, including the absence of file rows.
# A title alone is not proof of absence (wrong directory, error or partial page).
_EMPTY_RISH_INDEX = """<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">
<html>
 <head>
  <title>Index of {path}</title>
 </head>
 <body>
<h1>Index of {path}</h1>
  <table>
   <tr><th valign="top"><img src="/icons/blank.gif" alt="[ICO]"></th>
<th><a href="?C=N;O=D">Name</a></th>
<th><a href="?C=M;O=A">Last modified</a></th><th><a href="?C=S;O=A">Size</a></th>
<th><a href="?C=D;O=A">Description</a></th></tr>
   <tr><th colspan="5"><hr></th></tr>
<tr><td valign="top"><img src="/icons/back.gif" alt="[PARENTDIR]"></td>
<td><a href="{parent}">Parent Directory</a></td>
<td>&nbsp;</td><td align="right">  - </td><td>&nbsp;</td></tr>
   <tr><th colspan="5"><hr></th></tr>
</table>
</body></html>"""


def is_empty_rish_index(listing: str, directory_url: str) -> bool:
    """Recognize only the empty RISH index for the path that was requested."""
    path = urlsplit(directory_url).path.rstrip("/")
    parent = path.rpartition("/")[0] + "/"
    expected = _EMPTY_RISH_INDEX.format(path=path, parent=parent)
    # Apache writes the table rows on single lines; tolerate whitespace between tags.
    return re.sub(r">\s+<", "><", listing.strip()) == re.sub(r">\s+<", "><", expected)


class ReuseWindowClosed(ValueError):
    pass


def preflight(origin: str, now: datetime | None = None) -> dict:
    """Read canonical and upstream metadata; admit only a newer complete Run or a healthy no-op."""
    return preflight_catalog(fetch(
        origin.rstrip("/") + "/weather/msm/catalog.json", 8 * 1024 * 1024), now)


def preflight_catalog(raw: bytes, now: datetime | None = None) -> dict:
    """Apply the same discovery/lifetime gates to an already published local catalog."""
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("Catalog exceeds byte budget")
    started = now or datetime.now(UTC)
    catalog = WeatherCatalog.model_validate_json(raw)
    if (not catalog.assets or not catalog.listings or catalog.generated_at > started
            or catalog.expires_at - catalog.generated_at != timedelta(hours=6)):
        raise ValueError("Invalid production catalog lifecycle")
    runs = [datetime.strptime(a.run, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
            for a in catalog.assets]
    if any(run > catalog.generated_at or run.hour % 3 or run.minute or run.second for run in runs):
        raise ValueError("Invalid production catalog Run")
    latest = max(runs)
    catalog_runs = {file.run_utc for url, listing in catalog.listings.items()
                    for file in parse_listing(listing, url)}
    if not set(runs) <= catalog_runs:
        raise ValueError("Production catalog lacks retained Run source listings")
    msm_summary.published(catalog.generated_at, catalog.expires_at, started)
    client = MsmClient()
    requirements = forecast_requirements(
        started.replace(minute=0, second=0, microsecond=0), PUBLICATION_GENERATION_HOURS)
    listings: dict[str, str] = {}
    try:
        listings = acquire_listings(client, requirements, require_content=True)
        advertised = set()
        for url, listing in listings.items():
            files = parse_listing(listing, url)
            if listing and not files and not is_empty_rish_index(listing, url):
                raise ValueError("Unrecognized upstream listing; absence is not confirmed")
            advertised.update(file.run_utc for file in files)
        if any(run > started or run.hour % 3 or run.minute or run.second for run in advertised):
            raise ValueError("Invalid upstream Run")
        # Admission requires complete 25-hour coverage; an existing 24-hour Run
        # can remain usable after it ages out of the longer producer window.
        try:
            complete = client.discover_runs(requirements, listings=listings)
        except NoCompatibleRunError:
            complete = ()
        newest = max((run.run_utc for run in complete), default=None)
    except Exception:
        log_run_discovery(requirements, listings, stage="preflight", failed=True)
        raise
    log_run_discovery(requirements, listings, stage="preflight",
                      discovered_run=newest.strftime("%Y%m%d%H%M%S") if newest else None)
    checked = now or datetime.now(UTC)
    remaining = (catalog.expires_at - checked).total_seconds()
    proceed = newest is not None and newest > latest
    if not proceed:
        if any(run > latest for run in advertised):
            raise ValueError("Newer upstream Run is incomplete")
        # A 25-hour producer window can outlive a short Run's forecast horizon.
        # For a healthy no-op, verify the published Run's actual 24-hour coverage
        # against both fresh upstream listings and the retained catalog.
        published_requirements = forecast_requirements(
            checked.replace(minute=0, second=0, microsecond=0), 24)
        try:
            upstream_complete = client.discover_runs(
                published_requirements, listings=listings)
        except NoCompatibleRunError as error:
            raise ValueError(
                "Published latest Run missing from complete upstream discovery") from error
        if latest not in {run.run_utc for run in upstream_complete}:
            raise ValueError("Published latest Run missing from complete upstream discovery")
        # Only the published Run's initialization directory is relevant to the
        # retained check. The catalog need not contain today's discovery listing.
        published_url = client.source.directory_url(latest.date())
        published_files = parse_listing(catalog.listings.get(published_url, ""), published_url)
        if not select_compatible_runs(
            (file for file in published_files if file.run_utc == latest), published_requirements,
        ):
            raise NoCompatibleRunError("Published latest Run has incomplete catalog coverage")
        if remaining < 7200:
            raise ReuseWindowClosed(
                "No new Run and production freshness warning (less than two hours or expired)")
    return {"status": "NEW_RUN" if proceed else "NO_NEW_RUN", "proceed": proceed,
            "published_run": latest.strftime("%Y%m%d%H%M%S"),
            "upstream_run": (newest if proceed else latest).strftime("%Y%m%d%H%M%S"),
            "generation_hours": PUBLICATION_GENERATION_HOURS,
            "weather_seconds_remaining": remaining, "current_catalog_expired": remaining <= 0}


def require_newer_candidate(origin: str, candidate: Path, now: datetime | None = None,
                            expected_run: str | None = None) -> dict:
    """Run inside shared publication concurrency immediately before upload.

    Existing publication/validate_feed gates validate identity, bytes, coverage and
    lifetime. This final canonical read prevents a race from renewing the same Run.
    """
    checked = now or datetime.now(UTC)
    published = WeatherCatalog.model_validate_json(fetch(
        origin.rstrip("/") + "/weather/msm/catalog.json", 8 * 1024 * 1024))

    def validate_catalog(catalog: WeatherCatalog) -> None:
        if (not catalog.assets or catalog.generated_at > checked
                or catalog.expires_at - catalog.generated_at != timedelta(hours=6)):
            raise ValueError("Invalid catalog before publication")
        for asset in catalog.assets:
            run = datetime.strptime(asset.run, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
            if run > catalog.generated_at or run.hour % 3 or run.minute or run.second:
                raise ValueError("Invalid Run before publication")

    validate_catalog(published)
    msm_summary.published(published.generated_at, published.expires_at, checked)
    proposed = WeatherCatalog.model_validate_json(candidate.read_text())
    validate_catalog(proposed)
    previous = max(asset.run for asset in published.assets)
    newest = max(asset.run for asset in proposed.assets)
    if expected_run and newest != expected_run:
        raise ValueError("Candidate differs from admitted detected Run")
    if newest <= previous:
        raise ValueError("Canonical already has this or a newer Run; no timestamp-only renewal")
    if proposed.expires_at <= checked:
        raise ValueError("Candidate expired before publication")
    return {"status": "NEWER_CANDIDATE", "published_run": previous, "candidate_run": newest}


@msm_summary.stage()
def main() -> None:
    """Emit discovery outputs or enforce the final newer-candidate check before upload."""
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--origin")
    source.add_argument("--catalog", type=Path, help="Published local catalog; no HTTP fetch")
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--candidate", type=Path)
    parser.add_argument("--expected-run")
    args = parser.parse_args()
    if args.catalog and (args.candidate or args.expected_run):
        parser.error("Candidate publication checks require --origin")
    if args.candidate:
        report = require_newer_candidate(
            args.origin, args.candidate, expected_run=args.expected_run)
        print(json.dumps(report, indent=2))
        return
    if args.github_output is None:
        parser.error("--github-output is required for discovery")
    if args.catalog:
        if args.catalog.stat().st_size > 8 * 1024 * 1024:
            raise ValueError("Catalog exceeds byte budget")
        report = preflight_catalog(args.catalog.read_bytes())
    else:
        report = preflight(args.origin)
    # Only a complete successful verdict may enable heavy work or a healthy no-op.
    with args.github_output.open("a") as output:
        output.write(f"upstream_run={report['upstream_run']}\n")
        output.write(f"proceed={str(report['proceed']).lower()}\n")
    if report["proceed"]:
        msm_summary.write(f"更新あり（Run {report['upstream_run']}）")
    else:
        msm_summary.write(f"更新なし（Run {report['published_run']}）。生成・検証はスキップ")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
