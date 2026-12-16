"""Candidate parsing seam; the existing S2019 normalizer is kept unchanged."""
from s2019 import normalize_airport


def parse_airport(payload, airport, start_utc, end_utc):
    kind, notices = normalize_airport(payload, airport, start_utc, end_utc)
    if kind not in ("complete", "partial"):
        return {"kind": kind}
    return {"kind": kind, "notices": notices}
