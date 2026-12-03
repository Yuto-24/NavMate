"""Manual private S2019 connection probe; logs aggregate counts and status only."""

import argparse
import json
import os
from collections import Counter
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit

from s2019 import SEARCH_URL, error_code, s2019_snapshot, upstream

SEARCH_CODES = {str(code) for code in (0, 1, 2, *range(4, 17), 99)}
QUERY_KEYS = ("fir", "display", "validDatetimeStart", "validDatetimeEnd")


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


def probe(config, start, end, *, series=None, transport=upstream):
    diagnostics = {}

    def fetch(request, limit):
        response = transport(request, limit)
        url = urlsplit(request.full_url)
        if url._replace(query="").geturl() != SEARCH_URL:
            return response
        http_status, payload, _ = response
        diagnostics["search_http_status"] = http_status
        if http_status != 200 or not isinstance(payload, dict):
            return response
        code = error_code(payload)
        if type(code) in (int, str) and str(code) in SEARCH_CODES:
            diagnostics["search_code"] = int(code)
        sent = parse_qs(url.query)
        echo = payload.get("query")
        if isinstance(echo, dict):
            echoed_series = echo.get("series")
            series_matches = (
                echoed_series in (None, "") if series is None else echoed_series == series
            )
            diagnostics["query_matches"] = (
                series_matches and echo.get("location") in (None, "", [])
                and all(echo.get(key) == sent[key][0] for key in QUERY_KEYS)
            )
        data = payload.get("data")
        if isinstance(data, list) and len(data) == 1:
            data = data[0]
        if isinstance(data, dict):
            rows = data.get("digitalNotam")
            if isinstance(rows, list):
                diagnostics["xml_received"] = len(rows)
            total = data.get("totalCount")
            if type(total) in (str, int):
                count = str(total)
                if len(count) <= 9 and count.isascii() and count.isdigit():
                    diagnostics["reported_total"] = int(count)
        return response

    result = s2019_snapshot(config, start, end, series=series, transport=fetch)
    notices = result.get("snapshot", {}).get("notices", [])
    if series is not None and notices:
        diagnostics["parsed_series_matches"] = all(
            notice["id"].startswith(series) for notice in notices
        )
    return {**summarize(result), **diagnostics}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=parse_minute, required=True)
    parser.add_argument("--end", type=parse_minute, required=True)
    parser.add_argument("--series", choices=tuple("ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
    args = parser.parse_args()
    summary = probe(os.environ, args.start, args.end, series=args.series)
    print(json.dumps(summary, sort_keys=True))
    return 0 if "parsed" in summary else 1


if __name__ == "__main__":
    raise SystemExit(main())
