import math
from datetime import date

import pytest
from geographiclib.geodesic import Geodesic

from autonavlog.nav.geodesy import geodesic_leg
from autonavlog.nav.rounding import round_half_up
from autonavlog.nav.variation import variation_at_point, variation_for_leg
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
    variation = variation_at_point(42.771833, 141.688833, 0, date(2026, 12, 23))
    assert variation == pytest.approx(9.797, abs=0.0005)


@pytest.mark.parametrize("flight, applied", [
    (date(2024, 12, 31), date(2025, 1, 1)), (date(2030, 1, 1), date(2029, 12, 31)),
])
def test_model_date_clamps_at_both_ends(flight, applied):
    leg = geodesic_leg(43, 141, 44, 142)
    result = variation_for_leg(43, 141, 5000, flight, geodesic=leg)
    assert result.metadata["model_date"] == applied.isoformat()
    assert result == variation_for_leg(43, 141, 5000, applied, geodesic=leg)


@pytest.mark.parametrize("latitude_deg", [math.nan, math.inf, -math.inf, -90.1, 90.1])
def test_variation_rejects_invalid_latitude_without_fallback(latitude_deg: float) -> None:
    with pytest.raises(ValueError, match="invalid leg"):
        variation_at_point(latitude_deg, 140, 3000, date(2026, 1, 1))


@pytest.mark.parametrize("start, end", [
    ((10.0, 179.8), (-5.0, -179.9)),
    ((89.9, 20.0), (89.8, 160.0)),
    ((-33.0, 150.0), (-33.000001, 150.000001)),
])
def test_geodesic_half_distance_reference(start, end):
    leg = geodesic_leg(*start, *end)
    result = variation_for_leg(*start, 3500, date(2026, 1, 1), geodesic=leg)
    metadata = result.metadata
    point = metadata["reference_latitude_deg"], metadata["reference_longitude_deg"]
    for endpoint in (start, end):
        distance = Geodesic.WGS84.Inverse(*endpoint, *point)["s12"]
        assert distance == pytest.approx(leg.distance_nm * 1852 / 2, abs=1e-6)
    assert result.degrees_east == -declination(*point, 3500 * 0.0003048, 2026.0)


def test_midpoint_crosses_display_rounding_boundary():
    start, end = (31, 131), (33, 131)
    flight = date(2026, 1, 1)
    result = variation_for_leg(*start, 3500, flight, geodesic=geodesic_leg(*start, *end))
    west = (
        variation_at_point(*start, 3500, flight),
        result.degrees_east,
        variation_at_point(*end, 3500, flight),
    )
    assert west == pytest.approx((7.222241908747, 7.519955348603, 7.818735786791), abs=1e-10)
    assert [round_half_up(value, 1) for value in west] == [7, 8, 8]


def test_missing_midpoint_never_falls_back_to_departure():
    leg = geodesic_leg(32, 131, math.nan, 132)
    with pytest.raises(ValueError, match="invalid leg"):
        variation_for_leg(32, 131, 3500, date(2026, 1, 1), geodesic=leg)
