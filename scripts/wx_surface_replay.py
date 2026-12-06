"""Build the preview-only surface anchor JSON from archived MSM Lsurf and TOPO.MSM_5K."""
from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pygrib
from jma_gpv_weather.interpolation import bilinear
from wx_humidity_preview import dew_point_spread  # Also used by the pressure-level replay.

TOPO_SHA256 = "6ce16ae3781399dad2d618220d81fc41938aa54d693174c33ba347ad976f5250"
ARCHIVE_SHA256 = "6251a2494d8ac0ce6a26ee7c8a8dabc854010c5e9173d5b963ba4880791d242e"


def value(grid, lat, lon):
    ys, xs, values = grid
    yi, xi = np.searchsorted(ys, lat), np.searchsorted(xs, lon)
    if not (0 < yi < len(ys) and 0 < xi < len(xs)):
        return None
    corners = values[yi-1:yi+1, xi-1:xi+1]
    if not np.isfinite(corners).all():
        return None
    return float(bilinear(lon, lat, *xs[xi-1:xi+1], *ys[yi-1:yi+1], corners))


def build(archive, grid_file, gribs):
    source = archive.read_bytes()
    if sha256(source).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Unrecognized official terrain archive")
    with ZipFile(BytesIO(source)) as outer:
        grid = next(n for n in outer.namelist() if "_MSM" in n)
        with ZipFile(BytesIO(outer.read(grid))) as inner:
            entry = next(n for n in inner.namelist() if n.rsplit("/", 1)[-1] == "TOPO.MSM_5K")
            topo = inner.read(entry)
    if sha256(topo).hexdigest() != TOPO_SHA256:
        raise ValueError("Unrecognized official terrain grid")
    topo_grid = (47.6 - np.arange(504, -1, -1)*0.05, 120 + np.arange(481)*0.0625,
                 np.frombuffer(topo, dtype=">f4").reshape(505, 481)[::-1])
    ref = json.loads(grid_file.read_text())
    source_times = len(ref["stations"][0]["surface"])
    init = datetime.fromisoformat(ref["start"])
    coordinates = [(s["latitude"], s["longitude"]) for s in ref["stations"]]
    terrain = [value(topo_grid, *point) for point in coordinates]
    samples = {}
    for source in gribs:
        with pygrib.open(str(source)) as records:
            for record in records:
                f = (record.parameterCategory, record.parameterNumber)
                if f not in ((0, 0), (1, 1)) or record.typeOfLevel != "heightAboveGround":
                    continue
                level = (
                    record.scaleFactorOfFirstFixedSurface, record.scaledValueOfFirstFixedSurface
                )
                if level != (1, 15):
                    continue
                if record.analDate.replace(tzinfo=UTC) != init:
                    raise ValueError("Surface and pressure profiles must use the same run")
                hour = record.forecastTime
                if not 0 <= hour < source_times:
                    continue
                a, y, x = record.data(lat1=31, lat2=34, lon1=129, lon2=132)
                yi, xi = np.argsort(y[:, 0]), np.argsort(x[0, :])
                points = (y[:, 0][yi], x[0, :][xi], np.ma.filled(a, np.nan)[np.ix_(yi, xi)])
                samples[hour, f] = [value(points, *p) for p in coordinates]
    if len(samples) != 2 * source_times or any(x is None for x in terrain):
        raise ValueError("Incomplete hourly source coverage")
    stations = []
    for i, src in enumerate(ref["stations"]):
        pairs = [[samples[h, (0, 0)][i], samples[h, (1, 1)][i], src["surface"][h]]
                 for h in range(source_times)]
        if any(any(x is None for x in pair) for pair in pairs):
            raise ValueError("Incomplete waypoint surface data")
        if any(dew_point_spread(t, rh) is None for t, rh, _ in pairs):
            raise ValueError("Invalid waypoint thermodynamic data")
        stations.append({"latitude": src["latitude"], "longitude": src["longitude"],
                         "height_ft_msl": (terrain[i] + 1.5)/0.3048, "hourly": pairs})
    return {**{k: ref[k] for k in ("model", "run", "start", "levels")}, "stations": stations,
            "topography_attribution": {
                "name": "気象庁による山崎大氏作成MERIT-DEMの加工データ。経路標本点へ補間。",
                "source": "https://www.jmbsc.or.jp/jp/online/c-onlineGsd.html#tech648",
                "license": "https://creativecommons.org/licenses/by/4.0/",
                "sha256": TOPO_SHA256,
            }}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("terrain", type=Path)
    p.add_argument("current_grid", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("gribs", nargs="+", type=Path)
    a = p.parse_args()
    data = build(a.terrain, a.current_grid, a.gribs)
    a.output.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
