import json
import unittest
import urllib.parse
from datetime import UTC, datetime
from email.message import Message
from http.client import BadStatusLine, IncompleteRead
from unittest.mock import patch

import s2019
from airport_parser_core import parse_airport
from probe import probe, summarize


def xml(item="0001", end="2612022100EST", scope="AW"):
    # Invented fixture, not official notice text or a JP production response.
    return f"""<m:AIXMBasicMessage xmlns:m="{s2019.AIXM_MESSAGE}" xmlns:e="{s2019.EVENT}">
<m:hasMember><e:Event><e:timeSlice><e:EventTimeSlice><e:notification><e:NOTAM>
<e:series>N</e:series><e:number>{item}</e:number><e:year>26</e:year><e:type>N</e:type>
<e:location>ZZZZ</e:location><e:scope>{scope}</e:scope>
<e:effectiveStart>2612012100</e:effectiveStart><e:effectiveEnd>{end}</e:effectiveEnd>
<e:text>FICTIONAL TEST INSTRUCTIONS &lt;not markup&gt;</e:text>
<e:lowerLimit>SFC</e:lowerLimit><e:upperLimit>FL100</e:upperLimit>
<e:schedule>H24</e:schedule><e:radius>001</e:radius>
</e:NOTAM></e:notification></e:EventTimeSlice></e:timeSlice></e:Event></m:hasMember>
</m:AIXMBasicMessage>"""


def jp_circle():
    notice = xml(end="2612022100").replace("<e:year>26", "<e:year>2026")
    notice = notice.replace("e:notification", "e:textNOTAM")
    timing = """<g:validTime><g:TimePeriod><g:beginPosition>2026-12-01T21:00:00Z</g:beginPosition>
<g:endPosition>2026-12-02T21:00:00Z</g:endPosition></g:TimePeriod></g:validTime>
<a:interpretation>BASELINE</a:interpretation><a:sequenceNumber>42</a:sequenceNumber>
<a:correctionNumber>0</a:correctionNumber>"""
    airspace = f"""<m:hasMember><a:Airspace><a:timeSlice><a:AirspaceTimeSlice>
{timing}<a:geometryComponent><a:AirspaceGeometryComponent><a:theAirspaceVolume><a:AirspaceVolume>
<a:horizontalProjection><a:Surface srsName="{s2019.EPSG_4326}">
<g:patches><g:PolygonPatch><g:exterior><g:Ring><g:curveMember><g:Curve><g:segments>
<g:CircleByCenterPoint numArc="1"><g:pos>31.123 131.456</g:pos><g:radius uom="m">300</g:radius>
</g:CircleByCenterPoint></g:segments></g:Curve></g:curveMember></g:Ring></g:exterior></g:PolygonPatch></g:patches>
</a:Surface></a:horizontalProjection></a:AirspaceVolume></a:theAirspaceVolume></a:AirspaceGeometryComponent>
</a:geometryComponent></a:AirspaceTimeSlice></a:timeSlice></a:Airspace></m:hasMember>"""
    return (
        notice.replace(
            "<m:AIXMBasicMessage ",
            f'<m:AIXMBasicMessage xmlns:g="{s2019.GML}" xmlns:a="{s2019.AIXM}" ',
        )
        .replace("<m:hasMember>", airspace + "<m:hasMember>", 1)
        .replace(
            "<e:EventTimeSlice>",
            "<e:EventTimeSlice>"
            + timing
            + "<e:scenario>SAA.NEW.JP</e:scenario><e:encoding>DIGITAL</e:encoding>",
        )
    )


def response(code, data=None):
    return {
        "query": {"userId": "fixture@example.invalid"},
        "error_info": {"error_code": code},
        "data": data,
    }


def data(*rows):
    return {"totalCount": str(len(rows)), "digitalNotam": list(rows)}


class TestNormalize(unittest.TestCase):
    def test_complete_success_and_time_fields(self):
        kind, notices = s2019.normalize(response("0", [data(xml())]))
        self.assertEqual(kind, "complete")
        self.assertEqual(len(notices), 1)
        notice = notices[0]
        self.assertEqual(notice["id"], "N0001/26")
        self.assertEqual(notice["text"], "FICTIONAL TEST INSTRUCTIONS <not markup>")
        self.assertEqual(notice["altitudeText"], "SFC – FL100")
        self.assertEqual(
            notice["validity"],
            {
                "startUtc": "2026-12-01T21:00:00.000Z",
                "end": {"kind": "estimated", "utc": "2026-12-02T21:00:00.000Z"},
                "schedule": "H24",
            },
        )
        self.assertEqual(notice["location"], {"kind": "unresolved", "reason": "unsupported"})
        self.assertNotIn("fixture@example.invalid", json.dumps(notices))

    def test_replacement_uses_own_period_and_preserves_received_items(self):
        raw = xml().replace("<e:type>N</e:type>", "<e:type>R</e:type>"
            "<e:referredSeries>A</e:referredSeries><e:referredNumber>0012</e:referredNumber>"
            "<e:referredYear>2026</e:referredYear><e:affectedFIR>RJJJ</e:affectedFIR>"
            "<e:selectionCode>QXXXX</e:selectionCode><e:traffic>IV</e:traffic>"
            "<e:purpose>NBO</e:purpose><e:minimumFL>000</e:minimumFL>"
            "<e:maximumFL>100</e:maximumFL><e:coordinates>3153N13126E</e:coordinates>")
        _, [notice] = s2019.normalize(response("0", data(raw)))
        self.assertEqual(notice["validity"]["startUtc"], "2026-12-01T21:00:00.000Z")
        self.assertEqual(notice["validity"]["end"], {
            "kind": "estimated", "utc": "2026-12-02T21:00:00.000Z",
        })
        self.assertEqual(notice["source"], {
            "header": "N0001/26 NOTAMR A0012/26",
            "q": "RJJJ/QXXXX/IV/NBO/AW/000/100/3153N13126E001",
            "a": "ZZZZ", "b": "2612012100", "c": "2612022100EST",
            "d": "H24", "f": "SFC", "g": "FL100",
        })

    def test_replacement_with_conflicting_times_stays_uncertain(self):
        replacement = jp_circle().replace("<e:type>N</e:type>", "<e:type>NOTAMR</e:type>")
        [consistent] = s2019.notam_notices(replacement)
        self.assertEqual(consistent["validity"]["end"]["kind"], "fixed")
        self.assertEqual(consistent["location"]["kind"], "unresolved")
        [conflict] = s2019.notam_notices(replacement.replace("2612012100", "2612012300"))
        self.assertIsNone(conflict["validity"]["startUtc"])
        self.assertEqual(conflict["validity"]["end"], {"kind": "unknown"})

    def test_separate_estimate_preserves_source_without_a_fixed_end(self):
        raw = xml(end="2612022100").replace(
            "</e:effectiveEnd>", "</e:effectiveEnd><e:estimatedEnd>YES</e:estimatedEnd>"
        )
        _, [notice] = s2019.normalize(response("0", data(raw)))
        self.assertEqual(notice["source"]["c"], "2612022100 EST")
        self.assertEqual(notice["validity"]["end"], {"kind": "unknown"})

    def test_permanent_flag_conflicts_with_fixed_end(self):
        raw = xml(end="2612022100").replace("</e:effectiveEnd>",
            "</e:effectiveEnd><e:permanent>YES</e:permanent>")
        [notice] = s2019.notam_notices(raw)
        self.assertEqual(notice["validity"]["end"], {"kind": "unknown"})

    def test_second_horizontal_projection_cannot_confirm_a_circle(self):
        raw = jp_circle().replace("</a:horizontalProjection>",
            '</a:horizontalProjection><a:horizontalProjection '
            'xmlns:x="http://www.w3.org/1999/xlink" x:href="#other"/>')
        [notice] = s2019.notam_notices(raw)
        self.assertEqual(notice["location"]["kind"], "unresolved")

    def test_airport_and_perm(self):
        _, notices = s2019.normalize(response("0", data(xml(end="PERM", scope="A"))))
        self.assertEqual(notices[0]["location"]["reason"], "aerodrome")
        self.assertEqual(notices[0]["validity"]["end"], {"kind": "permanent"})

    def test_jp_circle_uses_bound_4326_geometry_not_q_radius(self):
        _, records = s2019.normalize(response("0", data(jp_circle())))
        self.assertEqual(records[0]["id"], "N0001/26")
        self.assertEqual(
            records[0]["location"],
            {
                "kind": "geographic",
                "positiveOnly": True,
                "geometries": [{"kind": "point", "at": [31.123, 131.456], "radiusM": 300}],
            },
        )
        for unsupported in (
            jp_circle().replace("EPSG::4326", "OGC::CRS84"),
            jp_circle().replace("<a:Surface srsName=", '<a:Surface axisLabels="Long Lat" srsName='),
            jp_circle().replace("<a:Surface srsName=", '<a:Surface srsDimension="3" srsName='),
            jp_circle().replace("<a:sequenceNumber>42", "<a:sequenceNumber>43", 1),
            jp_circle().replace('uom="m"', 'uom="NM"'),
            jp_circle().replace("<g:PolygonPatch>", "<g:PolygonPatch><g:interior/>"),
            jp_circle().replace("SAA.NEW.JP", "UNSUPPORTED.JP"),
            jp_circle().replace("2612022100", "2612022200"),
            jp_circle().replace("BASELINE", "TEMPDELTA"),
        ):
            _, records = s2019.normalize(response("0", data(unsupported)))
            self.assertEqual(records[0]["location"]["kind"], "unresolved")

    def test_conflicting_validity_cannot_hide_a_notice(self):
        # The feature/Event both remain active after this contradictory Item C.
        bad_c = jp_circle().replace("2612022100", "2612021800")
        _, records = s2019.normalize(response("0", data(bad_c)))
        self.assertEqual(
            records[0]["validity"],
            {
                "startUtc": None,
                "end": {"kind": "unknown"},
                "schedule": "H24",
            },
        )
        self.assertEqual(records[0]["location"]["kind"], "unresolved")
        bad_b = jp_circle().replace("2612012100", "2612012300")
        self.assertEqual(list(s2019.notam_notices(bad_b))[0]["validity"]["startUtc"], None)

    def test_supplied_ambiguous_gml_time_cannot_hide_a_notice(self):
        period = (
            "<g:TimePeriod><g:beginPosition>2026-12-01T21:00:00Z</g:beginPosition>\n"
            "<g:endPosition>2026-12-02T21:00:00Z</g:endPosition></g:TimePeriod>"
        )
        replacements = (
            '<g:TimeInstant><g:timePosition indeterminatePosition="unknown"/></g:TimeInstant>',
            "<g:TimePeriod><g:beginPosition>2026-12-01T21:00:00Z</g:beginPosition></g:TimePeriod>",
            period.replace("<g:endPosition>", '<g:endPosition indeterminatePosition="after">'),
            period + period,
        )
        for replacement in replacements:
            with self.subTest(replacement=replacement):
                notice = list(s2019.notam_notices(jp_circle().replace(period, replacement)))[0]
                self.assertIsNone(notice["validity"]["startUtc"])
                self.assertEqual(notice["validity"]["end"], {"kind": "unknown"})
                self.assertEqual(notice["location"]["kind"], "unresolved")

    def test_error_and_zero_are_distinct(self):
        self.assertEqual(s2019.normalize(response("1")), ("complete", []))
        self.assertEqual(s2019.normalize(response("1", data(xml()))), ("failed", []))
        self.assertEqual(s2019.normalize(response("14")), ("limited", []))
        self.assertEqual(s2019.normalize(response("99")), ("failed", []))
        self.assertEqual(s2019.normalize(response(True)), ("failed", []))
        self.assertEqual(s2019.normalize(response("0", {"digitalNotam": []})), ("failed", []))

    def test_empty_count_requires_an_integer_or_string_zero(self):
        for malformed in ([None], [{}], [[]]):
            self.assertEqual(s2019.normalize(response("1", malformed)), ("failed", []))
        for count in (False, 0.0, True, "unknown", 1):
            self.assertEqual(
                s2019.normalize(response("1", {"totalCount": count, "digitalNotam": []})),
                ("failed", []),
            )
        for count in (0, "0"):
            for empty in ({"totalCount": count, "digitalNotam": []},
                          [{"totalCount": count, "digitalNotam": []}]):
                self.assertEqual(s2019.normalize(response("1", empty)), ("complete", []))

    def test_malformed_payload_keeps_good_record_and_reports_partial(self):
        hostile = '<!DOCTYPE m [<!ENTITY fake "replaced">]>' + xml()
        kind, notices = s2019.normalize(response("0", data(hostile, xml("0042"), "<bogus/>")))
        self.assertEqual(kind, "partial")
        self.assertEqual([notice["id"] for notice in notices], ["N0042/26"])
        self.assertEqual(
            s2019.normalize(response("0", {"totalCount": "1", "digitalNotam": []})), ("partial", [])
        )

    def test_large_xml_is_parsed_within_record_budget(self):
        def padded(size):
            base = xml()
            return "<!--" + "x" * (size - len(base.encode("utf-8")) - 7) + "-->" + base

        kind, notices = s2019.normalize(response("0", data(
            padded(s2019.MAX_XML_BYTES), padded(s2019.MAX_XML_BYTES + 1),
        )))
        self.assertEqual(kind, "partial")
        self.assertEqual([notice["id"] for notice in notices], ["N0001/26"])

    def test_invalid_time_and_cancellation_are_not_automatically_expired(self):
        raw = xml(end="not an expiry").replace("<e:type>N</e:type>", "<e:type>C</e:type>")
        _, notices = s2019.normalize(response("0", data(raw)))
        self.assertEqual(notices[0]["validity"]["startUtc"], None)
        self.assertEqual(notices[0]["validity"]["end"], {"kind": "unknown"})


class TestTransport(unittest.TestCase):
    account = "fixture@example.invalid"
    config = {
        "NOTAM_S2019_ENABLED": "1",
        "NOTAM_S2019_ACCOUNT_ID": account,
        "NOTAM_S2019_PASSWORD": "fake fixture password",
    }
    start = datetime(2026, 12, 1, 20, tzinfo=UTC)
    end = datetime(2026, 12, 2, 22, tzinfo=UTC)

    def cookies(self):
        headers = Message()
        headers.add_header("Set-Cookie", "MSMAI=demo_attr; Secure; HttpOnly")
        headers.add_header("Set-Cookie", "MSMSI=demo_sid; Secure; HttpOnly")
        return headers

    def test_opt_in_and_missing_config_never_perform_network(self):
        def fail(*_):
            self.fail("Unexpected network")

        self.assertEqual(
            s2019.s2019_snapshot({}, self.start, self.end, transport=fail), {"kind": "disabled"}
        )
        self.assertEqual(
            s2019.s2019_snapshot(
                {"NOTAM_S2019_ENABLED": "1"}, self.start, self.end, transport=fail
            ),
            {"kind": "auth-required"},
        )
        self.assertEqual(
            s2019.s2019_snapshot(self.config, self.end, self.start, transport=fail),
            {"kind": "failed"},
        )

    def test_request_sequence_and_no_secret_in_result(self):
        calls = []

        def fetch(request, _limit):
            calls.append(request)
            if len(calls) == 1:
                return 200, response(0), self.cookies()
            return 200, response("0", data(xml())), Message()

        result = s2019.s2019_snapshot(
            self.config, self.start, self.end, transport=fetch, now=self.start
        )
        self.assertEqual(len(calls), 2)
        first, second = calls
        self.assertEqual(first.full_url, s2019.LOGIN_URL)
        self.assertEqual(first.get_method(), "POST")
        self.assertEqual(
            json.loads(first.data), {"id": self.account, "password": "fake fixture password"}
        )
        self.assertEqual(second.full_url.split("?")[0], s2019.SEARCH_URL)
        self.assertEqual(second.get_method(), "GET")
        self.assertEqual(second.get_header("Cookie"), "MSMSI=demo_sid; MSMAI=demo_attr")
        self.assertEqual(
            urllib.parse.parse_qs(urllib.parse.urlsplit(second.full_url).query),
            {
                "userId": [self.account],
                "fir": ["RJJJ"],
                "display": ["0"],
                "validDatetimeStart": ["202612012000"],
                "validDatetimeEnd": ["202612022200"],
            },
        )
        self.assertEqual(result["kind"], "partial")
        self.assertEqual(result["snapshot"]["notices"][0]["id"], "N0001/26")
        self.assertEqual(result["snapshot"]["expiresAtUtc"], "2026-12-01T20:15:00.000Z")
        self.assertEqual(
            summarize(result),
            {"status": "partial", "parsed": 1, "location_kinds": {"unresolved": 1}},
        )
        self.assertNotIn("N0001/26", json.dumps(summarize(result)))
        for secret in [self.account, "fake fixture password", "demo_sid", "demo_attr"]:
            self.assertNotIn(secret, json.dumps(result))

    def test_probe_reports_only_allowlisted_search_diagnostics(self):
        echo = {
            "fir": "RJJJ", "display": "0",
            "validDatetimeStart": "202612012000", "validDatetimeEnd": "202612022200",
            "userId": self.account,
        }
        cases = [
            (response("0", data(xml())), {"status": "partial", "search_code": 0,
                                        "reported_total": 1, "xml_received": 1, "parsed": 1,
                                        "location_kinds": {"unresolved": 1}}),
            (response("1", {"totalCount": "0", "digitalNotam": None}),
             {"status": "partial", "search_code": 1, "reported_total": 0, "parsed": 0,
              "location_kinds": {}}),
            (response("14"), {"status": "limited", "search_code": 14}),
            (response("12"), {"status": "failed", "search_code": 12}),
            (response("PRIVATE_ERROR"), {"status": "failed"}),
        ]
        for payload, expected in cases:
            payload["query"] = echo
            payload["error_info"]["error_description"] = "PRIVATE_ERROR"
            result = probe(
                self.config, self.start, self.end,
                transport=lambda req, _, payload=payload: (200, response(0), self.cookies())
                if req.get_method() == "POST" else (200, payload, Message()),
            )
            self.assertEqual(result, {**expected, "query_matches": True, "search_http_status": 200})

        # An echoed date mismatch and different reported/received counts are visible without
        # logging either the returned query value or any NOTAM.
        payload = response("0", {"totalCount": "2", "digitalNotam": [xml()]})
        payload["query"] = {**echo, "validDatetimeEnd": "PRIVATE_VALUE"}
        result = probe(
            self.config, self.start, self.end,
            transport=lambda req, _: (200, response(0), self.cookies())
            if req.get_method() == "POST" else (200, payload, Message()),
        )
        self.assertEqual(result, {"status": "partial", "search_http_status": 200, "search_code": 0,
                                  "query_matches": False, "reported_total": 2, "xml_received": 1,
                                  "parsed": 1, "location_kinds": {"unresolved": 1}})

        payload = response("14")
        payload["query"] = {**echo, "series": "A"}
        result = probe(
            self.config, self.start, self.end,
            transport=lambda req, _: (200, response(0), self.cookies())
            if req.get_method() == "POST" else (200, payload, Message()),
        )
        self.assertEqual(result, {"status": "limited", "search_code": 14, "query_matches": False,
                                  "search_http_status": 200})

    def test_series_probe_stays_partial_and_checks_series_echo(self):
        def fetch(req, _):
            if req.get_method() == "POST":
                return 200, response(0), self.cookies()
            sent = urllib.parse.parse_qs(urllib.parse.urlsplit(req.full_url).query)
            self.assertEqual(sent["series"], ["A"])
            payload = response("0", data(xml("0002")))
            payload["query"] = {key: values[0] for key, values in sent.items()}
            payload["query"]["series"] = "B"
            return 200, payload, Message()

        result = probe(self.config, self.start, self.end, series="A", transport=fetch)
        self.assertEqual(result["status"], "partial")
        self.assertFalse(result["query_matches"])
        self.assertFalse(result["parsed_series_matches"])
        self.assertEqual(probe(self.config, self.start, self.end, series="A+B", transport=fetch),
                         {"status": "failed"})

    def test_airport_worker_and_snapshot_match(self):
        start, end = "202612012000", "202612022200"
        query = {
            "location": "RJFM", "display": "0",
            "validDatetimeStart": start, "validDatetimeEnd": end,
        }
        notice = xml().replace("ZZZZ", "RJFM")
        other = xml("0002").replace("ZZZZ", "RJFO")

        def check(payload, kind, ids=None):
            def fetch(req, _):
                if req.get_method() == "POST":
                    return 200, response(0), self.cookies()
                sent = urllib.parse.parse_qs(urllib.parse.urlsplit(req.full_url).query)
                self.assertNotIn("fir", sent)
                self.assertEqual(sent["location"], ["RJFM"])
                return 200, payload, Message()

            worker = parse_airport(payload, "RJFM", start, end)
            result = s2019.s2019_snapshot(
                self.config, self.start, self.end, airport="RJFM", transport=fetch
            )
            if ids is None:
                self.assertEqual(worker, {"kind": kind})
                self.assertEqual(result, {"kind": kind})
                return
            self.assertEqual(result["kind"], kind)
            snapshot = result["snapshot"]
            self.assertEqual(snapshot["status"], kind)
            self.assertEqual([row["id"] for row in snapshot["notices"]], ids)
            self.assertEqual(worker, {"kind": kind, "notices": snapshot["notices"]})

        check({**response(0, data(notice)), "query": query}, "complete", ["N0001/26"])
        check({**response(1), "query": dict(query, location=["RJFM"])}, "complete", [])
        check({**response(0, data(other, notice)), "query": query}, "partial", ["N0001/26"])
        check({**response(0, data(other)), "query": query}, "partial", [])
        check(response(14), "limited")
        for mismatch in (
            {"location": ["RJFO"]}, {"display": "1"}, {"fir": "RJJJ"}, {"series": "N"},
            {"validDatetimeStart": end}, {"validDatetimeEnd": start},
        ):
            with self.subTest(mismatch=mismatch):
                check({**response(1), "query": {**query, **mismatch}}, "failed")

    def test_verified_fir_series_accepts_non_airport_notice(self):
        def fetch(req, _):
            if req.get_method() == "POST":
                return 200, response(0), self.cookies()
            sent = urllib.parse.parse_qs(urllib.parse.urlsplit(req.full_url).query)
            self.assertEqual(sent["fir"], ["RJJJ"])
            self.assertEqual(sent["series"], ["N"])
            payload = response(0, data(xml()))
            payload["query"] = {key: values[0] for key, values in sent.items()}
            return 200, payload, Message()

        result = s2019.s2019_snapshot(
            self.config, self.start, self.end, series="N", verify_scope=True, transport=fetch
        )
        self.assertEqual(result["kind"], "partial")
        self.assertEqual(result["snapshot"]["notices"][0]["id"], "N0001/26")

    def test_malformed_http_cannot_expose_response_in_exception(self):
        # Protocol exceptions can carry raw response bytes; keep probe output aggregate-only.
        for error in (
            BadStatusLine("FICTIONAL_PRIVATE_RESPONSE"),
            IncompleteRead(b"FICTIONAL_PRIVATE_RESPONSE"),
        ):
            with patch("s2019.urllib.request.build_opener") as opener:
                opener.return_value.open.side_effect = error
                result = s2019.s2019_snapshot(self.config, self.start, self.end)
            self.assertEqual(result, {"kind": "failed"})
            self.assertNotIn("FICTIONAL_PRIVATE_RESPONSE", json.dumps(summarize(result)))

    def test_ambiguous_login_failure_is_not_labeled_as_auth(self):
        for upstream, expected in (
            ((401, None, Message()), "auth-required"),
            ((403, None, Message()), "auth-required"),
            ((200, None, self.cookies()), "failed"),
            ((200, response(99), self.cookies()), "failed"),
            ((200, response(0), Message()), "failed"),
        ):
            calls = []

            def fetch(_request, _limit, calls=calls, upstream=upstream):
                calls.append(None)
                return upstream

            result = s2019.s2019_snapshot(self.config, self.start, self.end, transport=fetch)
            self.assertEqual(result, {"kind": expected})
            self.assertEqual(len(calls), 1)

    def test_upstream_errors_and_cookie_failures(self):
        def fetch(http, body):
            return s2019.s2019_snapshot(
                self.config,
                self.start,
                self.end,
                transport=lambda req, _: (
                    (200, response(0), self.cookies())
                    if req.get_method() == "POST"
                    else (http, body, Message())
                ),
            )

        for http, body, expected in [
            (200, response("14"), "limited"),
            (403, None, "auth-required"),
            (429, None, "limited"),
            (503, None, "failed"),
            (302, None, "failed"),
        ]:
            self.assertEqual(fetch(http, body), {"kind": expected})
        self.assertEqual(fetch(200, response("1"))["kind"], "partial")
        self.assertIsNone(s2019.session_header(Message()))
        bad_cookie = self.cookies()
        bad_cookie.add_header("Set-Cookie", "MSMSI=second_session")
        self.assertIsNone(s2019.session_header(bad_cookie))


if __name__ == "__main__":
    unittest.main()
