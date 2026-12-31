"""Production feed coverage uses the real library; only GRIB acquisition is stubbed."""
from __future__ import annotations

import io
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError

import pytest
from jma_gpv_weather import Bounds, MsmPreparedData, RunId

from autonavlog.weather.local_msm import LocalMsmClient, LocalWeatherError, WeatherCatalog
from scripts import prepare_msm_feed
from scripts.static_ops import msm_summary
from scripts.static_ops import validate_feed as validator
from scripts.static_ops.validate_feed import validate_feed

START = datetime(2026, 10, 31, 14, tzinfo=UTC)
RUN = datetime(2026, 10, 31, 0, tzinfo=UTC)


@pytest.fixture
def full_source(monkeypatch):
    class FixtureClock(datetime):
        current = START

        @classmethod
        def now(cls, tz=None):
            fixed = cls.current.astimezone(tz)
            return fixed if tz is not None else fixed.replace(tzinfo=None)

    # Discovery must use the same fixed date as feed generation, including future requests.
    monkeypatch.setattr("jma_gpv_weather.msm.client.datetime", FixtureClock)
    fixture = Path(__file__).parents[1] / "fixtures/msm-portable"
    asset = json.loads((fixture / "catalog.json").read_text())["assets"][0]
    template = MsmPreparedData.from_bytes((fixture / asset["file"]).read_bytes())
    first = min(key[0] for key in template.surface)
    names = []
    for hour in (0, 6, 9):
        for kind, spans in (
            ("Lsurf", ("00-15", "16-33", "34-39", "40-51", "52-78")),
            ("L-pall", ("00-15", "18-33", "36-39", "42-51", "54-78")),
        ):
            for span in spans if hour == 0 else spans[:3]:
                names.append(f"Z__C_RJTD_20261031{hour:02d}0000_MSM_GPV_Rjp_{kind}"
                             f"_FH{span}_grib2.bin")
    listing = "\n".join(names)
    monkeypatch.setattr(prepare_msm_feed, "urlopen", lambda url, **kw: io.BytesIO(
        listing.encode() if "/2026/10/31/" in url else b""))
    monkeypatch.setattr("jma_gpv_weather.cache.acquire_files", lambda files, *a: (
        [], {remote.url: "a" * 64 for remote in files}))

    def records(cache, run, bounds, valid_times, paths, hashes, **kwargs):
        return tuple({
            (valid, level, name): tuple(array[:2, :2] for array in arrays)
            for valid in valid_times if not pressure or valid.hour % 3 == 0
            for (old, level, name), arrays in source.items() if old == first
        } for pressure, source in ((False, template.surface), (True, template.pressure)))

    monkeypatch.setattr("jma_gpv_weather.normalized.prepare_records", records)
    return FixtureClock


def test_summary_distinguishes_observed_404_from_validation_after_midnight(
        full_source, tmp_path, monkeypatch):
    from jma_gpv_weather.errors import MsmError

    summary = tmp_path / "summary"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setenv("MSM_SUMMARY_STAGE", "generate")
    monkeypatch.setattr(validator, "datetime", full_source)
    generated = START.replace(hour=23, minute=56)
    full_source.current = generated
    acquire = prepare_msm_feed.urlopen
    calls = []

    def fetch(url, **kwargs):
        calls.append(url)
        if "/2026/10/30/" in url:
            raise HTTPError(url, 404, "secret response", {}, None)
        response = acquire(url, **kwargs)
        response.status = 200
        return response

    monkeypatch.setattr(prepare_msm_feed, "urlopen", fetch)
    with msm_summary.stage():
        report = prepare_msm_feed.produce(tmp_path, tmp_path / "cache", generated.replace(minute=0),
                                          25, Bounds(), now=generated, full_run=True)
    report_path = tmp_path / "report.json"
    report_path.write_text(json.dumps(report))
    monkeypatch.setattr(sys, "argv", ["validate_feed", str(tmp_path), str(report_path)])
    monkeypatch.setenv("MSM_SUMMARY_STAGE", "validate")
    validator.main()
    assert "生成カタログ検証 成功" in summary.read_text()
    full_source.current = generated + timedelta(minutes=6)
    with pytest.raises(MsmError, match="Missing or invalid acquired listing"):
        validator.main()
    text = summary.read_text()
    assert "RISH 2026/10/30（UTC）一覧なし・空一覧として処理継続（HTTP 404）" in text
    assert "RISH 2026/10/31（UTC）取得成功（HTTP 200）" in text
    assert "カタログ生成 成功" in text
    assert "生成カタログ検証 失敗" in text
    assert "RISH 2026/11/01（UTC）の取得済み一覧が不足または無効（HTTP 未確認）" in text
    assert "secret" not in text
    assert not any("/2026/11/01" in url for url in calls)


def consumer(output):
    client = LocalMsmClient()
    client.catalog = WeatherCatalog.model_validate_json((output / "catalog.json").read_text())
    return client


def prepare_at(client, output, valid, selected=None):
    requirements = prepare_msm_feed.forecast_requirements(valid, 0)
    status = client.resolve_run(requirements, selected_run=selected)
    asset = next(a for a in client.catalog.assets if a.run == str(status.selected_run))
    client.data = MsmPreparedData.from_bytes((output / asset.file).read_bytes(),
                                            expected_sha256=asset.sha256)
    return status, client.prepare_run(status.selected_run, requirements)


def test_full_run_keeps_latest_short_and_long_horizon_and_segment_boundaries(
        full_source, tmp_path, capsys):
    report = prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 25,
                                      Bounds(), now=START, full_run=True,
                                      expected_run="20261031090000")
    diagnostic = json.loads(capsys.readouterr().err)
    assert diagnostic["expected_run"] == diagnostic["discovered_run"] == "20261031090000"
    assert [r["run"] for r in report["runs"]] == [
        "20261031090000", "20261031060000", "20261031000000"]
    assert validate_feed(tmp_path, report, START)["status"] == "OK"
    client = consumer(tmp_path)
    status, _ = prepare_at(client, tmp_path, START)
    assert str(status.selected_run) == "20261031090000"
    # Beyond both short Runs, the long Run remains discoverable and prepared.
    status, _ = prepare_at(client, tmp_path, RUN + timedelta(hours=60))
    assert str(status.selected_run) == "20261031000000"
    for hour in (15, 15.5, 16, 33, 33.5, 34, 39, 39.5, 40, 48, 51, 51.5, 52, 72, 77.5, 78):
        _, prepared = prepare_at(client, tmp_path, RUN + timedelta(hours=hour), RunId(RUN))
        assert prepared.selection.run_utc == RUN
    with pytest.raises(LocalWeatherError) as error:
        prepare_at(client, tmp_path, RUN + timedelta(hours=78, minutes=1), RunId(RUN))
    assert error.value.code == "WEATHER_OUT_OF_COVERAGE"
    assert str(error.value) == (
        "選択した日時の気象予報を利用できません。"
        "出発日時を確認するか、時間を置いてもう一度お試しください。"
    )


def test_partial_feed_reports_unprepared_coverage_not_corruption(full_source, tmp_path):
    prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 25,
                            Bounds(), now=START, max_runs=3)
    client = consumer(tmp_path)
    # L-pall FH42-51 exists in the listing, but neither records nor source exist in NPZ.
    with pytest.raises(LocalWeatherError) as error:
        prepare_at(client, tmp_path, RUN + timedelta(hours=48), RunId(RUN))
    assert error.value.code == "WEATHER_PREPARED_UNAVAILABLE"


def test_source_identity_mismatch_still_fails_integrity(full_source, tmp_path):
    prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 25,
                            Bounds(), now=START, full_run=True)
    client = consumer(tmp_path)
    client.catalog.listings = {
        url: listing.replace("FH00-15", "FH00-18")
        for url, listing in client.catalog.listings.items()
    }
    with pytest.raises(LocalWeatherError) as error:
        prepare_at(client, tmp_path, START)
    assert error.value.code == "WEATHER_PAYLOAD_INTEGRITY_FAILED"


def test_full_generation_failure_keeps_published_catalog(full_source, monkeypatch, tmp_path):
    prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 25, Bounds(), now=START)
    before = (tmp_path / "catalog.json").read_bytes()
    original = prepare_msm_feed.urlopen

    def incomplete(url, **kwargs):
        return io.BytesIO(original(url, **kwargs).read().replace(b"FH54-78", b"FH54-75"))

    monkeypatch.setattr(prepare_msm_feed, "urlopen", incomplete)
    from jma_gpv_weather.errors import NoCompatibleRunError

    with pytest.raises(NoCompatibleRunError):
        prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 25,
                                Bounds(), now=START, full_run=True)
    assert (tmp_path / "catalog.json").read_bytes() == before


def test_validator_direct_entrypoint_imports_producer_contract():
    import subprocess
    import sys

    result = subprocess.run(
        [sys.executable, "scripts/static_ops/validate_feed.py", "--help"],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr


def seed_retained_runs(output, generated, runs):
    """Build integrity-valid old payloads while keeping source identity and record times aligned."""
    import hashlib
    from dataclasses import replace

    from autonavlog.weather.local_msm import PreparedAsset

    fixture = Path(__file__).parents[1] / "fixtures/msm-portable"
    original_asset = json.loads((fixture / "catalog.json").read_text())["assets"][0]
    template = MsmPreparedData.from_bytes((fixture / original_asset["file"]).read_bytes())
    old = template.selection.run_utc
    assets = []
    listings = {}
    for run in runs:
        delta = run - old
        files = tuple(replace(
            remote, run_utc=run,
            name=remote.name.replace(old.strftime("%Y%m%d%H%M%S"), run.strftime("%Y%m%d%H%M%S")),
            url=remote.url.replace(old.strftime("%Y%m%d%H%M%S"), run.strftime("%Y%m%d%H%M%S"))
                          .replace(old.strftime("/%Y/%m/%d/"), run.strftime("/%Y/%m/%d/")),
        ) for remote in template.selection.files)
        shifted = MsmPreparedData(
            replace(template.selection, run_utc=run, files=files),
            {(valid + delta, level, name): arrays
             for (valid, level, name), arrays in template.surface.items()},
            {(valid + delta, level, name): arrays
             for (valid, level, name), arrays in template.pressure.items()},
            {new.url: template.source_hashes[previous.url]
             for new, previous in zip(files, template.selection.files, strict=True)},
        )
        payload = shifted.to_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        # Decode exactly the bytes the real validator will read.
        assert MsmPreparedData.from_bytes(payload, expected_sha256=digest).selection.run_utc == run
        asset = PreparedAsset(run=run.strftime("%Y%m%d%H%M%S"), file=f"{digest}.npz",
                              sha256=digest, bytes=len(payload))
        (output / asset.file).write_bytes(payload)
        assets.append(asset)
        for remote in files:
            url = remote.url.rsplit("/", 1)[0]
            listings[url] = listings.get(url, "") + remote.name + "\n"
    previous = WeatherCatalog(schema_version=1, generated_at=generated - timedelta(hours=6),
                              expires_at=generated, listings=listings, assets=assets)
    (output / "catalog.json").write_text(previous.model_dump_json())
    return assets


@pytest.mark.parametrize("seconds,keep_boundary", [
    (-1, True), (0, True), (1, False), (1291, False), (1800, False), (1801, False),
])
def test_retention_at_generation_survives_full_candidate_age(
        full_source, tmp_path, seconds, keep_boundary):
    """A 3-hour Run grid remains valid at generation and the inclusive 30-minute age boundary."""
    import os

    boundary_run = datetime(2026, 10, 30, 6, tzinfo=UTC)
    generated = boundary_run + timedelta(hours=39, seconds=seconds)
    old_runs = [boundary_run + timedelta(hours=offset) for offset in (-3, 0, 3)]
    old_assets = seed_retained_runs(tmp_path, generated, old_runs)
    # Candidate pruning must not shorten the separate seven-day orphan-file GC clock.
    orphan_mtime = (generated - timedelta(days=7) + timedelta(minutes=15)).timestamp()
    os.utime(tmp_path / old_assets[1].file, (orphan_mtime, orphan_mtime))
    start = generated.replace(minute=0, second=0, microsecond=0)
    report = prepare_msm_feed.produce(tmp_path, tmp_path / "cache", start, 25,
                                      Bounds(), now=generated, full_run=True)
    catalog = consumer(tmp_path).catalog
    new_runs = {row["run"] for row in report["runs"]}
    expected_new = {"20261031090000", "20261031060000", "20261031000000"}
    if start.hour == 21:
        # The 06Z short Run ends before this window's 25-hour generation horizon.
        expected_new.remove("20261031060000")
    assert new_runs == expected_new
    expected_old = {old_assets[2].run}
    if keep_boundary:
        expected_old.add(old_assets[1].run)
    assert {asset.run for asset in catalog.assets} == new_runs | expected_old
    assert catalog.generated_at == generated
    assert catalog.expires_at - catalog.generated_at == timedelta(hours=6)
    assert (tmp_path / old_assets[1].file).exists()
    for age in (0, 1800):
        result = validate_feed(tmp_path, report, generated + timedelta(seconds=age))
        assert result["status"] == "OK"
        assert result["assets"] == len(new_runs | expected_old)
        assert result["coverage_hours"] == 24
    with pytest.raises(ValueError, match="freshness"):
        validate_feed(tmp_path, report, generated + timedelta(seconds=1801))
    for offset in (-1, 1):
        catalog.expires_at = generated + timedelta(hours=6, seconds=offset)
        (tmp_path / "catalog.json").write_text(catalog.model_dump_json())
        with pytest.raises(ValueError, match="freshness"):
            validate_feed(tmp_path, report, generated)


def test_validator_retention_boundary_remains_strict(full_source, tmp_path):
    """A catalog may finish validation after a retained Run expires."""
    boundary_run = datetime(2026, 10, 30, 6, tzinfo=UTC)
    generated = datetime(2026, 10, 31, 20, 51, 31, tzinfo=UTC)
    checked = datetime(2026, 10, 31, 21, 7, 29, tzinfo=UTC)
    seed_retained_runs(tmp_path, generated, [boundary_run])
    report = prepare_msm_feed.produce(tmp_path, tmp_path / "cache",
                                      generated.replace(minute=0, second=0), 25,
                                      Bounds(), now=generated, full_run=True)
    assert validate_feed(tmp_path, report, checked)["status"] == "OK"
    catalog = consumer(tmp_path).catalog
    catalog.generated_at = boundary_run + timedelta(hours=39, seconds=1)
    catalog.expires_at = catalog.generated_at + timedelta(hours=6)
    (tmp_path / "catalog.json").write_text(catalog.model_dump_json())
    with pytest.raises(ValueError, match="outside retention"):
        validate_feed(tmp_path, report, checked)


def test_regional_catalog_and_point_demand():
    from autonavlog.domain.weather import ForecastRequirement
    from autonavlog.weather.local_forecast import LocalForecastWeather
    from autonavlog.weather.msm_regions import region_for

    assert region_for(22.4, 120) == 0
    assert region_for(47.6, 150) == 48
    assert region_for(34, 133) == 24
    with pytest.raises(ValueError):
        region_for(48, 140)
    raw = json.loads((Path(__file__).parents[1] / "fixtures/msm-portable/catalog.json").read_text())
    template = raw["assets"][0]
    raw["assets"] = [
        {**template, "region": i, "sha256": f"{i:064x}", "file": f"{i:064x}.npz"}
        for i in range(49)
    ]
    catalog = WeatherCatalog.model_validate(raw)
    client = LocalForecastWeather().clients["MSM"]
    requirement = ForecastRequirement(
        valid_times_utc=(START,), route_points=((31.88, 131.45), (33.9, 132.9), (34, 133)),
    )
    client.select_regions(requirement)
    assert [a.region for a in client._assets_for(catalog, template["run"], None)] == [16, 24]
    catalog.assets.pop(24)
    assert not client._assets_for(catalog, template["run"], None)
    for extra in (template, raw["assets"][0], {**template, "region": 49}):
        with pytest.raises(ValueError):
            WeatherCatalog.model_validate({**raw, "assets": [*raw["assets"], extra]})


@pytest.mark.parametrize(("hour", "duration"), [(0, 78), (3, 39), (12, 78), (18, 39)])
def test_msm_forecast_end(hour, duration):
    from autonavlog.weather.msm_regions import forecast_end

    initial = RUN.replace(hour=hour)
    assert forecast_end(initial.strftime("%Y%m%d%H%M%S")) == initial + timedelta(hours=duration)


@pytest.fixture
def delivered(full_source, tmp_path, monkeypatch):
    from scripts.static_ops import preflight_feed

    feed = tmp_path / "feed"
    prepare_msm_feed.produce(feed, tmp_path / "cache", START, 25, Bounds(), now=START,
                             full_run=True)
    catalog = consumer(feed).catalog
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: catalog.listings)
    for name in ("cache.acquire_files", "normalized.prepare_records"):
        monkeypatch.setattr("jma_gpv_weather." + name, lambda *a, **kw: pytest.fail("GRIB"))
    return feed


def test_app_reuses_unchanged_feed_and_rechecks_actual_publication_time(delivered, tmp_path):
    from scripts.static_ops.validate_feed import try_reuse

    before = {p: p.read_bytes() for p in delivered.iterdir()}
    now = START + timedelta(hours=1)
    report = try_reuse(delivered, tmp_path, now)
    assert report and "runs" not in report
    assert {p: p.read_bytes() for p in delivered.iterdir()} == before
    with pytest.raises(ValueError, match="freshness"):
        validate_feed(delivered, report, now)
    boundary = START + timedelta(hours=4)
    assert validate_feed(delivered, report, boundary, reused=True)["new_runs"] == []
    for age in (timedelta(hours=4, seconds=1), timedelta(hours=6)):
        with pytest.raises(ValueError, match="freshness"):
            validate_feed(delivered, report, START + age, reused=True)
        assert try_reuse(delivered, tmp_path, START + age) is None
    path = delivered / "catalog.json"
    catalog = consumer(delivered).catalog
    catalog.generated_at += timedelta(minutes=1)
    catalog.expires_at += timedelta(minutes=1)
    path.write_text(catalog.model_dump_json())
    with pytest.raises(ValueError, match="does not match"):
        validate_feed(delivered, report, now, reused=True)
    path.write_bytes(before[path])
    asset = delivered / catalog.assets[0].file
    asset.write_bytes(asset.read_bytes()[:-1])
    with pytest.raises(ValueError, match="length"):
        validate_feed(delivered, report, now, reused=True)
    assert try_reuse(delivered, tmp_path, now) is None


def test_identical_listing_does_not_establish_upstream_payload_identity(
    full_source, tmp_path, monkeypatch,
):
    from scripts.static_ops import preflight_feed

    feed = tmp_path / "feed"
    updated = tmp_path / "updated"
    prepare_msm_feed.produce(feed, tmp_path / "cache", START, 25, Bounds(), now=START,
                             full_run=True)
    monkeypatch.setattr("jma_gpv_weather.cache.acquire_files", lambda files, *a: (
        [], {remote.url: "b" * 64 for remote in files}))
    prepare_msm_feed.produce(updated, tmp_path / "updated-cache", START, 25, Bounds(),
                             now=START, full_run=True)
    before, after = consumer(feed).catalog, consumer(updated).catalog
    assert before.listings == after.listings and before.assets != after.assets
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: after.listings)
    raw = (feed / "catalog.json").read_bytes()
    assert preflight_feed.preflight_catalog(raw, START)["status"] == "NO_NEW_RUN"
    assert validator.try_reuse(feed, tmp_path, START) is not None


def test_app_reuses_full_run_across_utc_midnight(full_source, tmp_path, monkeypatch):
    from scripts.static_ops import preflight_feed
    from scripts.static_ops.validate_feed import try_reuse

    generated = START.replace(hour=23, minute=30)
    full_source.current = generated
    prepare_msm_feed.produce(tmp_path, tmp_path / "cache", generated.replace(minute=0),
                             25, Bounds(), now=generated, full_run=True)
    path = tmp_path / "catalog.json"
    before = path.read_bytes()
    catalog = WeatherCatalog.model_validate_json(before)
    checked = generated + timedelta(hours=1)
    full_source.current = checked
    client = LocalMsmClient()
    today = client.source.directory_url(checked.date())
    assert today not in catalog.listings
    upstream = {**catalog.listings, today: ""}
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: upstream)
    assert preflight_feed.preflight_catalog(before, checked)["status"] == "NO_NEW_RUN"

    report = try_reuse(tmp_path, tmp_path, checked)
    assert report is not None
    assert validate_feed(tmp_path, report, checked, reused=True)["new_runs"] == []
    assert path.read_bytes() == before

    yesterday = client.source.directory_url(generated.date())
    catalog.listings[yesterday] = catalog.listings[yesterday].replace("FH54-78", "FH54-75")
    path.write_text(catalog.model_dump_json())
    assert preflight_feed.preflight_catalog(path.read_bytes(), checked)["status"] == "NO_NEW_RUN"
    assert try_reuse(tmp_path, tmp_path, checked) is None


def test_app_rejects_newer_run_or_incompatible_region_format(delivered, tmp_path, monkeypatch):
    from scripts.static_ops import preflight_feed
    from scripts.static_ops.validate_feed import try_reuse

    assert try_reuse(tmp_path, tmp_path, START) is None
    marker = tmp_path / "src/autonavlog/weather/msm_regions.py"
    marker.parent.mkdir(parents=True)
    marker.touch()
    assert try_reuse(delivered, tmp_path, START) is None
    marker.unlink()
    path = delivered / "catalog.json"
    catalog = json.loads(path.read_bytes())
    for asset in catalog["assets"]:
        asset["region"] = 0
    path.write_text(json.dumps(catalog))
    assert try_reuse(delivered, tmp_path, START) is None
    for asset in catalog["assets"]:
        del asset["region"]
    path.write_text(json.dumps(catalog))
    listings = {url: (text.replace("20261031090000", "20261031120000") + "\n" + text).strip()
                for url, text in catalog["listings"].items()}
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: listings)
    assert preflight_feed.preflight_catalog(path.read_bytes(), START)["proceed"]
    assert try_reuse(delivered, tmp_path, START) is None


def test_app_rejects_short_prepared_records_despite_complete_listing(full_source, tmp_path,
                                                                    monkeypatch):
    from scripts.static_ops import preflight_feed
    from scripts.static_ops.validate_feed import try_reuse

    prepare_msm_feed.produce(tmp_path, tmp_path / "cache", START, 24, Bounds(), now=START)
    catalog = consumer(tmp_path).catalog
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: catalog.listings)
    now = START + timedelta(hours=1)
    assert not preflight_feed.preflight_catalog((tmp_path / "catalog.json").read_bytes(),
                                                now)["proceed"]
    assert try_reuse(tmp_path, tmp_path, now) is None


def test_static_release_reuses_restored_feed_and_revalidates_upload(delivered, tmp_path,
                                                                   monkeypatch):
    import shutil

    from scripts.static_ops import app_release as app
    from tests.unit.test_static_app_release import NEW, SimulatedOperator
    from tests.unit.test_static_publication_gate import fixture_artifact

    class Clock(datetime):
        current = START + timedelta(hours=1)

        @classmethod
        def now(cls, tz=None):
            return cls.current

    monkeypatch.setattr(app, "datetime", Clock)
    monkeypatch.setattr(app.gate, "datetime", Clock)
    snapshot = SimulatedOperator(tmp_path).state
    destination = tmp_path / "build"

    def command(args, **kwargs):
        assert not any(str(arg).endswith("prepare_msm_feed.py") for arg in args)
        if args[:2] == ["docker", "run"]:
            config = app.public_configuration(snapshot["variables"])
            dist = fixture_artifact(destination / "app", {"commit": NEW, "dirty": False,
                                                          "configuration": config})
            target = dist / "weather/msm"
            shutil.copytree(destination / "feed", target, dirs_exist_ok=True)
            release = json.loads((dist / "release.json").read_bytes())
            for path in target.iterdir():
                release["files"][str(path.relative_to(dist))] = app.freshness.inventory(
                    path.read_bytes())
            app.write_json(dist / "release.json", release)
        return ""

    monkeypatch.setattr(app, "command", command)
    monkeypatch.setattr(app, "restore", lambda origin, feed, now, **kw:
                        shutil.copytree(delivered, feed))
    operator = app.Operator()
    operator.build(NEW, snapshot, destination)
    uploaded = destination / "upload/dist-static/weather/msm/catalog.json"
    assert uploaded.read_bytes() == (delivered / "catalog.json").read_bytes()
    Clock.current = START + timedelta(hours=4, seconds=1)
    with pytest.raises(ValueError, match="freshness"):
        operator.validate_build(destination, NEW, snapshot)


@pytest.mark.parametrize("stage", ["exact", "publish", "discovery", "dependencies", "new-run"])
def test_automatic_release_rebuilds_only_after_reuse_window(
    tmp_path, full_source, monkeypatch, stage,
):
    import shutil

    from scripts.static_ops import app_release as app
    from scripts.static_ops import preflight_feed, release_automation
    from tests.unit.test_release_automation import NEW, OLD, RecoveryOperator
    from tests.unit.test_static_publication_gate import fixture_artifact

    class Operator(RecoveryOperator):
        build = app.Operator.build
        validate_build = app.Operator.validate_build
        prepare_upload = app.Operator.prepare_upload
        newer_weather_run = app.Operator.newer_weather_run

    delivered = tmp_path / "delivered"
    prepare_msm_feed.produce(delivered, tmp_path / "cache", START, 25, Bounds(), now=START,
                             full_run=True)
    original = (delivered / "catalog.json").read_bytes()
    listings = json.loads(original)["listings"]
    boundary = START + timedelta(hours=4)
    late = boundary + timedelta(seconds=1)
    full_source.current = boundary
    monkeypatch.setattr(app, "datetime", full_source)
    monkeypatch.setattr(app.gate, "datetime", full_source)
    monkeypatch.setattr(preflight_feed, "acquire_listings", lambda *a, **kw: listings)
    op = Operator(app.ROOT)
    builds = []
    generations = []

    def restore(origin, feed, now, **kwargs):
        shutil.copytree(delivered, feed)
        builds.append(feed.parent)

    def command(args, **kwargs):
        if args[1].endswith("prepare_msm_feed.py"):
            assert "--full-run" in args and args[args.index("--hours") + 1] == "25"
            generations.append(builds[-1])
            return json.dumps(prepare_msm_feed.produce(
                builds[-1] / "feed", builds[-1] / "cache", boundary, 25, Bounds(),
                now=full_source.current, full_run=True))
        if args[:2] == ["docker", "run"]:
            config = app.public_configuration(op.state["variables"])
            dist = fixture_artifact(builds[-1] / "app", {
                "commit": NEW, "dirty": False, "configuration": config})
            target = dist / "weather/msm"
            shutil.copytree(builds[-1] / "feed", target, dirs_exist_ok=True)
            release = json.loads((dist / "release.json").read_bytes())
            for path in target.iterdir():
                release["files"][str(path.relative_to(dist))] = app.freshness.inventory(
                    path.read_bytes())
            app.write_json(dist / "release.json", release)
        if args[0] == "npm" and stage == "dependencies":
            full_source.current = late
        return ""

    monkeypatch.setattr(app, "restore", restore)
    monkeypatch.setattr(app, "command", command)
    reviewed = release_automation.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    if stage == "discovery":
        def advance(operator, paused):
            if paused:
                full_source.current = late
        op.snapshot_hook = advance
    if stage in ("publish", "new-run"):
        full_source.current = late
    if stage == "new-run":
        url = next(key for key, value in listings.items() if value)
        listing = listings[url]
        listings[url] += "\n" + "\n".join(
            row.replace("2026103100", "2026103112")
            for row in listing.splitlines() if "2026103100" in row)
        monkeypatch.setattr(prepare_msm_feed, "urlopen", lambda address, **kw: io.BytesIO(
            listings.get(address.rstrip("/"), "").encode()))
    release_automation.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert generations == ([] if stage == "exact" else [tmp_path / "fresh"])
    assert builds == [tmp_path / "prepared", *generations]
    assert op.uploaded not in builds
    dist = op.uploaded / "upload/dist-static"
    app.gate.verify_context(dist.parent)
    uploaded = consumer(dist / "weather/msm").catalog
    assert uploaded.generated_at == (full_source.current if generations else START)
    assert max(a.run for a in uploaded.assets) == (
        "20261031120000" if stage == "new-run" else "20261031090000")
    assert (delivered / "catalog.json").read_bytes() == original
    assert op.calls.count("upload") == 1 and op.calls.count("verify") == 2
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == NEW
