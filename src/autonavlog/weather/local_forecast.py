"""Demand-driven browser transport for the upstream portable MSM/GSM clients.

A calculation may request a catalog or an exact Run payload and resume after the
Worker supplies it. Only the application policy selects models; the public library
owns discovery, payload validation, preparation and all meteorological decisions.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from jma_gpv_weather import Availability, GsmClient, GsmPreparedData, MslpQuery, MsmClient, RunId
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
    WEATHER_CHECK_DATETIME,
    WEATHER_TRY_LATER,
    LocalWeatherError,
    PreparedAsset,
    RegionalAsset,
    WeatherCatalog,
)
from autonavlog.weather.msm_adapter import MsmWeatherProvider
from autonavlog.weather.msm_grid import validate_grid
from autonavlog.weather.msm_regions import region_for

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
        self.prepared_tiles: dict[str, list[PreparedAsset]] = {}

    def clear(self) -> None:
        self.catalog = None
        self.catalogs.clear()
        self.current_catalog = None
        self.current_runs.clear()
        self.payloads.clear()
        self.failures.clear()
        self.prepared_assets.clear()
        self.prepared_tiles.clear()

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
                "WEATHER_RUN_UNAVAILABLE", WEATHER_CHECK_DATETIME,
            )
        return tuple(runs[key] for key in sorted(runs, reverse=True))

    def _discover_catalog(self, requirements: Any, catalog: WeatherCatalog, **kwargs: Any) -> Any:
        urls = super().listing_urls(requirements)  # type: ignore[misc]
        if any(url not in catalog.listings for url in urls):
            raise LocalWeatherError("WEATHER_DISCOVERY_FAILED", WEATHER_TRY_LATER)
        try:
            return super().discover_runs(  # type: ignore[misc]
                requirements, listings=catalog.listings, **kwargs,
            )
        except (NoCompatibleRunError, GsmRunUnavailableError) as error:
            raise LocalWeatherError(
                "WEATHER_RUN_UNAVAILABLE", WEATHER_CHECK_DATETIME,
            ) from error

    def _assets_for(
        self, catalog: WeatherCatalog, run: Any, requirements: Any,
    ) -> list[PreparedAsset]:
        return [asset for asset in catalog.assets if asset.run == str(run)]

    def _assemble(self, assets: list[PreparedAsset]) -> Any:
        return self.payloads[assets[0].sha256]

    def _prepare_assets(
        self, assets: list[PreparedAsset], run: Any, requirements: Any, options: dict[str, Any],
    ) -> Any:
        return super().prepare_run(  # type: ignore[misc]
            run, requirements, prepared_data=self._assemble(assets), **options,
        )

    def prepare_run(self, run: Any, requirements: Any, **kwargs: Any) -> Any:
        if self.catalog is None:
            raise LocalWeatherRequest(self.model)
        self.prepared_assets.pop(str(run), None)
        self.prepared_tiles.pop(str(run), None)
        failure: ForecastDataError = LocalWeatherError(
            "WEATHER_PREPARED_UNAVAILABLE",
            WEATHER_CHECK_DATETIME,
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
                prepared = self._prepare_assets(assets, run, requirements, options)
                self.prepared_assets[str(run)] = asset.sha256
                self.prepared_tiles[str(run)] = assets
                if catalog is self.current_catalog and all(
                    url in catalog.listings
                    for url in super().listing_urls(requirements)  # type: ignore[misc]
                ):
                    self.current_runs.add(str(run))
                return prepared
            except (CacheIntegrityError, GsmCacheIntegrityError):
                failure = LocalWeatherError(
                    "WEATHER_PAYLOAD_INTEGRITY_FAILED",
                    WEATHER_TRY_LATER,
                )
            except (
                MissingVariableError, SelectedRunCoverageError, GsmRunUnavailableError,
            ):
                failure = LocalWeatherError(
                    "WEATHER_PREPARED_UNAVAILABLE",
                    WEATHER_CHECK_DATETIME,
                )
            except ForecastDataError as error:
                failure = error
        raise failure


class _RegionalForecast:
    """Route each query to one library forecast, keeping the original request order."""

    def __init__(self, forecasts: dict[int, Any]) -> None:
        self.forecasts = forecasts

    def _at(self, query: Any) -> Any:
        forecast = self.forecasts.get(region_for(query.latitude, query.longitude))
        if forecast is None:
            raise LocalWeatherError("WEATHER_PREPARED_UNAVAILABLE", WEATHER_TRY_LATER)
        return forecast

    def check_altitude_coverage(self, query: Any) -> Any:
        return self._at(query).check_altitude_coverage(query)

    def query_many(self, queries: list[Any]) -> tuple[Any, ...]:
        return tuple(self._at(query).query(query) for query in queries)


class _MsmClient(_PortableClient, MsmClient):  # type: ignore[misc]
    model: ForecastModel = "MSM"
    regions: set[int]

    def select_regions(self, requirement: ForecastRequirement) -> None:
        points = (*requirement.route_points, *(
            (request.latitude_deg, request.longitude_deg)
            for request in requirement.coverage_requests
        ))
        self.regions = {region_for(lat, lon) for lat, lon in points}

    def _assets_for(
        self, catalog: WeatherCatalog, run: Any, requirements: Any,
    ) -> list[PreparedAsset]:
        assets = super()._assets_for(catalog, run, requirements)
        if not assets or not isinstance(assets[0], RegionalAsset):
            return assets
        selected: list[PreparedAsset] = [
            asset for asset in assets
            if isinstance(asset, RegionalAsset) and asset.region in self.regions
        ]
        return selected if len(selected) == len(self.regions) else []

    def _prepare_assets(
        self, assets: list[PreparedAsset], run: Any, requirements: Any, options: dict[str, Any],
    ) -> Any:
        if not isinstance(assets[0], RegionalAsset):
            return super()._prepare_assets(assets, run, requirements, options)
        forecasts = {}
        first = self.payloads[assets[0].sha256]
        for asset in assets:
            assert isinstance(asset, RegionalAsset)
            data = self.payloads[asset.sha256]
            if data.source_hashes != first.source_hashes or data.selection != first.selection:
                raise CacheIntegrityError("Inconsistent source across MSM regions")
            forecasts[asset.region] = MsmClient.prepare_run(
                self, run, requirements, prepared_data=data, **options,
            )
        return _RegionalForecast(forecasts)

    def _discover_catalog(self, requirements: Any, catalog: WeatherCatalog, **kwargs: Any) -> Any:
        urls = self.listing_urls(requirements)
        if any(url not in catalog.listings for url in urls):
            # An absent day is unknown, not an empty directory. Use only captured
            # listings and the pinned library's selection rules; prepare_run still
            # verifies payload identity and the complete calculation requirements.
            available = [url for url in urls if url in catalog.listings]
            if not available:
                raise LocalWeatherError(
                    "WEATHER_DISCOVERY_FAILED", WEATHER_TRY_LATER,
                )
            try:
                files = [file for url in available
                         for file in parse_listing(catalog.listings[url], url)]
                runs = select_compatible_runs(files, requirements)
            except ValueError as error:
                raise LocalWeatherError(
                    "WEATHER_DISCOVERY_FAILED", WEATHER_TRY_LATER,
                ) from error
            if not runs:
                raise LocalWeatherError(
                    "WEATHER_RUN_UNAVAILABLE", WEATHER_CHECK_DATETIME,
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
                    "WEATHER_RUN_UNAVAILABLE", WEATHER_CHECK_DATETIME,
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
    def prepare_run(self, forecast_run_id: str, requirement: ForecastRequirement) -> Any:
        self.client.select_regions(requirement)
        return super().prepare_run(forecast_run_id, requirement)

    def _prepare_candidate(
        self, run: str, requirement: ForecastRequirement, selections: Any,
    ) -> Any:
        # check_run has already checked the full model domain, independent of delivery.
        self.client.select_regions(requirement)
        return super()._prepare_candidate(run, requirement, selections)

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
                self.client.prepared_tiles.pop(run, None)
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

    def wb_mslp(self, target: dict[str, Any]) -> dict[str, Any]:
        client = self.clients["MSM"]
        run = target["runId"]
        lat, lon = target["latitudeDeg"], target["longitudeDeg"]
        region = region_for(lat, lon)
        asset = next((item for item in client.prepared_tiles.get(run, ())
                      if not isinstance(item, RegionalAsset) or item.region == region), None)
        if (asset is None or asset.sha256 in client.failures
                or asset.sha256 not in client.payloads):
            return {"reason": "DATA_NOT_PREPARED"}
        data = client.payloads[asset.sha256]
        result = data.query_mslp(MslpQuery(
            lat, lon, datetime.fromisoformat(target["validTimeUtc"]),
            RunId(datetime.strptime(run, "%Y%m%d%H%M%S").replace(tzinfo=UTC)),
        ))
        if result.availability != Availability.AVAILABLE:
            return {"reason": result.reason_code}
        origin = result.provenance
        trace = origin.trace

        def utc(value: str) -> str:
            moment = datetime.fromisoformat(value).astimezone(UTC)
            return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")

        return {
            "model": trace["model"], "runId": origin.initial_time_utc.strftime("%Y%m%d%H%M%S"),
            "airportId": target["airportId"],
            "latitudeDeg": trace["latitude"], "longitudeDeg": trace["longitude"],
            "validTimeUtc": utc(trace["valid_time_utc"]),
            "usedTimesUtc": [utc(value) for value in trace["used_times_utc"]],
            "mslpPa": result.values["mslp_pa"], "assetSha256": asset.sha256,
        }

    def catalog(self, model: ForecastModel, text: str, *, current: bool = True) -> None:
        client = self.clients[model]
        try:
            if model == "GSM":
                catalog = GSM_CATALOG.validate_json(text)
            else:
                catalog = WeatherCatalog.model_validate_json(text)
        except ValueError as error:
            raise LocalWeatherError(
                "WEATHER_CATALOG_INVALID", WEATHER_TRY_LATER,
            ) from error
        now = datetime.now(UTC)
        if model == "GSM" and catalog.expires_at <= now:
            raise LocalWeatherError(
                "WEATHER_CATALOG_EXPIRED", WEATHER_TRY_LATER,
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
            raise LocalWeatherError("WEATHER_CATALOG_INVALID", WEATHER_TRY_LATER)
        try:
            if len(payload) != asset.bytes:
                raise ValueError("prepared payload length differs from catalog")
            codec: Any = MsmPreparedData
            if model == "GSM":
                from jma_gpv_weather import GsmPreparedData

                codec = GsmPreparedData
            data = codec.from_bytes(payload, expected_sha256=sha256)
            if isinstance(asset, RegionalAsset):
                validate_grid(data, asset.region)
            if data.selection.run_utc.strftime("%Y%m%d%H%M%S") != asset.run:
                raise ValueError("prepared payload Run differs from catalog")
        except Exception as error:
            raise LocalWeatherError(
                "WEATHER_PAYLOAD_INTEGRITY_FAILED", WEATHER_TRY_LATER,
            ) from error
        client.payloads[sha256] = data
