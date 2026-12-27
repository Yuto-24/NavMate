import base64
import json

import pytest
from shapely.geometry import Point

from scripts.reference.aip_maps import difference, records
from scripts.reference.aip_pdf import airport, page_dates
from scripts.reference.prepare_aip import change_key, prepare, proposal

AD = (
    "RJFMAD2.2AERODROME1ARPCOORDINATESANDSITEATAD315238N/1312655E"
    "3ELEVATION/REFERENCETEMPERATURE19.5FT(EFF:1MAR2026)22/1/26"
)


def test_pdf_fields_and_page_dates():
    assert airport("RJFM", AD) == {
        "latitude_deg": 31.8772222222,
        "longitude_deg": 131.4486111111,
        "elevation_ft_msl": 19.5,
    }
    assert page_dates(AD, "20261029") == dict(effective="2026-03-01", published="2026-01-22")
    with pytest.raises(ValueError):
        page_dates(AD, "20260122")


@pytest.mark.parametrize(
    "text",
    [
        AD * 2,
        AD.replace("RJFM", "RJFO"),
        AD.replace("38N", "60N"),
        AD.replace("FT", "M"),
        AD.replace("ELEVATION", "GEOID"),
    ],
)
def test_pdf_fails_closed(text):
    with pytest.raises(ValueError):
        airport("RJFM", text)


def test_map_delta_matches_geometry_and_numeric_attributes():
    shp = records([({"DIST": 14.0}, Point(130, 32), None)])
    kml = records([({"DIST": "14"}, Point(130, 32))])
    assert difference((shp, kml), (shp, kml)) == []
    assert difference((shp, kml), ({}, {}))[0]["attributes"] == {"DIST": 14.0}
    with pytest.raises(ValueError):
        difference((shp, records([({"DIST": "14"}, Point(131, 32))])), ({}, {}))


def test_missing_download_never_activates_or_generates_review(tmp_path):
    with pytest.raises(FileNotFoundError):
        prepare(tmp_path, tmp_path, "20261224", True)
    assert list(tmp_path.iterdir()) == []


def test_pr_deduplicates_closed_and_open_across_pages():
    key = "d" * 64
    writes = []

    def api(path, payload=None):
        if payload:
            writes.append((path, payload))
            return {"number": 7}
        if path.endswith("page=1"):
            return [{"number": 2, "head": {"ref": "elsewhere"}, "body": None}]
        if path.endswith("page=2") and writes:
            return [{"number": 7, "head": {"ref": "aip/" + key}, "state": "closed"}]
        return []

    report = dict(
        key=key,
        sources={"cycle": "20261224"},
        official={"changes": {}},
        registered={"changes": {}},
        layers={"test": {}},
    )
    assert proposal({"key": None}, api) is None
    assert proposal(report, api) == 7
    assert proposal(report, api) == 7
    assert len(writes) == 2
    assert json.loads(base64.b64decode(writes[0][1]["content"])) == report
    assert writes[1][1]["head"] == writes[0][1]["new_branch"]


def test_registered_only_difference_changes_key_independently_of_provenance():
    empty = {"changes": {}}
    row = {
        "fields": ["elevation_ft_msl"],
        "before": {"elevation_ft_msl": 17, "source": "JMA"},
        "after": {"elevation_ft_msl": 17.4, "source": "AD 2.2"},
    }
    catalog = {"changes": {"RJBB": row}}

    def key(report):
        return change_key("20261029", "20261224", empty, report, {}, {})

    assert key(empty) is None
    first = key(catalog)
    assert first
    row["after"]["source"] = "S2002 AD 2.2"
    assert key(catalog) == first
    row["after"]["elevation_ft_msl"] = 17.5
    assert key(catalog) != first
