"""Private server adapter for MLIT SWIM S2019. No service starts on import."""

import http.client
import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta

LOGIN_URL = "https://top.swim.mlit.go.jp/swim/webapi/login"
SEARCH_URL = "https://web.swim.mlit.go.jp/f2dnrq/web/search"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_PUBLIC_BYTES = 2 * 1024 * 1024
# Observed RJJJ documents reach 507,219 bytes. Keep a separate record bound.
MAX_XML_BYTES = 512 * 1024
MAX_RECORDS = 500
AIXM_MESSAGE = "http://www.aixm.aero/schema/5.1.1/message"
AIXM = "http://www.aixm.aero/schema/5.1.1"
EVENT = "http://www.aixm.aero/schema/5.1/event"  # observed in MLIT output
EVENT_STANDARD = "http://www.aixm.aero/schema/5.1.1/event"
GML = "http://www.opengis.net/gml/3.2"
EPSG_4326 = "urn:ogc:def:crs:EPSG::4326"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward a credential, cookie or userId to a redirect destination.
        return None


def upstream(request, byte_limit=MAX_RESPONSE_BYTES):
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(request, timeout=8) as response:
            if response.headers.get_content_type() != "application/json":
                return response.status, None, response.headers
            data = response.read(byte_limit + 1)
            payload = json.loads(data.decode("utf-8")) if len(data) <= byte_limit else None
            return response.status, payload, response.headers
    except urllib.error.HTTPError as error:
        error.close()
        return error.code, None, {}
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        # Upstream exception text can include account identifiers or raw payloads.
        return 503, None, {}


def status(http_status):
    if http_status in (401, 403):
        return "auth-required"
    if http_status == 429:
        return "limited"
    return "failed"


def error_code(payload):
    error = payload.get("error_info") if isinstance(payload, dict) else None
    return error.get("error_code") if isinstance(error, dict) else None


def session_header(headers):
    names = {}
    cookies = headers.get_all("Set-Cookie", []) if hasattr(headers, "get_all") else []
    for cookie in cookies:
        name, sep, value = cookie.partition(";")[0].strip().partition("=")
        if sep and name in {"MSMSI", "MSMAI"} and re.fullmatch(r"[!-~]{1,3500}", value):
            if any(char in value for char in ',;"\\') or name in names:
                return None
            names[name] = value
    return (
        "; ".join(f"{key}={names[key]}" for key in ("MSMSI", "MSMAI")) if len(names) == 2 else None
    )


def utc_text(moment):
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def timestamp(value):
    if not value:
        return None
    try:
        if re.fullmatch(r"\d{10}", value):
            dt = datetime.strptime("20" + value, "%Y%m%d%H%M").replace(tzinfo=UTC)
        else:
            # Interpret only explicit UTC values, not local or provider-unspecified times.
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z", value):
                return None
            dt = datetime.fromisoformat(value)
        return utc_text(dt)
    except ValueError:
        return None


def tags(ns, *names):
    return "/".join(f"{{{ns}}}{name}" for name in names)


def unique(node, path):
    matches = node.findall(path)
    return matches[0] if len(matches) == 1 else None


def child(node, path):
    match = unique(node, path)
    return match.text.strip() if match is not None and not len(match) and match.text else ""


def exact_time(node, endpoint):
    return child(node, tags(GML, "validTime", "TimePeriod", endpoint))


def contradicts_validity(root, event, event_ns, start, end):
    """A conflicting time slice makes the notice unsafe for any time exclusion."""
    nodes = [event]
    if child(event, tags(event_ns, "scenario")) == "SAA.NEW.JP":
        path = (
            tags(AIXM_MESSAGE, "hasMember")
            + "/"
            + tags(AIXM, "Airspace", "timeSlice", "AirspaceTimeSlice")
        )
        nodes.extend(root.findall(path))
    for node in nodes:
        valid_times = node.findall(tags(GML, "validTime"))
        if not valid_times:
            continue  # Textual Item B/C can stand alone when no GML time is supplied.
        if (
            len(valid_times) != 1
            or len(valid_times[0]) != 1
            or valid_times[0][0].tag != tags(GML, "TimePeriod")
        ):
            return True
        period = valid_times[0][0]
        for tag, expected in (("beginPosition", start), ("endPosition", end)):
            if expected is None:
                continue
            matches = period.findall(tags(GML, tag))
            if (
                len(matches) != 1
                or len(matches[0])
                or matches[0].attrib
                or timestamp((matches[0].text or "").strip()) != expected
            ):
                return True
    return False


def jp_airspace_circle(root, event, event_ns, fields):
    """Only the exact observed JP scenario, with positive matches only."""
    if (
        child(event, tags(event_ns, "scenario")) != "SAA.NEW.JP"
        or child(event, tags(event_ns, "encoding")) != "DIGITAL"
        or fields["type"] != "N"
        or event_ns != EVENT
    ):
        return None
    members = root.findall(tags(AIXM_MESSAGE, "hasMember"))
    if len(members) != 2 or not all(len(member) == 1 for member in members):
        return None
    airspace = unique(root, tags(AIXM_MESSAGE, "hasMember") + "/" + tags(AIXM, "Airspace"))
    if airspace is None:
        return None
    air_slice = unique(airspace, tags(AIXM, "timeSlice", "AirspaceTimeSlice"))
    if air_slice is None or len(airspace.findall(tags(AIXM, "timeSlice"))) != 1:
        return None
    for key in ("interpretation", "sequenceNumber", "correctionNumber"):
        left = child(air_slice, tags(AIXM, key))
        if not left or left != child(event, tags(AIXM, key)):
            return None
    if child(air_slice, tags(AIXM, "interpretation")) != "BASELINE":
        return None
    for key, field in (("beginPosition", "effectiveStart"), ("endPosition", "effectiveEnd")):
        left = timestamp(exact_time(air_slice, key))
        if (
            not left
            or left != timestamp(exact_time(event, key))
            or left != timestamp(fields[field])
        ):
            return None
    component = unique(air_slice, tags(AIXM, "geometryComponent", "AirspaceGeometryComponent"))
    if component is None or len(air_slice.findall(tags(AIXM, "geometryComponent"))) != 1:
        return None
    if [item.tag for item in component] != [tags(AIXM, "theAirspaceVolume")]:
        return None
    volume = unique(component, tags(AIXM, "theAirspaceVolume", "AirspaceVolume"))
    if volume is None or len(component[0]) != 1:
        return None
    if any(
        item.tag
        not in {
            tags(AIXM, key)
            for key in (
                "upperLimit",
                "upperLimitReference",
                "lowerLimit",
                "lowerLimitReference",
                "horizontalProjection",
            )
        }
        for item in volume
    ):
        return None
    projection = unique(volume, tags(AIXM, "horizontalProjection"))
    if projection is None or projection.attrib or len(projection) != 1:
        return None
    surface = unique(projection, tags(AIXM, "Surface"))
    if (
        surface is None
        or surface.attrib.get("srsName") != EPSG_4326
        or surface.attrib.get("srsDimension", "2") != "2"
        or "axisLabels" in surface.attrib
    ):
        return None
    # A different axis order, multiple arcs, interior rings, and XLinks are
    # outside this decoder. Never use one found circle from a composite area.
    shape = surface
    for part in (
        "patches",
        "PolygonPatch",
        "exterior",
        "Ring",
        "curveMember",
        "Curve",
        "segments",
        "CircleByCenterPoint",
    ):
        if len(shape) != 1 or shape[0].tag != tags(GML, part):
            return None
        shape = shape[0]
        if (
            "srsName" in shape.attrib
            and shape.attrib["srsName"] != EPSG_4326
            or shape.attrib.get("srsDimension", "2") != "2"
            or "axisLabels" in shape.attrib
        ):
            return None
    point = unique(shape, tags(GML, "pos"))
    radius = unique(shape, tags(GML, "radius"))
    if (
        shape.attrib.get("numArc") != "1"
        or len(shape) != 2
        or point is None
        or len(point)
        or set(point.attrib) - {"srsDimension"}
        or point.attrib.get("srsDimension", "2") != "2"
        or radius is None
        or len(radius)
        or radius.attrib != {"uom": "m"}
    ):
        return None
    center = (point.text or "").split()
    if len(center) != 2:
        return None
    try:
        lat, lon = map(float, center)
        size = float(radius.text or "")
    except ValueError:
        return None
    if not (
        math.isfinite(lat)
        and 15 <= lat <= 50
        and math.isfinite(lon)
        and 115 <= lon <= 160
        and math.isfinite(size)
        and 0 < size <= 500_000
    ):
        return None
    return {
        "kind": "geographic",
        "positiveOnly": True,
        "geometries": [{"kind": "point", "at": [lat, lon], "radiusM": size}],
    }


def notam_source(node, event_ns, fields, identity):
    """Retain received NOTAM item values, not derived validity or geometry."""
    def read(name):
        return child(node, tags(event_ns, name))

    kind = fields["type"]
    kind = f"NOTAM{kind}" if kind in {"N", "R", "C"} else kind
    reference = ""
    if kind in {"NOTAMR", "NOTAMC"}:
        series, number, year = (read(f"referred{key}") for key in ("Series", "Number", "Year"))
        if (re.fullmatch(r"[A-Z]", series) and re.fullmatch(r"[0-9]{4}", number)
                and re.fullmatch(r"(?:20)?[0-9]{2}", year)):
            reference = f"{series}{number}/{year[-2:]}"
    source = {"header": " ".join(filter(None, (identity, kind, reference)))}
    q = [read(key) for key in ("affectedFIR", "selectionCode", "traffic", "purpose", "scope",
                               "minimumFL", "maximumFL", "coordinates", "radius")]
    if any(q):
        # Empty slots keep received qualifiers in their proper position. Never
        # supply defaults or take a qualifier from the request scope.
        source["q"] = "/".join((*q[:-2], q[-2] + q[-1] if all(q[-2:]) else q[-2] or q[-1]))
    source.update({item: fields[name] for item, name in (
        ("a", "location"), ("b", "effectiveStart"), ("c", "effectiveEnd"),
        ("d", "schedule"), ("f", "lowerLimit"), ("g", "upperLimit"),
    ) if fields[name]})
    # N/R/C applicability is handled independently. Source flags supplement
    # C only if the existing value does not already express that flag.
    if read("permanent") in ("YES", "true", "1") and "c" not in source:
        source["c"] = "PERM"
    if read("estimatedEnd") in ("YES", "true", "1") and "c" in source \
            and not source["c"].endswith(("EST", "PERM")):
        source["c"] += " EST"
    # A malformed optional field must not erase the bounded E text.
    return {key: value for key, value in source.items() if len(value) <= 2048}


def notam_notices(raw):
    if (
        not isinstance(raw, str)
        or len(raw.encode("utf-8")) > MAX_XML_BYTES
        or re.search(r"<!\s*(DOCTYPE|ENTITY)", raw, re.I)
    ):
        raise ValueError("Unsupported XML")
    root = ET.fromstring(raw)
    if root.tag != f"{{{AIXM_MESSAGE}}}AIXMBasicMessage":
        raise ValueError("Unknown AIXM envelope")
    # MLIT captures use the 5.1 Event namespace and textNOTAM association.
    # Accept the standard versioned namespace and notification association,
    # without searching unrelated elements by local name.
    nodes = []
    for event_ns in (EVENT, EVENT_STANDARD):
        path = (
            tags(AIXM_MESSAGE, "hasMember")
            + "/"
            + tags(event_ns, "Event", "timeSlice", "EventTimeSlice")
        )
        for event in root.findall(path):
            for association in ("textNOTAM", "notification"):
                for node in event.findall(tags(event_ns, association, "NOTAM")):
                    nodes.append((event, event_ns, node))
    if not nodes or len(nodes) > 32:
        raise ValueError("Missing or excessive NOTAM translations")
    for event, event_ns, node in nodes:
        fields = {
            name: child(node, tags(event_ns, name))
            for name in (
                "series",
                "number",
                "year",
                "type",
                "location",
                "effectiveStart",
                "effectiveEnd",
                "schedule",
                "text",
                "lowerLimit",
                "upperLimit",
                "scope",
            )
        }
        raw_text = unique(node, tags(event_ns, "text"))
        original = raw_text.text if raw_text is not None and not len(raw_text) else None
        tag = (fields["series"], fields["number"], fields["year"])
        if not (
            re.fullmatch(r"[A-Z]", tag[0])
            and re.fullmatch(r"\d{4}", tag[1])
            and re.fullmatch(r"(?:20)?[0-9]{2}", tag[2])
            and original and original.strip()
            and len(original) <= 16_384
        ):
            raise ValueError("Unrecognized NOTAM translation")
        identity = f"{tag[0]}{tag[1]}/{tag[2][-2:]}"
        end_text = fields["effectiveEnd"]
        raw_end = timestamp(re.sub(r"\s*EST$", "", end_text))
        separate_estimate = child(node, tags(event_ns, "estimatedEnd")) in ("YES", "true", "1")
        # A separately flagged estimate supplies no verified fixed end. Retain
        # the source value, but do not use it to exclude or export a notice.
        permanent = child(node, tags(event_ns, "permanent")) in ("YES", "true", "1")
        unverified_end = (permanent and bool(end_text) and end_text != "PERM") or (
            separate_estimate and not end_text.endswith(("EST", "PERM"))
        )
        end = (
            {"kind": "permanent"}
            if end_text == "PERM" or (permanent and not end_text)
            else {"kind": "unknown"}
            if unverified_end
            else {"kind": "estimated", "utc": raw_end}
            if raw_end and end_text.endswith("EST")
            else {"kind": "fixed", "utc": raw_end}
            if raw_end
            else {"kind": "unknown"}
        )
        # Missing/unsupported location cannot be excluded.
        # Preserve the untranslated original Item E.
        reason = (
            "aerodrome"
            if re.fullmatch(r"[A-Z]{4}", fields["location"]) and fields["scope"] == "A"
            else "unsupported"
        )
        # Use each new or replacement notice's own verified bounds. Do not
        # infer what it supersedes or give a cancellation an operative window.
        start = timestamp(fields["effectiveStart"])
        message_type = fields["type"]
        has_validity = message_type in ("N", "NOTAMN", "R", "NOTAMR") and not contradicts_validity(
            root,
            event,
            event_ns,
            start,
            raw_end if end["kind"] == "fixed" else None,
        )
        location = (
            jp_airspace_circle(root, event, event_ns, fields)
            if len(nodes) == 1 and has_validity and message_type in ("N", "NOTAMN")
            else None
        )
        yield {
            "id": identity,
            "text": original,
            "source": notam_source(node, event_ns, fields, identity),
            "areaText": fields["location"],
            "altitudeText": " – ".join(filter(None, (fields["lowerLimit"], fields["upperLimit"]))),
            "validity": {
                "startUtc": start if has_validity else None,
                "end": end if has_validity else {"kind": "unknown"},
                **({"schedule": fields["schedule"]} if fields["schedule"] else {}),
            },
            "location": location or {"kind": "unresolved", "reason": reason},
        }


def normalize(payload):
    code = error_code(payload)
    if code in (14, "14"):
        return "limited", []
    if type(code) in (str, int) and code in (1, "1"):
        # Prevent malformed contradictory upstream results becoming an all-clear.
        empty = payload.get("data")
        if empty in (None, [], {}):
            return "complete", []
        if isinstance(empty, list) and len(empty) == 1:
            empty = empty[0]
        if (
            isinstance(empty, dict)
            and set(empty) == {"totalCount", "digitalNotam"}
            and type(empty["totalCount"]) in (str, int)
            and empty["totalCount"] in (0, "0")
            and empty["digitalNotam"] in ([], None)
        ):
            return "complete", []
        return "failed", []
    if type(code) not in (str, int) or code not in (0, "0"):
        return "failed", []
    data = payload.get("data")
    if isinstance(data, list):
        if len(data) != 1:
            return "failed", []
        data = data[0]  # published v1.0.1 sample; field table depicts a single object
    if not isinstance(data, dict) or not isinstance(data.get("digitalNotam"), list):
        return "failed", []
    raw_notices = data["digitalNotam"]
    total_count = data.get("totalCount")
    if type(total_count) not in (str, int) or not re.fullmatch(r"\d{1,9}", str(total_count)):
        return "failed", []
    partial = int(total_count) != len(raw_notices) or len(raw_notices) > MAX_RECORDS
    notices = []
    chosen_bytes = 1024  # reserve envelope overhead
    for raw in raw_notices[:MAX_RECORDS]:
        try:
            decoded = list(notam_notices(raw))
        except (ValueError, ET.ParseError, RecursionError):
            partial = True
            continue
        for notice in decoded:
            added_bytes = len(json.dumps(notice, ensure_ascii=True).encode("ascii")) + 2
            if len(notices) == MAX_RECORDS or chosen_bytes + added_bytes > MAX_PUBLIC_BYTES:
                partial = True
                break
            notices.append(notice)
            chosen_bytes += added_bytes
    return ("partial" if partial else "complete"), notices


def normalize_airport(payload, airport, start_utc, end_utc):
    kind, notices = normalize(payload)
    if kind not in ("complete", "partial"):
        return kind, notices
    query = payload.get("query")
    if (
        not isinstance(query, dict)
        or query.get("location") not in (airport, [airport])
        or query.get("display") != "0"
        or query.get("validDatetimeStart") != start_utc
        or query.get("validDatetimeEnd") != end_utc
        or query.get("fir") not in (None, "")
        or query.get("series") not in (None, "")
    ):
        return "failed", []
    scoped = [
        row for row in notices if airport in re.split(r"[\s,]+", row.get("areaText", ""))
    ]
    if len(scoped) != len(notices):
        kind = "partial"
    return kind, scoped


def s2019_snapshot(
    config, start, end, *, series=None, airport=None, verify_scope=False,
    transport=upstream, now=None,
):
    """Fetch a bounded time window for a validated airport or Fukuoka FIR scope."""
    if config.get("NOTAM_S2019_ENABLED") != "1":
        return {"kind": "disabled"}
    account = config.get("NOTAM_S2019_ACCOUNT_ID")
    password = config.get("NOTAM_S2019_PASSWORD")
    if not isinstance(account, str) or not isinstance(password, str) or not account or not password:
        return {"kind": "auth-required"}
    if not (
        isinstance(start, datetime)
        and isinstance(end, datetime)
        and start.tzinfo is UTC
        and end.tzinfo is UTC
        and end > start
        and start.second == start.microsecond == end.second == end.microsecond == 0
        and end - start <= timedelta(days=2)
    ):
        return {"kind": "failed"}
    if series is not None and (not isinstance(series, str) or not re.fullmatch(r"[A-Z]", series)):
        return {"kind": "failed"}
    if airport is not None and (
        not isinstance(airport, str) or not re.fullmatch(r"[A-Z]{4}", airport) or series is not None
    ):
        return {"kind": "failed"}
    login = urllib.request.Request(
        LOGIN_URL,
        data=json.dumps({"id": account, "password": password}).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    http_status, payload, headers = transport(login, 32_768)
    if http_status != 200:
        return {"kind": status(http_status)}
    cookie = session_header(headers)
    if type(error_code(payload)) is not int or error_code(payload) != 0 or not cookie:
        # 401/403 above explicitly signal authorization. A malformed nominally
        # successful response, missing cookies, or unknown JSON code does not.
        return {"kind": "failed"}
    params = {
        "userId": account,
        "display": "0",
        "validDatetimeStart": start.strftime("%Y%m%d%H%M"),
        "validDatetimeEnd": end.strftime("%Y%m%d%H%M"),
    }
    if airport is not None:
        params["location"] = airport
    else:
        params["fir"] = "RJJJ"
    if series is not None:
        params["series"] = series
    search = urllib.request.Request(
        SEARCH_URL + "?" + urllib.parse.urlencode(params),
        headers={"Cookie": cookie, "Accept": "application/json"},
    )
    http_status, payload, _ = transport(search, MAX_RESPONSE_BYTES)
    if http_status != 200:
        return {"kind": status(http_status)}
    if airport is not None:
        kind, notices = normalize_airport(
            payload, airport, params["validDatetimeStart"], params["validDatetimeEnd"]
        )
    else:
        kind, notices = normalize(payload)
    if kind not in ("complete", "partial"):
        return {"kind": kind}
    if airport is None and verify_scope:
        echo = payload.get("query")
        if not isinstance(echo, dict) or any(
            echo.get(key) != value for key, value in params.items() if key != "userId"
        ):
            return {"kind": "failed"}
        if echo.get("location") not in (None, "", []) or (
            series is None and echo.get("series") not in (None, "")
        ) or (series is not None and any(not row["id"].startswith(series) for row in notices)):
            return {"kind": "failed"}
    clock = now or datetime.now(UTC)
    # Even a successful series search cannot establish FIR-wide completeness.
    kind = kind if airport is not None else "partial"
    return {
        "kind": kind,
        "snapshot": {
            "version": 1,
            "status": kind,
            "retrievedAtUtc": utc_text(clock),
            "expiresAtUtc": utc_text(clock + timedelta(minutes=15)),
            "coverage": {"fromUtc": utc_text(start), "toUtc": utc_text(end)},
            "notices": notices,
        },
    }
