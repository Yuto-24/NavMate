"""Validate final requirements and actual queries through the provider's public API."""

from __future__ import annotations

from typing import Any

from autonavlog.domain.enums import Availability
from autonavlog.domain.weather import ForecastRequirement
from autonavlog.weather.forecast_provider import ForecastWeatherProvider
from autonavlog.weather.local_msm import WEATHER_CHECK_DATETIME, LocalWeatherError


class CompleteForecastProvider:
    def __init__(self, provider: Any) -> None:
        self.provider = provider
        self.failure: LocalWeatherError | None = None

    @property
    def failure_code(self) -> str | None:
        return None if self.failure is None else self.failure.code

    def __getattr__(self, name: str) -> Any:
        return getattr(self.provider, name)

    def _call(self, operation: str, *args: Any) -> Any:
        try:
            result = getattr(self.provider, operation)(*args)
            self.failure = None
            return result
        except LocalWeatherError as error:
            self.failure = error
            raise

    def candidate_runs(self, requirement: ForecastRequirement) -> Any:
        return self._call("candidate_runs", requirement)

    def check_run(self, run: str, requirement: ForecastRequirement) -> None:
        self._call("check_run", run, requirement)

    def resolve_run(self, requirement: ForecastRequirement) -> Any:
        return self._call("resolve_run", requirement)

    def prepare_run(self, run: str, requirement: ForecastRequirement) -> Any:
        return self._call("prepare_run", run, requirement)

    def inspect_run_status(self, run: str, requirement: ForecastRequirement) -> Any:
        status = self._call("inspect_run_status", run, requirement)
        if status.selected_run_covers_requirement:
            self.prepare_run(run, requirement)
        else:
            self.failure = LocalWeatherError(
                "FORECAST_RUN_OUT_OF_COVERAGE",
                "この経路の飛行時間帯が、使用中の気象予報の対象範囲外です。出発日時や経路を確認してください。",
            )
        return status

    def query_batch(self, run: str, requests: Any) -> Any:
        results = self._call("query_batch", run, requests)
        if any(item.availability != Availability.AVAILABLE for item in results):
            self.failure = LocalWeatherError(
                "WEATHER_PREPARED_UNAVAILABLE", WEATHER_CHECK_DATETIME,
            )
            raise self.failure
        return results


def complete_forecast(provider: Any) -> Any:
    """Keep model selection visible while validating each model's delivery."""
    if isinstance(provider, ForecastWeatherProvider):
        return ForecastWeatherProvider({
            model: CompleteForecastProvider(candidate)
            for model, candidate in provider.models.items()
        })
    return CompleteForecastProvider(provider)
