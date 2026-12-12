"""MSM delivery rectangles. The upstream library owns the interpolation halo."""

from bisect import bisect_right
from datetime import UTC, datetime, timedelta

LATITUDES = (22.4, 26, 30, 34, 38, 42, 46, 47.6)
LONGITUDES = (120, 123, 128, 133, 138, 143, 148, 150)
REGION_COUNT = (len(LATITUDES) - 1) * (len(LONGITUDES) - 1)


def forecast_end(run: str) -> datetime:
    """Last valid time for the long (00/12 UTC) or short MSM forecast."""
    initial = datetime.strptime(run, "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    return initial + timedelta(hours=78 if initial.hour in (0, 12) else 39)


def region_for(latitude: float, longitude: float) -> int:
    """Shared edges belong to the north/east tile, including the outermost grid line."""
    if not (LATITUDES[0] <= latitude <= LATITUDES[-1]
            and LONGITUDES[0] <= longitude <= LONGITUDES[-1]):
        raise ValueError("Outside MSM grid")
    columns = len(LONGITUDES) - 1
    row = min(bisect_right(LATITUDES, latitude) - 1, len(LATITUDES) - 2)
    column = min(bisect_right(LONGITUDES, longitude) - 1, columns - 1)
    return row * columns + column
