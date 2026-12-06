"""Demand-driven browser transport for the upstream portable MSM/GSM clients.

A calculation may request a catalog or an exact Run payload and resume after the
Worker supplies it. Only the application policy selects models; the public library
owns discovery, payload validation, preparation and all meteorological decisions.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from jma_gpv_weather import GsmClient, GsmPreparedData, MsmClient
from jma_gpv_weather.errors import (
    CacheIntegrityError,
    GsmCacheIntegrityError,
    GsmRunUnavailableError,
    MissingVariableError,
    NoCompatibleRunError,
    SelectedRunCoverageError,
)
from jma_gpv_weather.gsm import spec as gsm_spec
from jma_gpv_weather.models import RunSelection
from jma_gpv_weather.msm.spec import parse_listing, select_compatible_runs
from pydantic import TypeAdapter

from autonavlog.domain.weather import ForecastDataError, ForecastModel, ForecastRequirement
from autonavlog.weather.forecast_provider import ForecastWeatherProvider
from autonavlog.weather.gsm_adapter import GsmWeatherProvider
from autonavlog.weather.gsm_catalog import GsmCatalog
from autonavlog.weather.local_msm import (
    LocalWeatherError,
    PreparedAsset,
    WeatherCatalog,
)
from autonavlog.weather.msm_adapter import MsmWeatherProvider

GSM_CATALOG: TypeAdapter[WeatherCatalog] = TypeAdapter(GsmCatalog | WeatherCatalog)


class LocalWeatherRequest(BaseException):
    """Suspend the synchronous calculation, without classifying it as a failure.

    Deliberately outside Exception: processing-error handlers must not convert a
    transport suspension into a completed calculation or consume refresh intent.
    Only LocalApplication's Worker boundary catches this signal.
    """

    def __init__(self, model: ForecastModel, asset: PreparedAsset | None = None) -> None:
        self.request = {
            "model": model,
            "kind": "catalog" if asset is None else "prepared",
            "asset": None if asset is None else asset.model_dump(mode="json"),
        }


class _PortableClient:
    model: ForecastModel

    def __init__(self) -> None:
        super().__init__()
        self.catalog: WeatherCatalog | None = None
        self.catalogs: list[WeatherCatalog] = []
        self.current_catalog: WeatherCatalog | None = None
        self.current_runs: set[str] = set()
        self.payloads: dict[str, Any] = {}
        self.failures: dict[str, ForecastDataError] = {}
        self.prepared_assets: dict[str, str] = {}

    def clear(self) -> None:
        self.catalog = None
        self.catalogs.clear()
        self.current_catalog = None
        self.current_runs.clear()
        self.payloads.clear()
        self.failures.clear()
        self.prepared_assets.clear()

    def discover_runs(self, requirements: Any, **kwargs: Any) -> Any:
        if self.catalog is None:
            raise LocalWeatherRequest(self.model)
        runs: dict[Any, Any] = {}
        failure: Exception | None = None
        for catalog in self.catalogs:
            try:
                for run in self._discover_catalog(requirements, catalog, **kwargs):
                    runs.setdefault(run.run_utc, run)
            except LocalWeatherError as error:
                failure = error
        if not runs:
            raise failure or LocalWeatherError(
                "WEATHER_RUN_UNAVAILABLE", f"選択した日時の{self.model}予報は利用できません。",
            )
        return tuple(runs[key] for key in sorted(runs, reverse=True))

    def _discover_catalog(self, requirements: Any, catalog: WeatherCatalog, **kwargs: Any) -> Any:
        urls = super().listing_urls(requirements)  # type: ignore[misc]
        if any(url not in catalog.listings for url in urls):
            raise LocalWeatherError("WEATHER_DISCOVERY_FAILED", "予報配信情報を読み取れません。")
        try:
            return super().discover_runs(  # type: ignore[misc]
                requirements, listings=catalog.listings, **kwargs,
            )
        except (NoCompatibleRunError, GsmRunUnavailableError) as error:
            raise LocalWeatherError(
                "WEATHER_RUN_UNAVAILABLE", f"選択した日時の{self.model}予報は利用できません。",
            ) from error

    def _assets_for(
        self, catalog: WeatherCatalog, run: Any, requirements: Any,
    ) -> list[PreparedAsset]:
        return [asset for asset in catalog.assets if asset.run == str(run)]

    def _assemble(self, assets: list[PreparedAsset]) -> Any:
        return self.payloads[assets[0].sha256]

    def prepare_run(self, run: Any, requirements: Any, **kwargs: Any) -> Any:
        if self.catalog is None:
            raise LocalWeatherRequest(self.model)
        self.prepared_assets.pop(str(run), None)
        failure: ForecastDataError = LocalWeatherError(
            "WEATHER_PREPARED_UNAVAILABLE",
            f"選択した{self.model}予報の配信データがありません。",
        )
        for catalog in self.catalogs:
            assets = self._assets_for(catalog, run, requirements)
            if not assets:
                continue
            try:
                for asset in assets:
                    if asset.sha256 in self.failures:
                        raise self.failures[asset.sha256]
                    if asset.sha256 not in self.payloads:
                        raise LocalWeatherRequest(self.model, asset)
                # Validate identity against the listing that described this payload,
                # never against a newer catalog's potentially different source files.
                options = dict(kwargs)
                options["available_runs"] = self._discover_catalog(requirements, catalog)
                prepared = super().prepare_run(  # type: ignore[misc]
                    run, requirements, prepared_data=self._assemble(assets), **options,
                )
                self.prepared_assets[str(run)] = asset.sha256
                if catalog is self.current_catalog and all(
                    url in catalog.listings
                    for url in super().listing_urls(requirements)  # type: ignore[misc]
                ):
                    self.current_runs.add(str(run))
                return prepared
            except (CacheIntegrityError, GsmCacheIntegrityError):
                failure = LocalWeatherError(
                    "WEATHER_PAYLOAD_INTEGRITY_FAILED",
                    "予報データの整合性を確認できませんでした。",
                )
            except (
                MissingVariableError, SelectedRunCoverageError, GsmRunUnavailableError,
            ):
                failure = LocalWeatherError(
                    "WEATHER_PREPARED_UNAVAILABLE",
                    f"選択した{self.model}予報の配信データがありません。",
                )
            except ForecastDataError as error:
                failure = error
        raise failure


class _MsmClient(_PortableClient, MsmClient):  # type: ignore[misc]
    model: ForecastModel = "MSM"

    def _discover_catalog(self, requirements: Any, catalog: WeatherCatalog, **kwargs: Any) -> Any:
        urls = self.listing_urls(requirements)
        if any(url not in catalog.listings for url in urls):
            # An absent day is unknown, not an empty directory. Use only captured
            # listings and the pinned library's selection rules; prepare_run still
            # verifies payload identity and the complete calculation requirements.
            available = [url for url in urls if url in catalog.listings]
            if not available:
                raise LocalWeatherError(
                    "WEATHER_DISCOVERY_FAILED", "予報配信情報を読み取れません。",
                )
            try:
                files = [file for url in available
                         for file in parse_listing(catalog.listings[url], url)]
                runs = select_compatible_runs(files, requirements)
            except ValueError as error:
                raise LocalWeatherError(
                    "WEATHER_DISCOVERY_FAILED", "予報配信情報を読み取れません。",
                ) from error
            if not runs:
                raise LocalWeatherError(
                    "WEATHER_RUN_UNAVAILABLE", f"選択した日時の{self.model}予報は利用できません。",
                )
            return runs
        return super()._discover_catalog(requirements, catalog, **kwargs)


class _GsmClient(_PortableClient, GsmClient):  # type: ignore[misc]
    model: ForecastModel = "GSM"

    def _discover_catalog(self, requirements: Any, catalog: WeatherCatalog, **kwargs: Any) -> Any:
        if isinstance(catalog, GsmCatalog):
            # This manifest inventories only sources verified for published runs.
            listings = {
                url: catalog.listings.get(url, "") for url in self.listing_urls(requirements)
            }
            try:
                return GsmClient.discover_runs(self, requirements, listings=listings, **kwargs)
            except GsmRunUnavailableError as error:
                raise LocalWeatherError(
                    "WEATHER_RUN_UNAVAILABLE", f"選択した日時の{self.model}予報は利用できません。",
                ) from error
        return super()._discover_catalog(requirements, catalog, **kwargs)

    def _assets_for(
        self, catalog: WeatherCatalog, run: Any, requirements: Any,
    ) -> list[PreparedAsset]:
        if not isinstance(catalog, GsmCatalog):
            return super()._assets_for(catalog, run, requirements)
        initial = run.initial_time_utc
        needed = gsm_spec.required_valid_times(requirements, initial)
        if needed is None:
            return []
        hours = {int((t - initial).total_seconds() // 3600)
                 for times in needed.values() for t in times}
        return [asset for asset in catalog.assets if asset.run == str(run)
                and any(asset.first_hour <= h <= asset.last_hour for h in hours)]

    def _assemble(self, assets: list[PreparedAsset]) -> Any:
        if len(assets) == 1:
            return super()._assemble(assets)
        surface: dict[Any, Any] = {}
        pressure: dict[Any, Any] = {}
        hashes: dict[str, str] = {}
        files: dict[str, Any] = {}
        for asset in assets:
            data = self.payloads[asset.sha256]
            for url, digest in data.source_hashes.items():
                if hashes.setdefault(url, digest) != digest:
                    raise GsmCacheIntegrityError("Inconsistent GSM source across time windows")
            files.update((f.url, f) for f in data.selection.files)
            surface.update(data.surface)
            pressure.update(data.pressure)
        selection = RunSelection(data.selection.run_utc, tuple(files.values()))
        return GsmPreparedData(selection, surface, pressure, hashes)


class _MsmProvider(MsmWeatherProvider):
    def check_run(self, run: str, requirement: ForecastRequirement) -> None:
        # Preparation alone does not validate requested forecast values. Keep the
        # other catalog snapshots eligible until the complete check succeeds.
        # An earlier requirement cannot establish current-feed coverage for this one.
        self.client.current_runs.discard(run)
        while True:
            try:
                super().check_run(run, requirement)
                return
            except ForecastDataError as error:
                sha256 = self.client.prepared_assets.pop(run, None)
                if sha256 is None or sha256 in self.client.failures:
                    raise
                self.client.failures[sha256] = error
                self.client.current_runs.discard(run)


class LocalForecastWeather:
    def __init__(self) -> None:
        self.clients: dict[ForecastModel, _PortableClient] = {
            "MSM": _MsmClient(), "GSM": _GsmClient(),
        }
        self.provider = ForecastWeatherProvider({
            "MSM": _MsmProvider("unused-browser-cache", client=self.clients["MSM"]),
            "GSM": GsmWeatherProvider("unused-browser-cache", client=self.clients["GSM"]),
        })

    def begin(self) -> None:
        # Once per user action, not per synchronous replay. Browser Cache API
        # remains the only warm-acquisition path; previous arrays cannot hide IO errors.
        for client in self.clients.values():
            client.clear()
        self.provider.begin_calculation()

    def catalog(self, model: ForecastModel, text: str, *, current: bool = True) -> None:
        client = self.clients[model]
        try:
            if model == "GSM":
                catalog = GSM_CATALOG.validate_json(text)
            else:
                catalog = WeatherCatalog.model_validate_json(text)
        except ValueError as error:
            raise LocalWeatherError(
                "WEATHER_CATALOG_INVALID", f"{model}配信情報が破損しています。",
            ) from error
        now = datetime.now(UTC)
        if model == "GSM" and catalog.expires_at <= now:
            raise LocalWeatherError(
                "WEATHER_CATALOG_EXPIRED", f"{model}配信情報の有効期限が切れています。",
            )
        if catalog not in client.catalogs:
            client.catalogs.append(catalog)
            client.catalogs.sort(key=lambda item: item.generated_at, reverse=True)
        client.catalog = client.catalogs[0]
        if current and catalog.expires_at > now:
            client.current_catalog = next(item for item in client.catalogs if item == catalog)

    def accept(self, model: ForecastModel, payload: bytes, sha256: str) -> None:
        # Imported at the boundary so the pinned wheel is the sole codec source.
        from jma_gpv_weather import MsmPreparedData

        client = self.clients[model]
        client.payloads.pop(sha256, None)
        asset = next((item for catalog in client.catalogs for item in catalog.assets
                      if item.sha256 == sha256), None)
        if asset is None:
            raise LocalWeatherError("WEATHER_CATALOG_INVALID", "予報取得計画がありません。")
        try:
            if len(payload) != asset.bytes:
                raise ValueError("prepared payload length differs from catalog")
            codec: Any = MsmPreparedData
            if model == "GSM":
                from jma_gpv_weather import GsmPreparedData

                codec = GsmPreparedData
            data = codec.from_bytes(payload, expected_sha256=sha256)
            if data.selection.run_utc.strftime("%Y%m%d%H%M%S") != asset.run:
                raise ValueError("prepared payload Run differs from catalog")
        except Exception as error:
            raise LocalWeatherError(
                "WEATHER_PAYLOAD_INTEGRITY_FAILED", "予報データの整合性を確認できませんでした。",
            ) from error
        client.payloads[sha256] = data
