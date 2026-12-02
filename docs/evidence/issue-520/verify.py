"""Verify product KML bytes against saved snapshots and independent Python WGS84."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

from geographiclib.geodesic import Geodesic

NS = {"k": "http://www.opengis.net/kml/2.2"}


def coordinates(element):
    return [tuple(map(float, p.split(",")))
            for p in element.findtext("k:coordinates", namespaces=NS).split()]


def main(directory: Path) -> None:
    report = {}
    for source in sorted(directory.glob("*.profile.json")):
        name = source.name.removesuffix(".profile.json")
        profile = json.loads(source.read_text())
        saved = json.loads((directory / f"{name}.last-calculation.json").read_text())
        root = ET.parse(directory / f"{name}.kml").getroot()
        baseline = ET.parse(directory / f"{name}.before.kml").getroot()
        # The three existing folders (flight, boundaries, CP actual positions) are unchanged.
        folders = root.findall("k:Document/k:Folder", NS)
        old_folders = baseline.findall("k:Document/k:Folder", NS)
        # Ignore whitespace between sibling folders, not any KML content.
        for folder in folders + old_folders:
            folder.tail = None
        assert [ET.tostring(f) for f in folders[:3]] == [ET.tostring(f) for f in old_folders]
        markers = [m for m in profile["markers"] if m["kind"] == "CHECK_POINT"]
        assert len(markers) == len(saved["outcome"]["check_point_projections"])
        ruler_folders = folders[3].findall("k:Folder", NS) if markers else []
        assert len(ruler_folders) == len(markers)
        max_error = 0.0
        for marker, projection, folder in zip(
            markers, saved["outcome"]["check_point_projections"], ruler_folders, strict=True,
        ):
            point = marker["point"]
            center = (projection["abeam_latitude_deg"], projection["abeam_longitude_deg"])
            assert Geodesic.WGS84.Inverse(
                *center, point["latitude_deg"], point["longitude_deg"],
            )["s12"] < 0.01
            leg = next(s for s in saved["project"]["sections"]
                       if s["id"] == projection["section_id"])
            nodes = {n["id"]: n for n in saved["project"]["route_nodes"]}
            start, end = nodes[leg["from_node_id"]], nodes[leg["to_node_id"]]
            line = Geodesic.WGS84.InverseLine(
                start["latitude_deg"], start["longitude_deg"],
                end["latitude_deg"], end["longitude_deg"],
            )
            course = line.Position(line.s13 * projection["along_track_fraction"])["azi2"]
            assert abs(course - marker["ground_course_deg"]) < 1e-10
            lines = folder.findall(".//k:LineString", NS)
            assert len(lines) == 7
            axis = coordinates(lines[0])
            assert len(axis) == 7
            assert axis[3] == (point["longitude_deg"], point["latitude_deg"], 0)
            for index, (lon, lat, alt) in enumerate(axis):
                assert alt == 0
                if index == 3:
                    continue
                inverse = Geodesic.WGS84.Inverse(*center, lat, lon)
                error = abs(inverse["s12"] - abs(index - 3) * 1852)
                max_error = max(max_error, error)
                assert error < 0.01
                relative = (inverse["azi1"] - course) % 360
                assert abs(relative - (270 if index < 3 else 90)) < 1e-7
            for line_element in lines:
                assert line_element.findtext("k:altitudeMode", namespaces=NS) == "clampToGround"
                assert line_element.findtext("k:tessellate", namespaces=NS) == "1"
                assert all(c[2] == 0 for c in coordinates(line_element))
            points = folder.findall(".//k:Point", NS)
            assert len(points) == 1
            assert coordinates(points[0]) == [axis[3]]
        report[name] = {"cp_count": len(markers), "ruler_count": len(ruler_folders),
                        "max_distance_error_m": max_error, "existing_folders": "unchanged",
                        "sha256": hashlib.sha256(
                            (directory / f"{name}.kml").read_bytes()).hexdigest()}
    normal = ET.parse(directory / "multi-cp.kml").getroot().findall("k:Document/k:Folder", NS)[3]
    override = ET.parse(directory / "manual-dist.kml").getroot().findall(
        "k:Document/k:Folder", NS)[3]
    assert ET.tostring(normal) == ET.tostring(override)
    stale = ET.parse(directory / "stale.kml").getroot()
    assert ET.tostring(override) == ET.tostring(stale.findall("k:Document/k:Folder", NS)[3])
    assert stale.findtext("k:Document/k:description", namespaces=NS) == (
        "再計算前の結果を出力します。編集した内容は含まれません。"
    )
    (directory / "validation.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
