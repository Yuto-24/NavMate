"""Versioned, time-partitioned distribution of portable GSM runs."""

from datetime import datetime
from typing import Literal

from jma_gpv_weather.gsm.spec import horizon, valid_initial_time
from pydantic import model_validator

from autonavlog.weather.local_msm import PreparedAsset, WeatherCatalog


class GsmAsset(PreparedAsset):
    first_hour: int
    last_hour: int


class GsmCatalog(WeatherCatalog):
    schema_version: Literal[2]
    assets: list[GsmAsset]

    @model_validator(mode="after")
    def valid_catalog(self) -> "GsmCatalog":
        if self.expires_at <= self.generated_at or not self.assets:
            raise ValueError("Invalid GSM catalog lifetime or empty feed")
        for run in {asset.run for asset in self.assets}:
            initial = datetime.strptime(run + "+0000", "%Y%m%d%H%M%S%z")
            end = 0
            for asset in sorted(
                (a for a in self.assets if a.run == run), key=lambda a: a.first_hour
            ):
                if asset.first_hour != end or asset.last_hour < end:
                    raise ValueError("Non-contiguous GSM Run")
                end = asset.last_hour + 1
            if not valid_initial_time(initial) or end != horizon(initial) + 1:
                raise ValueError("Incomplete GSM Run")
        return self
