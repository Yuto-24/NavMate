"""The same synchronous application action resumes at the portable IO boundary."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from autonavlog.local import LocalApplication
from scripts.local_reference import reference_state

ROOT = Path(__file__).resolve().parents[2]
FEED = ROOT / "tests/fixtures/msm-portable"
CHECK_DATETIME_MESSAGE = (
    "選択した日時の気象予報を利用できません。"
    "出発日時を確認するか、時間を置いてもう一度お試しください。"
)


def catalog_text(feed=FEED):
    catalog = json.loads((feed / "catalog.json").read_text())
    now = datetime.now(UTC)
    catalog.update(generated_at=now.isoformat(), expires_at=(now + timedelta(hours=1)).isoformat())
    return json.dumps(catalog)


@pytest.fixture
def local():
    application = LocalApplication(ROOT / "data")
    state = reference_state(feed=str(FEED))
    application.dispatch("bootstrap", state["workingRecovery"])
    yield application
    application.close()


def resume(local, requests, feeds=None):
    for _ in range(20):
        response = json.loads(local.dispatch_response("calculate"))
        if "weather_request" not in response:
            return response
        request = response["weather_request"]
        requests.append(request)
        model = request["model"]
        if feeds is None:
            assert model == "MSM"
        feed = FEED if feeds is None else feeds[model]
        if request["kind"] == "catalog":
            assert local.weather_catalog(model, catalog_text(feed)) == "{}"
        else:
            asset = request["asset"]
            assert local.accept_weather(model, (feed / asset["file"]).read_bytes(),
                                        asset["sha256"]) == "{}"
    pytest.fail("portable IO replay failed to converge")


def test_msm_calculation_resumes_without_gsm_or_publishing_partial_result(local, monkeypatch):
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: pytest.fail("native IO"))
    before = local.session.last_calculation
    local.begin_weather()
    suspended = json.loads(local.dispatch_response("calculate"))
    assert suspended["weather_request"] == {"model": "MSM", "kind": "catalog", "asset": None}
    assert local.session.last_calculation is before
    requests = []
    state = resume(local, requests)
    assert "error" not in state
    assert state["outcome"]["selected_forecast_model"] == "MSM"
    assert state["outcome"]["status"] == "READY_FOR_COPY"
    assert [r["kind"] for r in requests] == ["catalog", "prepared"]
    assert not local.local_weather.clients["GSM"].payloads
    local.begin_weather()
    assert not local.local_weather.clients["MSM"].payloads
    assert "weather_request" in json.loads(local.dispatch_response("calculate"))


def test_corrupt_or_missing_payload_keeps_last_good_and_never_requests_gsm(local):
    local.begin_weather()
    before = local.session.last_calculation.model_dump(mode="json")
    assert local.weather_catalog("MSM", catalog_text()) == "{}"
    request = json.loads(local.dispatch_response("calculate"))["weather_request"]
    error = json.loads(local.accept_weather("MSM", b"bad", request["asset"]["sha256"]))
    assert error["error"]["code"] == "WEATHER_PAYLOAD_INTEGRITY_FAILED"
    assert error["error"]["message"] == (
        "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。"
    )
    assert local.session.last_calculation.model_dump(mode="json") == before
    catalog = json.loads(catalog_text())
    catalog["assets"] = []
    local.begin_weather()
    assert local.weather_catalog("MSM", json.dumps(catalog)) == "{}"
    state = json.loads(local.dispatch_response("calculate"))
    assert "weather_request" not in state
    assert state["error"]["code"] == "WEATHER_PREPARED_UNAVAILABLE"
    assert state["error"]["message"] == CHECK_DATETIME_MESSAGE
    assert local.session.last_calculation.model_dump(mode="json") == before
    assert local.local_weather.clients["GSM"].catalog is None


def test_portable_replay_retains_last_success_until_refresh_completes(local):
    local.session.project.selected_forecast_run_id = "20260915180000"
    local.session.project.selected_forecast_model = "MSM"
    local.session.project.descent_rate_fpm = 1000
    local.begin_weather()
    requests = []
    first = resume(local, requests)
    assert first["outcome"]["selected_forecast_run_id"] == "20260915180000"
    assert any(i["code"] == "FORECAST_UPDATE_AVAILABLE" for i in first["outcome"]["issues"])
    assert [r["asset"]["run"] for r in requests if r["asset"]] == [
        "20260915180000", "20260915210000",
    ]
    last = local.session.last_calculation
    local.begin_weather()
    assert "weather_request" in json.loads(local.dispatch_response("calculate"))
    assert local.app.forecast_refresh_requested(local.session, local.session.project)
    assert local.session.last_calculation is last
    second = resume(local, [])
    assert second["outcome"]["selected_forecast_run_id"] == "20260915210000"
    assert local.app.forecast_refresh_requested(local.session, local.session.project)


@pytest.mark.parametrize("pinned", [False, True])
def test_public_gsm_portable_fallback_preserves_one_model_and_last_calculation(local, pinned):
    if not pinned:
        local.session.project.selected_forecast_model = None
        local.session.project.selected_forecast_run_id = None
    feeds = {"MSM": ROOT / "tests/fixtures/forecast-policy/msm-outside-hgt",
             "GSM": ROOT / "tests/fixtures/forecast-policy/gsm"}
    local.begin_weather()
    requests = []
    state = resume(local, requests, feeds)
    outcome = state["outcome"]
    assert outcome["status"] == "READY_FOR_COPY"
    assert (outcome["selected_forecast_model"], outcome["selected_forecast_run_id"]) == (
        "GSM", "20260915060000",
    )
    assert outcome["forecast_provenance"]["fallback_from"] == "MSM"
    assert outcome["forecast_provenance"]["coverage_reason_codes"] == ["ALTITUDE_OUTSIDE_HGT_RANGE"]
    assert [r["model"] for r in requests] == ["MSM", "MSM", "MSM", "GSM", "GSM"]
    last = state["workingRecovery"]["last_calculation"]
    assert last["project"]["selected_forecast_model"] == "GSM"
    assert last["outcome"]["forecast_provenance"] == outcome["forecast_provenance"]
    assert last["forecast_metadata"]["model"] == "GSM"
    weather = local.session.calculation_service.last_weather_results
    assert weather
    assert all(result.metadata["provenance"]["trace"]["model"] == "GSM_JAPAN"
               for result in weather)


def test_actual_newest_msm_hgt_exclusion_still_prefers_older_msm(local):
    local.session.project.selected_forecast_model = None
    local.session.project.selected_forecast_run_id = None
    local.begin_weather()
    requests = []
    state = resume(local, requests, {
        "MSM": ROOT / "tests/fixtures/forecast-policy/msm-newest-outside-hgt",
    })
    assert state["outcome"]["selected_forecast_model"] == "MSM"
    assert state["outcome"]["selected_forecast_run_id"] == "20260915180000"
    assert state["outcome"]["status"] == "READY_FOR_COPY"
    assert all(r["model"] == "MSM" for r in requests)


def test_all_actual_source_value_failures_block_without_gsm(local):
    before = local.session.last_calculation.model_dump(mode="json")
    local.session.project.selected_forecast_model = None
    local.session.project.selected_forecast_run_id = None
    local.begin_weather()
    requests = []
    state = resume(local, requests, {
        "MSM": ROOT / "tests/fixtures/forecast-policy/msm-source-unavailable",
    })
    assert any(i["code"] == "FORECAST_PREPARE_FAILED" for i in state["outcome"]["issues"])
    assert [r["kind"] for r in requests] == ["catalog", "prepared", "prepared"]
    assert local.session.last_calculation.model_dump(mode="json") == before


def test_portable_gsm_changed_inputs_pin_then_unchanged_action_returns_to_msm(local):
    local.session.project.selected_forecast_model = "GSM"
    local.session.project.selected_forecast_run_id = "20260915060000"
    local.session.project.descent_rate_fpm = 1000
    feeds = {"MSM": FEED, "GSM": ROOT / "tests/fixtures/forecast-policy/gsm"}
    local.begin_weather()
    first = resume(local, [], feeds)
    assert first["outcome"]["selected_forecast_model"] == "GSM"
    assert any(i["code"] == "FORECAST_UPDATE_AVAILABLE" for i in first["outcome"]["issues"])
    local.begin_weather()
    second = resume(local, [], feeds)
    assert second["outcome"]["selected_forecast_model"] == "MSM"
    assert second["outcome"]["selected_forecast_run_id"] == "20260915210000"


def test_missing_older_msm_delivery_is_not_evidence_for_gsm_fallback(local, monkeypatch):
    import sys

    original_catalog_text = catalog_text

    def full_source_catalog(feed=FEED):
        value = json.loads(original_catalog_text(feed))
        value["listings"] = json.loads((FEED / "catalog.json").read_text())["listings"]
        return json.dumps(value)

    monkeypatch.setattr(sys.modules[__name__], "catalog_text", full_source_catalog)
    local.session.project.selected_forecast_model = None
    local.session.project.selected_forecast_run_id = None
    last = local.session.last_calculation.model_dump(mode="json")
    local.begin_weather()
    requests = []
    state = resume(local, requests, {
        "MSM": ROOT / "tests/fixtures/forecast-policy/msm-outside-hgt",
    })
    assert state["error"]["code"] == "WEATHER_PREPARED_UNAVAILABLE"
    assert len(requests) == 3  # catalog and two evaluated Runs; older asset is absent
    assert local.session.last_calculation.model_dump(mode="json") == last
    assert local.local_weather.clients["GSM"].catalog is None


def test_invalid_input_stops_before_acquiring_weather(local):
    local.session.project.sections = []

    class NoWeather:
        def __getattr__(self, _name):
            raise AssertionError("invalid input reached weather")

    local.session.weather_provider = NoWeather()
    result = json.loads(local.dispatch_response("validateCalculation"))
    assert result["error"]["code"] == "VALIDATION_FAILED"


@pytest.mark.parametrize("model", ["MSM", "GSM"])
@pytest.mark.parametrize("missing_listing", [False, True])
def test_absent_source_listing_stops_selection_with_original_weather_error(
    local, model, missing_listing,
):
    feed = FEED if model == "MSM" else ROOT / "tests/fixtures/forecast-policy/gsm"
    local.session.project.selected_forecast_model = model
    local.session.project.selected_forecast_run_id = (
        "20260915210000" if model == "MSM" else "20260915060000"
    )
    local.session.project.descent_rate_fpm = 1000
    before = local.session.last_calculation.model_dump(mode="json")
    value = json.loads(catalog_text(feed))
    value["listings"] = {} if missing_listing else {url: "" for url in value["listings"]}
    local.begin_weather()
    assert local.weather_catalog(model, json.dumps(value)) == "{}"
    result = json.loads(local.dispatch_response("calculate"))
    assert result["error"]["code"] == (
        "WEATHER_DISCOVERY_FAILED" if missing_listing else "WEATHER_RUN_UNAVAILABLE"
    )
    assert result["error"]["message"] == (
        "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。"
        if missing_listing else CHECK_DATETIME_MESSAGE
    )
    assert local.session.last_calculation.model_dump(mode="json") == before
    other_model = "GSM" if model == "MSM" else "MSM"
    assert local.local_weather.clients[other_model].catalog is None


def test_partial_msm_listing_without_compatible_run_keeps_last_calculation(local):
    local.session.project.selected_forecast_model = None
    local.session.project.selected_forecast_run_id = None
    before = local.session.last_calculation.model_dump(mode="json")
    catalog = json.loads(catalog_text())
    # The flight date was checked, but the other dates needed by discovery were not.
    url = next(url for url in catalog["listings"] if url.endswith("/2026/09/15"))
    catalog["listings"] = {url: ""}
    local.begin_weather()
    assert local.weather_catalog("MSM", json.dumps(catalog)) == "{}"

    result = json.loads(local.dispatch_response("calculate"))

    assert result["error"]["code"] == "WEATHER_RUN_UNAVAILABLE"
    assert result["error"]["message"] == CHECK_DATETIME_MESSAGE
    assert local.session.last_calculation.model_dump(mode="json") == before


@pytest.mark.parametrize("pinned, run, eta, departure_pa, arrival_pa", [
    (False, "20260915210000", "03:50:57.629", 101403.44571036019, 101412.63791714243),
    (True, "20260915180000", "03:51:00.523", 101368.71670645394, 101408.65748432341),
])
def test_wb_mslp_reads_only_the_calculated_run(
    local, pinned, run, eta, departure_pa, arrival_pa,
):
    if pinned:
        local.session.project.selected_forecast_run_id = run
        local.session.project.selected_forecast_model = "MSM"
        local.session.project.descent_rate_fpm = 1000
    local.begin_weather()
    requests = []
    state = resume(local, requests)
    assert state["outcome"]["selected_forecast_run_id"] == run
    before = local.dispatch("state")
    asset = next(r["asset"] for r in requests if r["asset"] and r["asset"]["run"] == run)

    def query(**target):
        return json.loads(local.dispatch_response("wbMslp", target))

    for airport_id, valid, pa, hours in (
        ("RJFM", "03:00:00.000", departure_pa, ["03"]),
        ("RJFS", eta, arrival_pa, ["03", "04"]),
    ):
        airport = next(a for a in state["airports"] if a["id"] == airport_id)
        target = dict(model="MSM", runId=run, airportId=airport_id,
                      latitudeDeg=airport["latitudeDeg"], longitudeDeg=airport["longitudeDeg"],
                      validTimeUtc=f"2026-09-16T{valid}Z")
        assert query(**target) == {
            **target, "mslpPa": pytest.approx(pa, abs=1e-8), "assetSha256": asset["sha256"],
            "usedTimesUtc": [f"2026-09-16T{hour}:00:00.000Z" for hour in hours],
        }
    assert query(**dict(target, validTimeUtc="2026-09-16T07:00:00.000Z")) == {
        "reason": "TIME_OUTSIDE_COVERAGE",
    }
    assert query(**dict(target, runId="20260915210000" if pinned else "20260915180000")) is None
    assert query(**dict(target, model="GSM")) is None
    assert local.dispatch("state") == before
    expected = query(**target)
    metadata = state["workingRecovery"]["last_calculation"]["forecast_metadata"]
    samples = metadata["wb_mslp_samples_v1"]
    assert len(samples) == 2 and samples[-1] == expected
    # The live query remains current-worker only. Previous values are explicitly
    # read from the last calculation snapshot by the W&B input consumer.
    local.begin_weather()
    assert query(**target) is None
    restored = LocalApplication(ROOT / "data")
    try:
        loaded = json.loads(restored.dispatch("bootstrap", state["workingRecovery"]))
        assert not restored.local_weather.clients["MSM"].payloads
        saved = loaded["workingRecovery"]["last_calculation"]["forecast_metadata"]
        assert saved["wb_mslp_samples_v1"] == samples
        assert restored.dispatch("wbMslp", target) == "null"
        restored.session.project.planned_departure_time_jst += timedelta(hours=1)
        assert restored.dispatch("wbMslp", target) == "null"
        restored.session.project.selected_forecast_run_id = "20260916000000"
        assert restored.dispatch("wbMslp", target) == "null"
        restored.session.project.selected_forecast_model = "GSM"
        assert restored.dispatch("wbMslp", target) == "null"
        restored.session.project.departure_airport_id = "RJFK"
        assert restored.dispatch("wbMslp", target) == "null"
    finally:
        restored.close()


def test_wb_mslp_uses_the_matching_tile_digest_and_never_requests_another(local):
    from autonavlog.weather.local_msm import RegionalAsset

    local.begin_weather()
    state = resume(local, [])
    client = local.local_weather.clients["MSM"]
    run = state["outcome"]["selected_forecast_run_id"]
    original, = client.prepared_tiles[run]
    miyazaki = RegionalAsset(**original.model_dump(), region=16)
    other = miyazaki.model_copy(update={"region": 24, "sha256": "a" * 64})
    client.prepared_tiles[run] = [miyazaki, other]
    client.prepared_assets[run] = other.sha256
    airport = next(a for a in state["airports"] if a["id"] == "RJFM")
    target = dict(model="MSM", runId=run, airportId=airport["id"],
                  latitudeDeg=airport["latitudeDeg"], longitudeDeg=airport["longitudeDeg"],
                  validTimeUtc="2026-09-16T03:00:00.000Z")
    assert json.loads(local.dispatch("wbMslp", target))["assetSha256"] == miyazaki.sha256
    assert local.dispatch("wbMslp", dict(target, latitudeDeg=36)) == "null"
    client.prepared_tiles[run] = [other]
    assert json.loads(local.dispatch_response("wbMslp", target)) == {"reason": "DATA_NOT_PREPARED"}
