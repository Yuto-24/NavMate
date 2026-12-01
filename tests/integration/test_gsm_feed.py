"""Exercise the scheduled producer and the same portable consumer used by the worker."""

from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from unittest.mock import patch

import pytest
from jma_gpv_weather import GsmClient

from autonavlog.weather.gsm_catalog import GsmCatalog
from scripts import prepare_gsm_feed
from scripts.local_reference import reference_state


def test_complete_runs_support_a_flight_crossing_a_late_window(tmp_path, monkeypatch):
    fixtures = Path(__file__).resolve().parents[1] / "fixtures"
    monkeypatch.syspath_prepend(str(fixtures))
    import generate_forecast_policy as fixture

    now = datetime.now(UTC)
    initial = now - timedelta(hours=6)
    initial = initial.replace(hour=initial.hour // 12 * 12, minute=0, second=0, microsecond=0)
    monkeypatch.setattr(fixture, "INITIAL", initial)
    source = fixture.Source()
    monkeypatch.setattr(
        prepare_gsm_feed,
        "acquire_listings",
        lambda *_: {
            source.directory_url(day): source.read_listing(source.directory_url(day))
            for day in {initial.date(), (initial + timedelta(hours=6)).date()}
        },
    )
    prepare = GsmClient.prepare_run

    def prepare_synthetic(client, run, requirements, **kwargs):
        client.source = source
        with patch(
            "jma_gpv_weather.grib.read_grib_records",
            partial(fixture.records, initial=run.initial_time_utc),
        ):
            return prepare(client, run, requirements, **kwargs)

    monkeypatch.setattr(GsmClient, "prepare_run", prepare_synthetic)
    output = tmp_path / "gsm"
    prepare_gsm_feed.generate(output, tmp_path / "cache", now)
    path = output / "catalog.json"
    catalog = GsmCatalog.model_validate_json(path.read_bytes())
    assert {a.last_hour for a in catalog.assets} >= {132, 264}
    monkeypatch.setattr(GsmClient, "prepare_run", prepare)
    departure = initial + timedelta(hours=167, minutes=50) + timedelta(hours=9)
    state = reference_state(
        feed=str(tmp_path / "no-msm"),
        gsm_feed=str(output),
        flight_date=str(departure.date()),
        departure_time=departure.strftime("%H:%M"),
    )
    assert state["outcome"]["status"] == "READY_FOR_COPY"
    assert state["outcome"]["selected_forecast_model"] == "GSM"
    assert state["outcome"]["selected_forecast_run_id"] == initial.strftime("%Y%m%d%H%M%S")
    before = path.read_bytes()
    monkeypatch.setattr(prepare_gsm_feed, "acquire_listings", lambda *_: {})
    with pytest.raises(ValueError, match="No recent complete"):
        prepare_gsm_feed.generate(output, tmp_path / "cache", now)
    assert path.read_bytes() == before
