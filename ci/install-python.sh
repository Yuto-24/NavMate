#!/bin/sh
set -eu

# Keep the vendored wheel local. Only sync builds the Local assets without isolation.
case "$1" in
  runtime) set -- . ;;
  test) set -- ".[test]" ;;
  sync) set -- --no-compile ".[test]" "setuptools>=69" wheel ;;
  *) exit 2 ;;
esac

pins="$PWD/ci/python-constraints.txt"
python -m pip install -c "$pins" pip
# pip's report excludes build dependencies. Keep its isolated environments
# until we have checked both the backend and its additional requirements.
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
TMPDIR="$work" python -m pip install -c "$pins" --build-constraint "$pins" \
    --no-clean --report "$work/install.json" \
    vendor/jma_gpv_weather-0.8.0-py3-none-any.whl "$@"
python - "$pins" "$work" <<'PYTHON'
import json
import re
import sys
from importlib.metadata import distributions
from pathlib import Path

pins = set(Path(sys.argv[1]).read_text().splitlines())
work = Path(sys.argv[2])


def canonical(name):
    return re.sub(r"[-_.]+", "-", name.lower())


def check(name, version):
    if f"{name}=={version}" not in pins:
        sys.exit(f"Missing exact constraint for {name}=={version}")


for item in json.loads((work / "install.json").read_text())["install"]:
    meta = item["metadata"]
    name = canonical(meta["name"])
    if name not in {"autonavlog", "jma-gpv-weather"}:
        check(name, meta["version"])

sites = list(work.glob("pip-build-env-*/*/lib/python*/site-packages"))
build_deps = list(distributions(path=sites))
if not build_deps:
    sys.exit("Cannot verify pip's isolated build dependencies")
for dep in build_deps:
    check(canonical(dep.name), dep.version)
PYTHON
python -m pip check
