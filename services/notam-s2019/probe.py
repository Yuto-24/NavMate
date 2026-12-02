"""Manual private S2019 connection probe; logs aggregate counts and status only."""

import argparse
import json
import os
from collections import Counter
from datetime import UTC, datetime

from s2019 import s2019_snapshot


def parse_minute(value):
    try:
        parsed = datetime.strptime(value, "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC)
        if parsed.strftime("%Y-%m-%dT%H:%MZ") == value:
            return parsed
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("use UTC format YYYY-MM-DDTHH:MMZ")


def summarize(result):
    summary = {"status": result["kind"]}
    if "snapshot" in result:
        notices = result["snapshot"]["notices"]
        summary["parsed"] = len(notices)
        summary["location_kinds"] = dict(Counter(row["location"]["kind"] for row in notices))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=parse_minute, required=True)
    parser.add_argument("--end", type=parse_minute, required=True)
    args = parser.parse_args()
    result = s2019_snapshot(os.environ, args.start, args.end)
    print(json.dumps(summarize(result), sort_keys=True))
    return 0 if "snapshot" in result else 1


if __name__ == "__main__":
    raise SystemExit(main())
