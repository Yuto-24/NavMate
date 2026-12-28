import json
from zipfile import ZipFile

from shapely import normalize

from scripts.reference.build_aip_runtime import (
    DATASET,
    EXCEPTIONS,
    ROOT,
    digest,
    encoded,
    read_kml_layer,
    read_shape_layer,
    reconcile_approach,
    require,
)
from scripts.reference.diff_airports import ARP

BASE = ROOT / DATASET
RADIO = "RADIO_NAVIGATION_AIDS"


def index_points(layer, rows):
    key = "ICAO_ID" if layer == ARP else "ID"
    result = {}
    for raw, geom, _ in rows:
        code = raw[key]
        require(code and code not in result and geom.geom_type == "Point", layer)
        coords = (geom.y, geom.x)
        result[code] = coords if layer == ARP else (raw, coords)
    return result


def records(rows):
    result = {}
    for raw, geom, *extra in rows:
        geometry = digest(normalize(geom).wkb)
        fields = {"attributes": raw, "geometry_sha256": geometry}
        if extra and extra[0]:
            fields["ordinates_sha256"] = digest(encoded(extra[0]))
        key = digest(encoded(fields))
        require(key not in result, key)
        result[key] = fields, geom
    return result


def difference(left, right):
    shapes, places = left
    unmatched = [places[k] for k in places.keys() - right[1].keys()]
    result = []
    for key in sorted(shapes.keys() - right[0].keys()):
        row, geom = shapes[key]
        attrs = {
            k: format(v, "g") if isinstance(v, float) else str(v)
            for k, v in row["attributes"].items()
        }
        matches = [
            i
            for i, (record, geometry) in enumerate(unmatched)
            if attrs == record["attributes"] and geom.equals_exact(geometry, 1e-9, normalize=True)
        ]
        require(len(matches) == 1, key)
        unmatched.pop(matches[0])
        result.append({**row, "geometry": normalize(geom).__geo_interface__})
    require(not unmatched, "KML")
    return result


def read_maps(directory, cycle, manifest):
    result, points = {}, {}
    layers = {entry["id"] for entry in manifest["layers"]}
    with (
        ZipFile(directory / f"Shapefile_{cycle}.zip") as shp,
        ZipFile(directory / f"KML_{cycle}.zip") as kml,
    ):
        for archive, ext in ((shp, ".shp"), (kml, ".kml")):
            require(
                {
                    name.split("/")[-1].removesuffix(f"_EFF{cycle}{ext}")
                    for name in archive.namelist()
                    if name.endswith(ext)
                }
                == layers,
                cycle,
            )
        for layer in sorted(layers):
            shapes = read_shape_layer(shp, layer, cycle)
            places = read_kml_layer(kml, layer, cycle)
            require(shapes and places, layer)
            if layer in EXCEPTIONS:
                reconcile_approach(layer, shapes, places)
            else:
                require(len(shapes) == len(places), layer)
            if layer in (ARP, RADIO):
                points[layer] = index_points(layer, shapes)
            result[layer] = records(shapes), records(places)
    return result, points


def maps(directory, cycle):
    manifest = json.loads((BASE / "source_manifest.json").read_bytes())
    previous = manifest["effective_date"].replace("-", "")
    for source in manifest["source_archives"]:
        data = (BASE / "sources" / source["filename"]).read_bytes()
        require(
            digest(data) == source["sha256"] and len(data) == source["size_bytes"],
            source["filename"],
        )
    old, prior = read_maps(BASE / "sources", previous, manifest)
    new, current = read_maps(directory, cycle, manifest)
    changes = {}
    for entry in manifest["layers"]:
        layer = entry["id"]
        require(len(old[layer][0]) == entry["feature_count"], layer)
        removed = difference(old[layer], new[layer])
        added = difference(new[layer], old[layer])
        if removed or added:
            changes[layer] = dict(before_only=removed, after_only=added)
    counts = {k: [len(x) for x in pair] for k, pair in new.items()}
    return changes, counts, prior[ARP], current[ARP], current[RADIO]
