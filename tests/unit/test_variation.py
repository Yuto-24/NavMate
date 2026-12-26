import math
from datetime import date

import pytest

from autonavlog.nav.variation import variation_for_leg
from autonavlog.nav.wmm import declination


# NOAA WMM2025_TestValues.txt (geodetic, km, east-positive).
@pytest.mark.parametrize("year, height, lat, lon, expected", [
    (2025.0, 28, 89, -121, -99.77),
    (2025.0, 51, -33, 109, -5.49),
    (2029.5, 31, 13, -132, 9.04),
])
def test_wmm_reference_values(year, height, lat, lon, expected):
    assert declination(lat, lon, height, year) == pytest.approx(expected, abs=0.005)


def test_chitose_west_positive():
    variation = variation_for_leg(42.771833, 141.688833, 0, date(2026, 12, 23))
    assert variation.degrees_east == pytest.approx(9.797, abs=0.0005)
    assert variation.metadata["model_date"] == "2026-12-23"


@pytest.mark.parametrize("flight, applied", [
    (date(2024, 12, 31), date(2025, 1, 1)), (date(2030, 1, 1), date(2029, 12, 31)),
])
def test_model_date_clamps_at_both_ends(flight, applied):
    assert variation_for_leg(43, 141, 5000, flight) == variation_for_leg(43, 141, 5000, applied)


@pytest.mark.parametrize("latitude_deg", [math.nan, math.inf, -math.inf, -90.1, 90.1])
def test_variation_rejects_invalid_latitude_without_fallback(latitude_deg: float) -> None:
    with pytest.raises(ValueError, match="invalid leg"):
        variation_for_leg(latitude_deg, 140, 3000, date(2026, 1, 1))
