"""Build the ordinary Python wheel and bundled data for the static Pyodide application."""

import csv
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
# Use the checkout's stdlib-only helper without importing the installed package
# (whose __init__ requires dependencies and distribution metadata before build).
runtime_data_files = run_path(str(root / "src/autonavlog/runtime_data.py"))["runtime_data_files"]

# This directory is generated and ignored. Start clean so removed public assets and
# provider control files cannot leak from an earlier checkout into a release.
public_target = root / "web/public-local"
if public_target.is_symlink():
    raise ValueError("Generated Local directory must not be a symlink")
if public_target.exists():
    shutil.rmtree(public_target)
target = public_target / "local"
target.mkdir(parents=True)
shutil.copytree(root / "web/public", public_target, dirs_exist_ok=True)
with TemporaryDirectory() as temporary:
    staging = Path(temporary) / "source"
    staging.mkdir()
    for name in ("pyproject.toml", "VERSION", "README.md"):
        shutil.copyfile(root / name, staging / name)
    shutil.copytree(
        root / "src/autonavlog",
        staging / "src/autonavlog",
        ignore=shutil.ignore_patterns("static", "__pycache__"),
    )
    subprocess.run(
        [sys.executable, "-m", "build", "--wheel", "--no-isolation", "--outdir", temporary],
        cwd=staging,
        check=True,
    )
    wheel = next(Path(temporary).glob("*.whl"))
    shutil.copyfile(wheel, target / wheel.name)
    application_wheel = wheel.name
with ZipFile(target / "data.zip", "w", ZIP_DEFLATED) as archive:
    for path in runtime_data_files(root / "data"):
        archive.write(path, path.relative_to(root))

    if os.environ.get("AUTONAVLOG_TEST_FIXTURES") == "1":
        for path in sorted((root / "tests/fixtures/msm").glob("*")):
            if path.suffix in {".npz", ".json"}:
                archive.write(path, Path("data/msm-fixture") / path.name)
msm_wheel = root / "vendor/jma_gpv_weather-0.8.0-py3-none-any.whl"
shutil.copyfile(msm_wheel, target / msm_wheel.name)
assets = [application_wheel, msm_wheel.name, "data.zip"]
pyodide_version = json.loads((root / "web/package.json").read_text())["dependencies"]["pyodide"]
with (root / "data/reference/default/airports.csv").open(encoding="utf-8", newline="") as source:
    map_airports = [
        {"id": row["id"], "icao": row["icao"], "name": row["name"],
         "latitudeDeg": float(row["latitude_deg"]), "longitudeDeg": float(row["longitude_deg"])}
        for row in csv.DictReader(source)
    ]
manifest = {
    "mapAirports": map_airports,
    "version": (root / "VERSION").read_text().strip(),
    "pyodideVersion": pyodide_version,
    "wheels": assets[:2],
    "data": "data.zip",
    "sha256": {name: hashlib.sha256((target / name).read_bytes()).hexdigest() for name in assets},
}
(target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

# A production feed is generated independently of the app build/ordinary CI.
# Retire only these generated Weather assets so an old feed cannot leak into a build.
for model in ("MSM", "GSM"):
    weather_target = target.parent / "weather" / model.lower()
    weather_target.mkdir(parents=True, exist_ok=True)
    for stale in [weather_target / "catalog.json", *weather_target.glob("*.npz")]:
        stale.unlink(missing_ok=True)
    if (weather_target / "wx").is_dir():
        shutil.rmtree(weather_target / "wx")
    if feed_directory := os.environ.get(f"AUTONAVLOG_{model}_FEED"):
        from autonavlog.weather.local_msm import RegionalAsset, WeatherCatalog

        feed = Path(feed_directory).resolve()
        catalog = WeatherCatalog.model_validate_json((feed / "catalog.json").read_text())
        for asset in catalog.assets:
            source = feed / asset.file
            if (
                source.stat().st_size != asset.bytes
                or hashlib.sha256(source.read_bytes()).hexdigest() != asset.sha256
            ):
                raise ValueError(f"{model} feed asset integrity failure: {asset.file}")
            shutil.copyfile(source, weather_target / asset.file)
        shutil.copyfile(feed / "catalog.json", weather_target / "catalog.json")
        if (feed / "wx").is_dir():
            from autonavlog.weather.wx_moisture import copy_windows

            source_hashes = None
            if model == "MSM" and any(isinstance(a, RegionalAsset) for a in catalog.assets):
                from jma_gpv_weather import MsmPreparedData

                source_hashes = {}
                for asset in catalog.assets:
                    if asset.run not in source_hashes:
                        data = MsmPreparedData.from_bytes(
                            (feed / asset.file).read_bytes(), expected_sha256=asset.sha256
                        )
                        source_hashes[asset.run] = data.source_hashes
            copy_windows(feed, weather_target, model, {asset.run for asset in catalog.assets},
                         msm_source_hashes=source_hashes)
