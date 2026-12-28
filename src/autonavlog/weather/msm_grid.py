"""Grid extraction and validation for regional MSM delivery."""
from itertools import pairwise, product
from typing import Any

from jma_gpv_weather import Bounds
from jma_gpv_weather.msm.spec import interpolation_bounds

from autonavlog.weather.msm_regions import LATITUDES, LONGITUDES

DOMAIN = Bounds(LATITUDES[0], LATITUDES[-1], LONGITUDES[0], LONGITUDES[-1])
REGIONS = tuple(
    Bounds(south, north, west, east)
    for (south, north), (west, east) in product(pairwise(LATITUDES), pairwise(LONGITUDES))
)


def crop_records(records: dict[Any, Any], region: int) -> dict[Any, Any]:
    """Slice the same decoded Run for every region, retaining shared grid points."""
    return crop_records_at_bounds(records, REGIONS[region])


def crop_records_at_bounds(records: dict[Any, Any], bounds: Bounds) -> dict[Any, Any]:
    import numpy as np

    bounds = interpolation_bounds(bounds)
    _, lat, lon = next(iter(records.values()))
    rows = (bounds.lat_min <= lat[:, 0]) & (lat[:, 0] <= bounds.lat_max)
    columns = (bounds.lon_min <= lon[0, :]) & (lon[0, :] <= bounds.lon_max)
    index = np.ix_(rows, columns)
    coordinates = lat[index], lon[index]
    return {key: (values[index], *coordinates) for key, (values, _, _) in records.items()}


def validate_grid(data: Any, region: int | None) -> None:
    """Reject swapped or truncated grids before interpreting missing values as coverage."""
    import numpy as np

    bounds = interpolation_bounds(DOMAIN if region is None else REGIONS[region])
    for records, step in ((data.surface, 1), (data.pressure, 2)):
        latitude = np.arange(952, 447, -step) / 20
        longitude = np.arange(1920, 2401, step) / 16
        expected_lat = latitude[(latitude >= bounds.lat_min) & (latitude <= bounds.lat_max)]
        expected_lon = longitude[(longitude >= bounds.lon_min) & (longitude <= bounds.lon_max)]
        if not records:
            raise ValueError("Missing MSM grid")
        _, lat, lon = next(iter(records.values()))
        if not (np.array_equal(lat[:, 0], expected_lat)
                and np.array_equal(lon[0, :], expected_lon)):
            raise ValueError("MSM grid differs from delivery region")
