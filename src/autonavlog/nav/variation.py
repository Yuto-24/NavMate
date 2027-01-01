from __future__ import annotations

import json
from calendar import isleap
from dataclasses import dataclass
from datetime import date
from importlib.resources import files
from math import isfinite
from typing import Any

from autonavlog.domain.airport_vor import AIRPORT_VORS
from autonavlog.domain.planning import DepartureVorSelection

from .geodesy import GeodesicLeg
from .wmm import declination

VARIATION_RULE_VERSION = "WMM2025_GEODESIC_MIDPOINT_V2"


@dataclass(frozen=True)
class VariationDecision:
    degrees_east: float
    metadata: dict[str, Any]


def model_date(flight_date: date) -> date:
    return min(max(flight_date, date(2025, 1, 1)), date(2029, 12, 31))


def variation_at_point(
    latitude_deg: float, longitude_deg: float, altitude_ft: float, flight_date: date,
) -> float:
    if not (
        -90 <= latitude_deg <= 90 and -180 <= longitude_deg <= 180 and isfinite(altitude_ft)
    ):
        raise ValueError("invalid leg coordinates or altitude")
    applied = model_date(flight_date)
    days = (applied - date(applied.year, 1, 1)).days
    year = applied.year + days / (366 if isleap(applied.year) else 365)
    return -declination(latitude_deg, longitude_deg, altitude_ft * 0.0003048, year)


def variation_for_leg(
    latitude_deg: float, longitude_deg: float, altitude_ft: float, flight_date: date,
    *, geodesic: GeodesicLeg,
) -> VariationDecision:
    west = variation_at_point(
        geodesic.midpoint_latitude_deg, geodesic.midpoint_longitude_deg, altitude_ft, flight_date,
    )
    return VariationDecision(
        degrees_east=west,
        metadata={
            "rule_version": VARIATION_RULE_VERSION,
            "method": "WMM2025",
            "departure_latitude_deg": latitude_deg,
            "departure_longitude_deg": longitude_deg,
            "reference_latitude_deg": geodesic.midpoint_latitude_deg,
            "reference_longitude_deg": geodesic.midpoint_longitude_deg,
            "altitude_ft_msl": altitude_ft,
            "model_date": model_date(flight_date).isoformat(),
            "degrees_east": west,
        },
    )


VOR_VARIATION_RULE_VERSION = "DEPARTURE_VOR_CRS_TC_CORRECTION_V2"

# The same canonical resource is imported directly by web/src/vorRadial.ts.
_vor_data = json.loads(files("autonavlog.nav").joinpath("data/vor_stations.json").read_text())
VOR_DECLINATIONS: dict[str, tuple[float, str]] = {
    station["identifier"]: (
        station["variation_west_deg"],
        f"AIP {station['variation_source']}; {station['source_file']} p.{station['source_page']}",
    )
    for station in (*_vor_data["stations"], *_vor_data["departure_only_stations"])
}


def variation_for_departure_vor(selection: DepartureVorSelection) -> VariationDecision:
    """Resolve the station reference without falling back to latitude bands."""
    station = AIRPORT_VORS.get(selection.airport_id)
    record = VOR_DECLINATIONS.get(selection.identifier)
    if (
        station is None
        or record is None
        or selection.identifier != station.identifier
        or abs(selection.latitude_deg - station.latitude_deg) > 1e-9
        or abs(selection.longitude_deg - station.longitude_deg) > 1e-9
    ):
        raise ValueError("departure VOR does not match a station with published declination")
    west, source = record
    if not isfinite(west) or not -180 <= west <= 180 or not source:
        raise ValueError("published departure VOR declination is unavailable")
    return VariationDecision(
        degrees_east=west,  # Legacy field name; station west declination corrects displayed TC.
        metadata={
            "rule_version": VOR_VARIATION_RULE_VERSION,
            "method": "DEPARTURE_VOR_DECLINATION",
            "identifier": selection.identifier,
            "variation_west_deg": west,
            "source": source,
        },
    )
