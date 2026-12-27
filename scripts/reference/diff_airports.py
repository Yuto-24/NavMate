"""Compare two airport reference packs or check an airport reference ledger against the
registered AIP map ARP dataset.
"""

import argparse
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from autonavlog.nav.geodesy import METERS_PER_NM, geodesic_leg
from autonavlog.storage.reference_data import (
    ReferenceDataCatalogRepository,
    diff_reference_catalogs,
)
from scripts.reference.build_aip_runtime import ROOT, build, digest, encoded, require

VALUES = {"latitude_deg", "longitude_deg", "elevation_ft_msl"}
SOURCES = {"source", "source_revision"}
ARP = "AERODROME_REFERENCE_POINT"


def read_pack(directory):
    catalog = ReferenceDataCatalogRepository(directory).open_pack(directory)
    require(catalog.airports, "Airport reference ledger is empty.")
    for code, row in catalog.airports.items():
        require(
            code == row.icao and re.fullmatch("[A-Z]{4}", code),
            "Airport ID and 4-letter uppercase ICAO code do not match.",
        )
        require(
            row.source.strip() and row.source_revision.strip(), "Airport source field is empty."
        )
    return catalog


def metadata(catalog):
    manifest = catalog.manifest
    table = next(t for t in manifest.tables if t.kind == "AIRPORT")
    return {
        "dataset_id": manifest.dataset_id,
        "revision": manifest.revision,
        "created_at_utc": manifest.created_at_utc.isoformat(),
        "airport_count": table.row_count,
        "airports_sha256": table.sha256,
    }


def compare(before, after):
    require(
        before.manifest.dataset_id == after.manifest.dataset_id,
        "Reference packs must have the same dataset_id.",
    )
    diff = diff_reference_catalogs(before, after)
    changes = {}
    other_fields = {}
    for kind, ids in (
        ("added", diff.added["AIRPORT"]),
        ("deleted", diff.deleted["AIRPORT"]),
        ("updated", diff.updated["AIRPORT"]),
    ):
        for code in ids:
            old = before.airports[code].canonical_row() if code in before.airports else {}
            new = after.airports[code].canonical_row() if code in after.airports else {}
            fields = VALUES
            if kind == "updated":
                changed = {key for key in old if old[key] != new[key]}
                fields = changed & VALUES
                if changed - VALUES:
                    other_fields[code] = sorted(changed - VALUES)
                if not fields:
                    continue
            changes[code] = {
                "kind": kind,
                "fields": sorted(fields),
                "before": {k: old[k] for k in fields | SOURCES} if old else None,
                "after": {k: new[k] for k in fields | SOURCES} if new else None,
            }
    left, right = metadata(before), metadata(after)
    return {
        "before": left,
        "after": right,
        "changes": changes,
        "changes_sha256": digest(encoded(changes)),
        "other_fields": other_fields,
        "csv_representation_only": not changes
        and not other_fields
        and left["airports_sha256"] != right["airports_sha256"],
    }


def compare_arp(catalog, output, manifest):
    layer = next(entry for entry in manifest["layers"] if entry["id"] == ARP)
    features = json.loads((output / layer["file"]).read_bytes())["features"]
    points = {}
    for feature in features:
        code = feature["properties"]["source_attributes"].get("ICAO_ID")
        geometry = feature["geometry"]
        require(
            isinstance(code, str)
            and re.fullmatch("[A-Z]{4}", code)
            and code not in points
            and geometry["type"] == "Point",
            "Map ARP entry is invalid or duplicated.",
        )
        lon, lat = geometry["coordinates"]
        points[code] = (lat, lon)
    matches = {}
    for code, row in catalog.airports.items():
        if code in points:
            leg = geodesic_leg(*row.arp_coordinate, *points[code])
            matches[code] = {
                "catalog": row.arp_coordinate,
                "arp": points[code],
                "distance_m": leg.distance_nm * METERS_PER_NM,
                "source": row.source,
                "source_revision": row.source_revision,
            }
    return {
        "catalog": metadata(catalog),
        "map": {
            "dataset_id": manifest["dataset_id"],
            "effective_date": manifest["effective_date"],
            "source_manifest_sha256": manifest["source_manifest_sha256"],
            "layer": layer["id"],
            "layer_sha256": layer["sha256"],
        },
        "matched": matches,
        "missing_arp": sorted(catalog.airports.keys() - points.keys()),
        "map_only": sorted(points.keys() - catalog.airports.keys()),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("after", type=Path, nargs="?")
    target.add_argument("--registered-arp", action="store_true")
    args = parser.parse_args()
    try:
        before = read_pack(args.before)
        if args.registered_arp:
            with TemporaryDirectory() as tmp:
                output = Path(tmp)
                descriptor = build(ROOT, output)
                manifest = json.loads((output / Path(descriptor["file"]).name).read_bytes())
                report = compare_arp(before, output, manifest)
        else:
            report = compare(before, read_pack(args.after))
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
