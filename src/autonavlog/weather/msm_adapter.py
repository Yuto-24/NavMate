from __future__ import annotations

from collections.abc import Sequence
from dataclasses import asdict, is_dataclass
from datetime import UTC, datetime
from math import isfinite
from numbers import Integral, Real
from pathlib import Path
from typing import Any

from autonavlog.domain.enums import Availability, WeatherRequestKind
from autonavlog.domain.weather import (
    ForecastCoverageError,
    ForecastDataError,
    ForecastModel,
    ForecastRequirement,
    ForecastRun,
    PreparedForecastRun,
    RunSelectionStatus,
    WeatherRequest,
    WeatherResult,
)

FT_TO_M = 0.3048


def _jsonable(value: Any) -> Any:
    if is_dataclass(value) and not isinstance(value, type):
        return _jsonable(asdict(value))
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat()
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    if isinstance(value, bool):
        return value
    if isinstance(value, Integral):
        return int(value)
    if isinstance(value, Real):
        return float(value)
    return value


class MsmWeatherProvider:
    """Adapter for jma-gpv-weather v0.6.0; no GRIB or cache internals leak upstream."""

    package_version = "0.6.0"
    model: ForecastModel = "MSM"

    def __init__(
        self,
        cache_dir: str | Path,
        client: Any | None = None,
    ):
        try:
            import jma_gpv_weather
        except ImportError as error:
            raise RuntimeError(
                "jma-gpv-weather 0.6.0 is required for MsmWeatherProvider"
            ) from error
        if getattr(jma_gpv_weather, "__version__", None) != self.package_version:
            raise RuntimeError("MsmWeatherProvider requires jma-gpv-weather 0.6.0 exactly")
        self._msm = jma_gpv_weather
        self.client = client or jma_gpv_weather.MsmClient(cache_dir=cache_dir)
        self._desktop_discovery = client is None
        self._native_bounds = self.client.bounds if client is None else None
        self._prepared: dict[str, Any] = {}
        self._candidate_listings: dict[str, str] = {}
        self._checked_requirements: dict[str, ForecastRequirement] = {}

    def begin_calculation(self) -> None:
        """Share one complete discovery snapshot within this user action only."""
        if self._native_bounds is not None:
            self.client.bounds = self._native_bounds
        self._candidate_listings.clear()
        self._prepared.clear()
        self._checked_requirements.clear()

    def _check_spec(self, requirement: ForecastRequirement, run: str | None = None) -> None:
        coverage = self.client.check_coverage(
            self._requirement(requirement),
            run=None if run is None else self._run_id(run),
            points=tuple(
                self._msm.CoveragePoint(
                    request.latitude_deg,
                    request.longitude_deg,
                    None if request.altitude_ft_msl is None
                    else request.altitude_ft_msl * FT_TO_M,
                )
                for request in requirement.coverage_requests
            ) + tuple(self._msm.CoveragePoint(latitude, longitude)
                      for latitude, longitude in requirement.route_points),
        )
        if coverage.outside_spec:
            raise ForecastCoverageError(coverage.reason_codes)
        # REQUIRES_HGT deliberately continues to the public prepared query API.

    def _discover_candidates(self, requirement: ForecastRequirement) -> Any:
        native = self._requirement(requirement)
        if self._desktop_discovery:
            # Desktop MSM discovery swallows individual listing errors.
            # Its public acquired-listing boundary preserves errors, so obtain a
            # complete mapping via the library's source before invoking discovery.
            for url in self.client.listing_urls(native):
                if url not in self._candidate_listings:
                    self._candidate_listings[url] = self.client.source.read_listing(url)
            return self.client.discover_runs(native, listings=self._candidate_listings)
        return self.client.discover_runs(native)

    def candidate_runs(self, requirement: ForecastRequirement) -> Sequence[str]:
        self._check_spec(requirement)
        return tuple(str(self._msm.RunId(run.run_utc))
                     for run in self._discover_candidates(requirement))

    def check_run(self, run: str, requirement: ForecastRequirement) -> None:
        self._checked_requirements.pop(run, None)
        self._check_spec(requirement, run)
        selections = self._discover_candidates(requirement)
        prepared = self._prepare_candidate(run, requirement, selections)
        self._prepared[run] = prepared
        altitude_exclusions: list[str] = []
        queries: list[WeatherRequest] = []
        for request in requirement.coverage_requests:
            if request.kind in (WeatherRequestKind.ALOFT, WeatherRequestKind.ALOFT_TEMPERATURE):
                result = prepared.check_altitude_coverage(self._to_query(request))
                if result.reason_code == "ALTITUDE_OUTSIDE_HGT_RANGE":
                    if self._temperature_floor(request, result) is not None:
                        queries.append(request)
                        continue
                    altitude_exclusions.append(result.reason_code)
                    continue
                if result.availability != self._msm.Availability.AVAILABLE:
                    raise ForecastDataError(result.reason_code or "WEATHER_PROCESSING_FAILED")
            queries.append(request)
        # Check the remaining variables too: an HGT exclusion must not hide a
        # missing source value or a processing failure elsewhere in the request.
        for result in self.query_batch(run, queries):
            if result.availability != Availability.AVAILABLE:
                raise ForecastDataError(result.reason_code or "WEATHER_PROCESSING_FAILED")
        if altitude_exclusions:
            raise ForecastCoverageError(tuple(dict.fromkeys(altitude_exclusions)))
        self._checked_requirements[run] = requirement

    def latest_run_confirmed(self, run: str) -> bool:
        """Local cache alone cannot establish the current latest Run."""
        confirmed = getattr(self.client, "current_runs", None)
        return self._desktop_discovery if confirmed is None else run in confirmed

    def _expand_native_bounds(self, requirement: ForecastRequirement) -> None:
        # Request geometry is application input. Cropping and interpolation halos
        # remain library-owned. Preserve the existing region/cache for ordinary
        # routes, but do not mistake its default crop for the model's domain.
        if self._native_bounds is None:
            return
        points = [*requirement.route_points, *(
            (request.latitude_deg, request.longitude_deg)
            for request in requirement.coverage_requests
        )]
        if not points:
            return
        bounds = self.client.bounds
        self.client.bounds = self._msm.Bounds(
            min(bounds.lat_min, *(p[0] for p in points)),
            max(bounds.lat_max, *(p[0] for p in points)),
            min(bounds.lon_min, *(p[1] for p in points)),
            max(bounds.lon_max, *(p[1] for p in points)),
        )

    def _prepare_candidate(
        self, run: str, requirement: ForecastRequirement, selections: Any,
    ) -> Any:
        from jma_gpv_weather.errors import MsmError

        self._expand_native_bounds(requirement)
        try:
            return self.client.prepare_run(
                self._run_id(run), self._requirement(requirement),
                available_runs=selections, terrain_provider=None,
            )
        except MsmError as error:
            raise ForecastDataError(str(error)) from error

    def _requirement(self, requirement: ForecastRequirement) -> Any:
        variables = set()
        if requirement.require_aloft_wind:
            variables.add(self._msm.WeatherVariable.ALOFT_WIND)
        if requirement.require_aloft_temperature:
            variables.add(self._msm.WeatherVariable.ALOFT_TEMPERATURE)
        if requirement.require_surface_temperature:
            variables.add(self._msm.WeatherVariable.SURFACE_TEMPERATURE)
        return self._msm.ForecastRequirements(
            valid_times=tuple(sorted({
                *requirement.valid_times_utc,
                *(request.valid_time_utc for request in requirement.coverage_requests),
            })),
            variables=frozenset(variables),
        )

    def _run_id(self, value: str) -> Any:
        parsed = datetime.strptime(value, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
        return self._msm.RunId(parsed)

    def resolve_run(self, requirement: ForecastRequirement) -> ForecastRun:
        status = self.client.resolve_run(self._requirement(requirement), selected_run=None)
        if status.selected_run is None:
            raise RuntimeError("MSM did not select a compatible forecast run")
        selected = status.selected_run
        return ForecastRun(id=str(selected), initial_time_utc=selected.initial_time_utc)

    def inspect_run_status(
        self,
        selected_run_id: str,
        requirement: ForecastRequirement,
    ) -> RunSelectionStatus:
        status = self.client.resolve_run(
            self._requirement(requirement),
            selected_run=self._run_id(selected_run_id),
        )
        return RunSelectionStatus(
            selected_run_id=None if status.selected_run is None else str(status.selected_run),
            latest_compatible_run_id=(
                None if status.latest_compatible_run is None else str(status.latest_compatible_run)
            ),
            selected_run_covers_requirement=status.selected_run_covers_request,
            update_available=status.update_available,
            warnings=status.warnings,
        )

    def prepare_run(
        self,
        forecast_run_id: str,
        requirement: ForecastRequirement,
    ) -> PreparedForecastRun:
        if self._checked_requirements.get(forecast_run_id) != requirement:
            self._expand_native_bounds(requirement)
            self._prepared[forecast_run_id] = self.client.prepare_run(
                self._run_id(forecast_run_id),
                self._requirement(requirement),
                terrain_provider=None,
            )
        return PreparedForecastRun(
            forecast_run_id=forecast_run_id,
            requirement=requirement,
            metadata={
                "provider": "jma-gpv-weather",
                "model": self.model,
                "package_version": self.package_version,
                "surface_temperature_required": requirement.require_surface_temperature,
            },
        )

    def query_batch(
        self,
        forecast_run_id: str,
        requests: Sequence[WeatherRequest],
    ) -> Sequence[WeatherResult]:
        if forecast_run_id not in self._prepared:
            raise RuntimeError("MSM forecast run must be prepared before querying")
        prepared = self._prepared[forecast_run_id]
        effective_requests = []
        temperature_floors: dict[int, float] = {}
        for index, request in enumerate(requests):
            if self.model == "MSM" and request.kind == WeatherRequestKind.ALOFT_TEMPERATURE:
                coverage = prepared.check_altitude_coverage(self._to_query(request))
                floor_ft = self._temperature_floor(request, coverage)
                if floor_ft is not None:
                    temperature_floors[index] = floor_ft
                    request = request.model_copy(update={"altitude_ft_msl": floor_ft})
                elif coverage.reason_code == "ALTITUDE_OUTSIDE_HGT_RANGE":
                    raise ForecastCoverageError((coverage.reason_code,))
                elif coverage.availability != self._msm.Availability.AVAILABLE:
                    raise ForecastDataError(coverage.reason_code or "WEATHER_PROCESSING_FAILED")
            effective_requests.append(request)
        results = prepared.query_many([self._to_query(request) for request in effective_requests])
        if len(results) != len(requests):
            raise RuntimeError("MSM batch result count does not match request count")
        projected = tuple(
            self._from_result(request, result)
            for request, result in zip(effective_requests, results, strict=True)
        )
        for index, (request, result) in enumerate(zip(requests, projected, strict=True)):
            if index in temperature_floors:
                source_ft = temperature_floors[index]
                temperature = result.values.get("temperature_c")
                if (result.availability != Availability.AVAILABLE
                        or not isinstance(temperature, (int, float))
                        or not isfinite(temperature)):
                    raise ForecastDataError(result.reason_code or "WEATHER_PROCESSING_FAILED")
                assert request.altitude_ft_msl is not None
                correction = (source_ft - request.altitude_ft_msl) * 2.0 / 1_000.0
                result.values["temperature_c"] = temperature + correction
                if "temperature_k" in result.values:
                    result.values["temperature_k"] = temperature + correction + 273.15
                result.metadata.update({
                    "temperature_substitution": "MSM_LOWEST_HGT_LAPSE_RATE",
                    "forecast_run_id": forecast_run_id,
                    "latitude_deg": request.latitude_deg,
                    "longitude_deg": request.longitude_deg,
                    "requested_altitude_ft_msl": request.altitude_ft_msl,
                    "reference_altitude_ft_msl": source_ft,
                    "reference_temperature_c": temperature,
                    "temperature_adjustment_c": correction,
                    "lapse_rate_c_per_1000_ft": 2.0,
                })
            if (
                request.kind == WeatherRequestKind.ALOFT
                and result.availability == Availability.UNAVAILABLE
            ):
                coverage = prepared.check_altitude_coverage(self._to_query(request))
                result.metadata["altitude_coverage"] = {
                    "reason_code": coverage.reason_code,
                    "provenance": _jsonable(coverage.provenance),
                }
        return projected

    def _temperature_floor(self, request: WeatherRequest, coverage: Any) -> float | None:
        if (self.model != "MSM" or request.kind != WeatherRequestKind.ALOFT_TEMPERATURE
                or coverage.reason_code != "ALTITUDE_OUTSIDE_HGT_RANGE"
                or request.altitude_ft_msl is None):
            return None
        columns = coverage.provenance.trace["columns"]
        if not columns:
            return None
        # Use the lowest height supported by every interpolation corner and time.
        # Round up by a tiny margin so the feet/metres round trip stays in range.
        lower = max(float(c["lowest_height_m"]) for c in columns)
        upper = min(float(c["highest_height_m"]) for c in columns)
        source = (lower + 1e-6) / FT_TO_M
        difference = lower / FT_TO_M - request.altitude_ft_msl
        if source * FT_TO_M <= upper and 0 < difference <= 1_000.0:
            return source
        return None

    def _to_query(self, request: WeatherRequest) -> Any:
        if request.kind == WeatherRequestKind.SURFACE_TEMPERATURE:
            return self._msm.SurfaceTemperatureQuery(
                request.latitude_deg,
                request.longitude_deg,
                request.valid_time_utc,
            )
        if request.kind in (WeatherRequestKind.ALOFT, WeatherRequestKind.ALOFT_TEMPERATURE):
            if request.altitude_ft_msl is None:
                raise ValueError("aloft weather request requires altitude")
            query_type = (self._msm.AloftTemperatureQuery
                          if request.kind == WeatherRequestKind.ALOFT_TEMPERATURE
                          else self._msm.AloftQuery)
            return query_type(
                request.latitude_deg,
                request.longitude_deg,
                request.valid_time_utc,
                altitude_msl_m=request.altitude_ft_msl * FT_TO_M,
            )
        raise ValueError(f"unsupported weather request kind: {request.kind}")

    def _from_result(self, request: WeatherRequest, result: Any) -> WeatherResult:
        available = result.availability == self._msm.Availability.AVAILABLE
        values = dict(result.values)
        warnings = tuple(result.warnings)
        reason = result.reason_code
        metadata = {"provenance": _jsonable(result.provenance)}
        speed_ms = values.get("wind_speed_ms")
        speed_kt = values.get("wind_speed_kt")
        if (
            request.kind == WeatherRequestKind.ALOFT
            and available
            and "CALM_WIND_DIRECTION_UNDEFINED" in warnings
            and values.get("wind_direction_deg_from") is None
            and isinstance(speed_ms, (int, float))
            and not isinstance(speed_ms, bool)
            and isfinite(speed_ms)
            and 0.0 <= speed_ms < 0.1
            and isinstance(speed_kt, (int, float))
            and not isinstance(speed_kt, bool)
            and isfinite(speed_kt)
            and 0.0 <= speed_kt < 0.1 / 0.514444
        ):
            # Keep the provider's vector and sampled magnitudes for provenance;
            # only the speed consumed by the navigation solver becomes CALM.
            metadata["calm_normalization"] = {
                "original_values": _jsonable(dict(values)),
                "policy": "MSM_CALM_WIND_DIRECTION_UNDEFINED_TO_ZERO_KT",
            }
            values["wind_speed_kt"] = 0.0
        if request.kind == WeatherRequestKind.SURFACE_TEMPERATURE:
            metadata.update(
                {
                    "provider": "jma-gpv-weather",
                    "source_variable": "tmp_surface",
                    "requested_valid_time_utc": request.valid_time_utc.isoformat(),
                    "requested_elevation_ft_msl": request.elevation_ft_msl,
                }
            )
            # Preserve the existing application input sanity check and error contract;
            # sampling, unit conversion and provenance come from SurfaceTemperatureQuery.
            if not available and reason == "MISSING_SOURCE_VALUE":
                values, reason = {"temperature_c": None}, "SURFACE_TEMPERATURE_UNAVAILABLE"
            elif available:
                temperature = values.get("temperature_k")
                if not isinstance(temperature, (int, float)) or not (
                    isfinite(temperature) and 150.0 <= temperature <= 350.0
                ):
                    available = False
                    values, reason = {"temperature_c": None}, "SURFACE_TEMPERATURE_INVALID"
        return WeatherResult(
            request_id=request.request_id,
            availability=Availability.AVAILABLE if available else Availability.UNAVAILABLE,
            kind=request.kind,
            values=values,
            reason_code=reason,
            warnings=warnings,
            metadata=metadata,
        )
