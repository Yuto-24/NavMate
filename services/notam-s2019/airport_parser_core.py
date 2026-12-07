"""Candidate parsing seam; the existing S2019 normalizer is kept unchanged."""
import re
from s2019 import normalize

def parse_airport(payload, airport, start_utc, end_utc):
    kind, notices = normalize(payload)
    if kind not in ("complete", "partial"):
        return {"kind": kind}
    query = payload.get("query")
    if not isinstance(query, dict) or query.get("location") not in (airport, [airport]):
        return {"kind": "failed"}
    if query.get("fir") not in (None, "") or query.get("series") not in (None, ""):
        return {"kind": "failed"}
    if any(query.get(k) != v for k,v in (
        ("display", "0"), ("validDatetimeStart", start_utc), ("validDatetimeEnd", end_utc),
    )):
        return {"kind": "failed"}
    scoped = [n for n in notices if airport in re.split(r"[\s,]+", n.get("areaText", ""))]
    if len(scoped) != len(notices):
        kind = "partial"
    return {"kind": kind, "notices": scoped}
