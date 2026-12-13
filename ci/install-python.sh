#!/bin/sh
set -eu

# Keep the vendored wheel local. Only sync builds the Local assets without isolation.
case "$1" in
  runtime) set -- . ;;
  test) set -- ".[test]" ;;
  sync) set -- ".[test]" "setuptools>=69" wheel ;;
  *) exit 2 ;;
esac

pins="$PWD/ci/python-constraints.txt"
python -m pip install -c "$pins" pip
report=$(mktemp)
trap 'rm -f "$report"' EXIT
python -m pip install -c "$pins" --build-constraint "$pins" --report "$report" \
    vendor/jma_gpv_weather-0.8.0-py3-none-any.whl "$@"
# Constraints alone would silently allow a new dependency without a pin.
python - "$pins" "$report" <<'PYTHON'
import json
import re
import sys
from pathlib import Path

pins = set(Path(sys.argv[1]).read_text().splitlines())
for item in json.loads(Path(sys.argv[2]).read_text())["install"]:
    meta = item["metadata"]
    name = re.sub(r"[-_.]+", "-", meta["name"].lower())
    if name not in {"autonavlog", "jma-gpv-weather"} and f"{name}=={meta['version']}" not in pins:
        sys.exit(f"Missing exact constraint for {name}=={meta['version']}")
PYTHON
python -m pip check
