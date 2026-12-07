from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from jma_gpv_weather import (
    AloftQuery,
    MsmClient,
    MsmPreparedData,
    RunId,
    SurfaceTemperatureQuery,
)

from autonavlog.domain.enums import Availability, WeatherRequestKind
from autonavlog.domain.project import Project
from autonavlog.domain.weather import ForecastRequirement, WeatherRequest
from autonavlog.weather.local_msm import LocalMsmWeather, LocalWeatherError, coverage_message
from scripts.local_reference import reference_state

CHECK_DATETIME_MESSAGE = (
    "選択した日時の気象予報を利用できません。"
    "出発日時を確認するか、時間を置いてもう一度お試しください。"
)
TRY_LATER_MESSAGE = "現在、気象データを利用できません。しばらく待ってからもう一度お試しください。"
FEED = Path(__file__).resolve().parents[1] / "fixtures/msm-portable"
OLD, NEW = "20260915180000", "20260915210000"


@pytest.fixture
def catalog():
    value = json.loads((FEED / "catalog.json").read_text())
    now = datetime.now(UTC)
    value.update(generated_at=now.isoformat(), expires_at=(now + timedelta(hours=1)).isoformat())
    return value


@pytest.fixture
def project():
    return Project.model_validate(reference_state(feed=str(FEED))["project"])


@pytest.fixture
def requirement():
    return ForecastRequirement(
        valid_times_utc=(datetime(2026, 9, 16, 4, 30, tzinfo=UTC),),
        require_surface_temperature=True,
    )


def setup_weather(project, requirement, catalog, run=None):
    project = project.model_copy(update={"selected_forecast_run_id": run})
    weather = LocalMsmWeather()
    asset = json.loads(weather.plan(project, requirement, json.dumps(catalog)))
    weather.accept((FEED / asset["file"]).read_bytes(), asset["sha256"])
    return weather, asset


@pytest.mark.parametrize(
    "options",
    [
        {"strong_wind": True, "forecast": True},
        {"strong_wind": True, "feed": str(FEED)},
    ],
)
def test_reference_rejects_strong_wind_with_forecast_sources(options):
    with pytest.raises(ValueError, match="strong_wind is available only for FTD weather"):
        reference_state(**options)


def test_portable_provider_keeps_run_selection_and_upstream_values(project, requirement, catalog):
    for run in [None, OLD]:
        weather, asset = setup_weather(project, requirement, catalog, run)
        assert asset["run"] == (run or NEW)
        status = weather.provider.inspect_run_status(asset["run"], requirement)
        assert status.selected_run_id == asset["run"]
        assert status.update_available == (run == OLD)
        weather.provider.prepare_run(asset["run"], requirement)
        requests = [
            WeatherRequest(
                request_id=kind.value,
                kind=kind,
                latitude_deg=32.1,
                longitude_deg=131.2,
                valid_time_utc=requirement.valid_times_utc[0],
                altitude_ft_msl=6500,
                elevation_ft_msl=20,
            )
            for kind in [WeatherRequestKind.ALOFT, WeatherRequestKind.SURFACE_TEMPERATURE]
        ]
        results = weather.provider.query_batch(asset["run"], requests)
        data = MsmPreparedData.from_bytes((FEED / asset["file"]).read_bytes())
        native = MsmClient().prepare_run(
            RunId(data.selection.run_utc),
            weather.provider._requirement(requirement),
            prepared_data=data,
        )
        expected = native.query_many(
            [
                AloftQuery(32.1, 131.2, requirement.valid_times_utc[0], 6500 * 0.3048),
                SurfaceTemperatureQuery(32.1, 131.2, requirement.valid_times_utc[0]),
            ]
        )
        for actual, reference in zip(results, expected, strict=True):
            assert actual.availability == Availability.AVAILABLE
            assert actual.values == reference.values
            provenance = actual.metadata["provenance"]
            assert provenance["source_hashes"] == reference.provenance.source_hashes
            assert provenance["source_urls"] == list(reference.provenance.source_urls)
            assert provenance["initial_time_utc"].startswith("2026-09-15")


@pytest.mark.parametrize(
    "kind,code",
    [
        ("missing_listing", "WEATHER_DISCOVERY_FAILED"),
        ("empty_listing", "WEATHER_RUN_UNAVAILABLE"),
        ("missing_asset", "WEATHER_PREPARED_UNAVAILABLE"),
        ("invalid", "WEATHER_CATALOG_INVALID"),
        ("naive_timestamp", "WEATHER_CATALOG_INVALID"),
        ("reversed_timestamps", "WEATHER_CATALOG_INVALID"),
        ("outside_model", "WEATHER_OUT_OF_COVERAGE"),
    ],
)
def test_failure_kinds_do_not_become_model_coverage(project, requirement, catalog, kind, code):
    if kind == "missing_listing":
        catalog["listings"] = {}
    elif kind == "empty_listing":
        catalog["listings"] = dict.fromkeys(catalog["listings"], "")
    elif kind == "missing_asset":
        catalog["assets"] = []
    elif kind == "invalid":
        catalog["schema_version"] = 2
    elif kind == "naive_timestamp":
        catalog["generated_at"] = "2026-09-16T00:00:00"
    elif kind == "reversed_timestamps":
        catalog["expires_at"] = catalog["generated_at"]
    else:
        project.route_nodes[0].latitude_deg = 80
    with pytest.raises(LocalWeatherError) as error:
        LocalMsmWeather().plan(project, requirement, json.dumps(catalog))
    assert error.value.code == code
    if kind in {"empty_listing", "missing_asset"}:
        assert str(error.value) == CHECK_DATETIME_MESSAGE


@pytest.mark.parametrize(
    "generated_offset,expires_offset",
    [(180, 21780), (300, 21900), (301, 21901), (86400, 108000),
     (-21600, 0), (-21601, -1), (-21599, 1)],
)
def test_catalog_clock_offsets_do_not_block_valid_msm(
    project, requirement, catalog, generated_offset, expires_offset
):
    now = datetime.now(UTC)
    catalog.update(
        generated_at=(now + timedelta(seconds=generated_offset)).isoformat(),
        expires_at=(now + timedelta(seconds=expires_offset)).isoformat(),
    )
    weather = LocalMsmWeather()
    asset = json.loads(weather.plan(project, requirement, json.dumps(catalog)))
    assert asset["run"] == NEW
    weather.accept((FEED / asset["file"]).read_bytes(), asset["sha256"])


@pytest.mark.parametrize("model", ["MSM", "GSM"])
@pytest.mark.parametrize("days", [-1, 1])
def test_portable_catalog_accepts_future_generation_and_preserves_gsm_expiry(catalog, model, days):
    from autonavlog.weather.local_forecast import LocalForecastWeather

    generated_at = datetime.now(UTC) + timedelta(days=days)
    catalog.update(
        generated_at=generated_at.isoformat(),
        expires_at=(generated_at + timedelta(hours=6)).isoformat(),
    )
    weather = LocalForecastWeather()
    if model == "GSM" and days < 0:
        with pytest.raises(LocalWeatherError) as error:
            weather.catalog(model, json.dumps(catalog))
        assert error.value.code == "WEATHER_CATALOG_EXPIRED"
        assert str(error.value) == TRY_LATER_MESSAGE
        assert weather.clients[model].catalog is None
    else:
        weather.catalog(model, json.dumps(catalog))
        assert weather.clients[model].catalog.generated_at == generated_at


@pytest.mark.parametrize("damage", ["hash", "zip", "wrong_run", "missing_field"])
def test_payload_failure_never_reuses_previous_arrays(project, requirement, catalog, damage):
    weather, asset = setup_weather(project, requirement, catalog, OLD)
    asset = json.loads(
        weather.plan(
            project.model_copy(update={"selected_forecast_run_id": NEW}),
            requirement,
            json.dumps(catalog),
        )
    )
    assert weather.client.data is None
    payload = (FEED / asset["file"]).read_bytes()
    digest = asset["sha256"]
    expected = "WEATHER_PAYLOAD_INTEGRITY_FAILED"
    if damage == "hash":
        digest = "0" * 64
    elif damage == "zip":
        payload = b"invalid portable archive"
        digest = hashlib.sha256(payload).hexdigest()
    elif damage == "wrong_run":
        other = next(item for item in catalog["assets"] if item["run"] == OLD)
        payload, digest = (FEED / other["file"]).read_bytes(), other["sha256"]
    else:
        data = MsmPreparedData.from_bytes(payload)
        data = MsmPreparedData(data.selection, {}, data.pressure, data.source_hashes)
        payload = data.to_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        expected = "WEATHER_PREPARED_UNAVAILABLE"
    with pytest.raises(LocalWeatherError) as error:
        weather.accept(payload, digest)
    assert error.value.code == expected
    assert str(error.value) == (
        CHECK_DATETIME_MESSAGE if damage == "missing_field" else TRY_LATER_MESSAGE
    )


def test_hgt_exclusion_remains_distinct_from_unavailable_source(project, requirement, catalog):
    weather, asset = setup_weather(project, requirement, catalog)
    weather.provider.prepare_run(asset["run"], requirement)
    request = WeatherRequest(
        request_id="hgt",
        kind=WeatherRequestKind.ALOFT,
        latitude_deg=32.1,
        longitude_deg=131.2,
        valid_time_utc=requirement.valid_times_utc[0],
        altitude_ft_msl=30000,
    )
    result = weather.provider.query_batch(asset["run"], [request])[0]
    assert result.metadata["altitude_coverage"]["reason_code"] == "ALTITUDE_OUTSIDE_HGT_RANGE"
    outside = request.model_copy(update={"latitude_deg": 34.5, "altitude_ft_msl": 6500})
    result = weather.provider.query_batch(asset["run"], [outside])[0]
    assert result.metadata["altitude_coverage"]["reason_code"] == "SOURCE_VALUE_UNAVAILABLE"


@pytest.mark.parametrize("reasons, expected", [
    (("NO_SPEC_COMPATIBLE_RUN",), CHECK_DATETIME_MESSAGE),
    (("UNKNOWN_REASON",), "UNKNOWN_REASON"),
    (("NO_SPEC_COMPATIBLE_RUN", "UNKNOWN_REASON"),
     f"{CHECK_DATETIME_MESSAGE}, UNKNOWN_REASON"),
])
def test_time_coverage_message_preserves_other_reasons(reasons, expected):
    assert coverage_message(reasons) == expected


def test_plan_outside_selected_run_time_uses_approved_message(project, requirement, catalog):
    project = project.model_copy(update={"selected_forecast_run_id": NEW})
    requirement = requirement.model_copy(update={
        "valid_times_utc": (datetime(2026, 9, 20, tzinfo=UTC),),
    })
    with pytest.raises(LocalWeatherError) as error:
        LocalMsmWeather().plan(project, requirement, json.dumps(catalog))
    assert error.value.code == "WEATHER_OUT_OF_COVERAGE"
    assert str(error.value) == CHECK_DATETIME_MESSAGE


@pytest.mark.parametrize("programming_error", [False, True])
def test_invalid_listing_and_programming_errors_never_become_acquisition_failure(
    project, requirement, catalog, monkeypatch, programming_error
):
    from jma_gpv_weather import MsmClient
    from jma_gpv_weather.errors import MsmError

    def invalid(*args, **kwargs):
        raise RuntimeError("bug") if programming_error else MsmError("malformed listing")

    monkeypatch.setattr(MsmClient, "discover_runs", invalid)
    with pytest.raises(LocalWeatherError) as error:
        LocalMsmWeather().plan(project, requirement, json.dumps(catalog))
    assert error.value.code == (
        "WEATHER_PROCESSING_FAILED" if programming_error else "WEATHER_CATALOG_INVALID"
    )
    assert str(error.value) == (
        "気象データの処理に失敗しました。ページを再読み込みしてから、もう一度お試しください。"
        if programming_error else TRY_LATER_MESSAGE
    )


@pytest.mark.parametrize("case", ["near", "boundary", "far", "missing"])
def test_final_temperature_below_msm_floor_uses_aloft_lapse_rate(
    project, requirement, catalog, case,
):
    from autonavlog.domain.weather import ForecastCoverageError, ForecastDataError

    weather, asset = setup_weather(project, requirement, catalog)
    run = asset["run"]
    weather.provider.prepare_run(run, requirement)
    request = WeatherRequest(
        request_id="visual:aloft", kind=WeatherRequestKind.ALOFT_TEMPERATURE,
        latitude_deg=32.1, longitude_deg=131.2,
        valid_time_utc=requirement.valid_times_utc[0], altitude_ft_msl=-100,
    )
    prepared = weather.provider._prepared[run]
    prepared.surface.clear()  # Surface fields cannot affect this correction.
    if case == "far":
        with pytest.raises(ForecastCoverageError):
            request = request.model_copy(update={"altitude_ft_msl": -5000})
            weather.provider.query_batch(run, [request])
        return
    if case == "missing":
        prepared.pressure.pop(next(key for key in prepared.pressure if key[2] == "tmp"))
        with pytest.raises(ForecastDataError):
            weather.provider.query_batch(run, [request])
        return
    if case == "boundary":
        coverage = prepared.check_altitude_coverage(weather.provider._to_query(request))
        floor_m = max(column["lowest_height_m"] for column in coverage.provenance.trace["columns"])
        request = request.model_copy(update={"altitude_ft_msl": floor_m / 0.3048 - 1000})
        boundary_requirement = requirement.model_copy(update={"coverage_requests": (request,)})
        weather.provider.check_run(run, boundary_requirement)
    actual, = weather.provider.query_batch(run, [request])
    assert actual.kind == WeatherRequestKind.ALOFT_TEMPERATURE
    assert actual.metadata["forecast_run_id"] == run
    assert actual.metadata["requested_altitude_ft_msl"] == request.altitude_ft_msl
    assert actual.metadata["temperature_substitution"] == "MSM_LOWEST_HGT_LAPSE_RATE"
    assert actual.values["temperature_c"] == pytest.approx(
        actual.metadata["reference_temperature_c"] +
        (actual.metadata["reference_altitude_ft_msl"] - request.altitude_ft_msl) * 2.0 / 1000,
    )


def test_final_provider_requirement_and_actual_query_are_checked():
    from types import SimpleNamespace

    from autonavlog.domain.enums import Availability
    from autonavlog.weather.complete_forecast import CompleteForecastProvider
    from autonavlog.weather.local_msm import LocalWeatherError

    calls = []

    class Provider:
        def inspect_run_status(self, run, requirement):
            return SimpleNamespace(selected_run_covers_requirement=requirement != "outside")

        def prepare_run(self, run, requirement):
            calls.append(requirement)
            if requirement == "final":
                raise LocalWeatherError("WEATHER_PREPARED_UNAVAILABLE", "missing final time")

        def query_batch(self, run, requests):
            return [SimpleNamespace(availability=Availability.UNAVAILABLE)]

    provider = CompleteForecastProvider(Provider())
    with pytest.raises(LocalWeatherError):
        provider.inspect_run_status("run", "final")
    assert calls == ["final"]
    assert provider.failure_code == "WEATHER_PREPARED_UNAVAILABLE"
    provider.inspect_run_status("run", "outside")
    assert provider.failure_code == "FORECAST_RUN_OUT_OF_COVERAGE"
    assert str(provider.failure) == (
        "この経路の飛行時間帯が、使用中の気象予報の対象範囲外です。"
        "出発日時や経路を確認してください。"
    )
    assert calls == ["final"]
    with pytest.raises(LocalWeatherError) as error:
        provider.query_batch("run", [])
    assert error.value.code == "WEATHER_PREPARED_UNAVAILABLE"
    assert str(error.value) == CHECK_DATETIME_MESSAGE
