"""Refresh the bundled map overlay from GSI's native zoom-8 PCA tiles across Japan."""

import json
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen
from xml.etree import ElementTree

SOURCE = "https://maps.gsi.go.jp/xyz/kokuarea_tokubetsukanseiku/8"
OUTPUT = Path(__file__).resolve().parents[2] / "web/src/data/gsi-pca.json"


def read_tile(tile):
    x, y = tile
    try:
        with urlopen(f"{SOURCE}/{x}/{y}.geojson", timeout=30) as response:
            features = json.load(response)["features"]
    except HTTPError as error:
        if (
            error.code == 404
            and ElementTree.fromstring(error.read()).findtext("Code") == "NoSuchKey"
        ):
            return []
        raise
    return convert(features)


def convert(features):
    records = []
    for feature in features:
        props = feature["properties"]
        geometry = feature["geometry"]
        if not props["_opacity"] and not props["_fillOpacity"]:
            continue
        # The polygons supply the fill; separate lines trace the actual boundary,
        # so adjacent tile edges must never be stroked as polygon boundaries.
        kind = geometry["type"]
        if kind not in {"Polygon", "LineString"}:
            raise ValueError(f"Unexpected geometry: {kind}")
        parts = geometry["coordinates"] if kind == "Polygon" else [geometry["coordinates"]]
        positions = [[[lat, lon] for lon, lat, *_ in part] for part in parts]
        records.append(dict(name=props["空域名称"], lower=props["下限"], upper=props["上限"],
                            kind=kind, positions=positions))
    return records


if __name__ == "__main__":
    # Includes the Japanese archipelago and outlying islands (z=8 XYZ).
    with ThreadPoolExecutor(max_workers=6) as pool:
        tiles = pool.map(read_tile, product(range(214, 239), range(90, 115)))
        records = [record for tile in tiles for record in tile]
    if not any(record["name"] == "宮崎特別管制区" for record in records):
        raise ValueError("Missing Miyazaki PCA")
    OUTPUT.parent.mkdir(exist_ok=True)
    lines = (json.dumps(record, ensure_ascii=False, separators=(",", ":")) for record in records)
    OUTPUT.write_text("[\n" + ",\n".join(lines) + "\n]\n", encoding="utf-8")
