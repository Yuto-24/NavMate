"""Offline native-API fixtures; successful probes cannot authorize publication."""

import io
import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta, timezone
from http.client import BadStatusLine, IncompleteRead
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit

import pytest

from scripts.static_ops import probe_providers as p

ROOT = Path(__file__).parents[2]
NOW = datetime(2026, 10, 3, 12, tzinfo=UTC)
ENV = {
    "CLOUDFLARE_ACCOUNT_ID": "a" * 32,
    "VITE_FIREBASE_PROJECT_ID": "firebase-project",
    "GITHUB_REPOSITORY_OWNER": "owner",
    "GITHUB_REPOSITORY": "owner/repo",
    "STATIC_CLOUDFLARE_READ_TOKEN": "SECRET-CF",
    "STATIC_CLOUDFLARE_BILLING_READ_TOKEN": "SECRET-BILLING",
    "STATIC_GITHUB_READ_TOKEN": "SECRET-GH",
    "STATIC_GOOGLE_ACCESS_TOKEN": "SECRET-GCP",
}


def client(raw, requests=None):
    def open_request(request, **kwargs):
        if requests is not None:
            requests.append(request)
        response = io.BytesIO(raw)
        response.status = 200
        return response

    return p.Client(ENV, opener=SimpleNamespace(open=open_request))


@pytest.mark.parametrize(
    "raw", [b"null", b"[]", b"invalid", b'{"a":NaN}', b'{"a":1e999}', b'{"a":1,"a":2}']
)
def test_invalid_json_never_becomes_usage(raw):
    with pytest.raises(p.ProbeError):
        client(raw).get("github", "/repos/owner/repo/actions/cache/usage")


@pytest.mark.parametrize("status", [201, 204, 206, 304])
def test_non_200_response_cannot_become_complete_provider_evidence(status):
    response = io.BytesIO(b'{"active_caches_size_in_bytes":0}')
    response.status = status
    c = p.Client(ENV, opener=SimpleNamespace(open=lambda *a, **kw: response))
    with pytest.raises(p.ProbeError, match="unexpected_http_status"):
        c.get("github", "/repos/owner/repo/actions/cache/usage")


@pytest.mark.parametrize("code", [301, 302, 303, 307, 308])
def test_redirect_rejected_without_forwarding_credentials(code):
    with pytest.raises(p.ProbeError, match="redirect_rejected"):
        p.NoRedirect().redirect_request(None, None, code, "secret", {}, "https://evil.test")


@pytest.mark.parametrize(
    "error",
    [
        HTTPError("https://secret.test", 403, "SECRET", {}, io.BytesIO(b"SECRET")),
        URLError("SECRET"),
        TimeoutError("SECRET"),
        BadStatusLine("SECRET-provider-response"),
        IncompleteRead(b"SECRET-response-body"),
    ],
)
def test_network_errors_do_not_expose_response_or_credentials(error):
    def fail(*args, **kwargs):
        raise error

    c = p.Client(ENV, opener=SimpleNamespace(open=fail))
    with pytest.raises(p.ProbeError) as result:
        c.get("github", "/repos/owner/repo")
    assert "SECRET" not in str(result.value)
    assert "secret.test" not in str(result.value)


def denial_body(reason, domain="googleapis.com"):
    info = {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "domain": domain,
            "reason": reason, "metadata": {"consumer": "SECRET\n::warning::", "service": "PRIVATE"}}
    return json.dumps({"error": {
        "code": 403, "status": "PERMISSION_DENIED", "message": "SECRET|<script>",
        "details": [{"@type": "type.googleapis.com/google.rpc.Help", "url": "PRIVATE"}, info],
    }}).encode()


@pytest.mark.parametrize(("reason", "label"), [
    ("SERVICE_DISABLED", " / サービス無効"),
    ("IAM_PERMISSION_DENIED", " / 権限不足"),
    ("USER_PROJECT_DENIED", " / 権限不足"),
    ("BILLING_DISABLED", " / 課金関連"),
    ("ACCESS_TOKEN_SCOPE_INSUFFICIENT", " / スコープ不足"),
    ("CONSUMER_INVALID", " / 利用側プロジェクト関連"),
    ("SECURITY_POLICY_VIOLATED", ""),
    ("CONSUMER_SUSPENDED", " / 利用側プロジェクト関連"),
    ("RATE_LIMIT_EXCEEDED", ""),
    ("ACCESS_TOKEN_EXPIRED", ""),
    ("SERVICE_DISABLED\n::warning::SECRET|<script>", ""),
], ids=[f"case-{i}" for i in range(11)])
def test_summary_google_denial_is_fixed_per_check(monkeypatch, capsys, reason, label):
    domain = "iam.googleapis.com" if reason == "IAM_PERMISSION_DENIED" else "googleapis.com"
    out, rows = denied_summary(monkeypatch, capsys, [denial_body(reason, domain)] * 3)
    assert all(row.endswith(f"| UNKNOWN (HTTP_403{label}) |") for row in rows[:4])
    assert "Firebase 課金 UNKNOWN (HTTP_403 / サービス無効)" in out
    assert out.count("HTTP_403 /") == (5 if label else 1)
    assert reason not in out


@pytest.mark.parametrize("extra", [{}, {"details": []}], ids=["absent", "empty"])
def test_summary_monitoring_denials_with_verified_spark(monkeypatch, capsys, extra):
    error = {"code": 403, "status": "PERMISSION_DENIED", **extra,
             "message": "SECRET principal PRIVATE SERVICE_DISABLED\n::warning::"}
    out, rows = denied_summary(monkeypatch, capsys, [
        json.dumps({"error": error}).encode(),
        denial_body("CONSUMER_INVALID"),
        denial_body("SERVICE_DISABLED"),
    ], spark=True)
    assert "Firebase 課金 無効（Spark）" in out
    assert "CONSUMER_INVALID" not in out
    limits = ("50,000", "20,000", "20,000", "1,073,741,824")
    labels = ("アクセス拒否", "アクセス拒否", "利用側プロジェクト関連", "サービス無効")
    for row, limit, label in zip(rows[:4], limits, labels, strict=True):
        assert row.endswith(
            f"| UNKNOWN | {limit} | UNKNOWN | UNKNOWN | UNKNOWN (HTTP_403 / {label}) |"
        )


def status_body(message, **fields):
    return json.dumps({"error": {"code": 403, "status": "PERMISSION_DENIED",
                                 "message": message, **fields}}).encode()


def test_summary_monitoring_message_exact_matches(monkeypatch, capsys):
    out, rows = denied_summary(monkeypatch, capsys, [
        status_body("Billing check failed for project " + ENV["VITE_FIREBASE_PROJECT_ID"]),
        status_body("Request had insufficient authentication scopes.", details=[]),
        status_body("Billing account disabled"),
    ], spark=True)
    assert "Firebase 課金 無効（Spark）" in out
    labels = ("課金関連", "課金関連", "スコープ不足", "課金関連")
    for row, label in zip(rows[:4], labels, strict=True):
        assert row.endswith(f"| UNKNOWN | UNKNOWN | UNKNOWN (HTTP_403 / {label}) |")


def test_summary_monitoring_message_never_overrides_details(monkeypatch, capsys):
    def body(reason):
        error = json.loads(denial_body(reason))["error"]
        error["message"] = "Billing account disabled"
        return json.dumps({"error": error}).encode()

    _, rows = denied_summary(monkeypatch, capsys, [
        body("SERVICE_DISABLED"),
        body("SECRET"),
        status_body("Billing account disabled", details={}),
    ], spark=True)
    assert all(row.endswith("UNKNOWN (HTTP_403 / サービス無効) |") for row in rows[:2])
    assert all(row.endswith("UNKNOWN (HTTP_403) |") for row in rows[2:4])


@pytest.mark.parametrize("message", [
    "Billing account disabled\n::warning::SECRET",
    " Billing account disabled",
    "billing account disabled",
    "Billing check failed for project other-project",
    "Billing check failed for project firebase-project-extra",
    "Request had insufficient authentication scopes",
    "Request had insufficient authentication scopes.\x00",
    "Billing account disabl\u0435d",
    {"message": "Billing account disabled"},
    ["Billing account disabled"],
    None,
], ids=[f"near-miss-{i}" for i in range(11)])
def test_summary_monitoring_message_rejects_near_matches(monkeypatch, capsys, message):
    out, rows = denied_summary(monkeypatch, capsys, [status_body(message)] * 3, spark=True)
    assert all(row.endswith("UNKNOWN (HTTP_403 / アクセス拒否) |") for row in rows[:4])
    if isinstance(message, str):
        assert message not in out


def denied_summary(monkeypatch, capsys, bodies, *, spark=False):
    from scripts.static_ops import collection_gate as gate

    project = ENV["VITE_FIREBASE_PROJECT_ID"]
    calls = []
    monitoring = iter(bodies)

    def open_request(request, **kwargs):
        url = urlsplit(request.full_url)
        calls.append(url.hostname)
        if url.hostname == "firebase.googleapis.com":
            data = {"projectId": project, "projectNumber": "987654321",
                    "state": "ACTIVE", "name": f"projects/{project}"}
        elif spark and url.hostname == "cloudbilling.googleapis.com":
            data = {"projectId": project, "billingEnabled": False}
        elif url.path.endswith("/databases"):
            data = {"databases": [{"name": f"projects/{project}/databases/(default)",
                                   "locationId": "nam5", "freeTier": True,
                                   "type": "FIRESTORE_NATIVE"}]}
        elif url.path.endswith("/cache/usage"):
            data = {"full_name": "owner/repo", "active_caches_size_in_bytes": 1024**3}
        else:
            body = next(monitoring) if url.path.endswith("/timeSeries") else denial_body(
                "SERVICE_DISABLED"
            )
            raise HTTPError(request.full_url, 403, "SECRET", {}, io.BytesIO(body))
        response = io.BytesIO(json.dumps(data).encode())
        response.status = 200
        return response

    monkeypatch.setattr(p, "build_opener", lambda *_: SimpleNamespace(open=open_request))
    monkeypatch.setattr(gate, "datetime", SimpleNamespace(now=lambda tz: NOW))
    env = {**ENV, "STATIC_ACTIONS_READ_TOKEN": "SECRET"}
    monkeypatch.setattr(gate, "os", SimpleNamespace(environ=env))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *_: {
        "checks": [{"source": source, "status": "verified"} for source in ("github", "firestore")],
    })
    monkeypatch.setattr(sys, "argv", ["collection_gate.py", "--summary"])
    with pytest.raises(SystemExit) as stopped:
        gate.main()
    out, err = capsys.readouterr()
    assert stopped.value.code == 1 and "BLOCKED" in out and not err
    assert calls == ["firebase.googleapis.com", "cloudbilling.googleapis.com",
                     "firestore.googleapis.com", *(["monitoring.googleapis.com"] * 3),
                     "api.github.com", "api.github.com", *(["api.cloudflare.com"] * 4)]
    rows = [line for line in out.splitlines() if line.startswith("| Firestore ")]
    assert len(rows) == 5
    assert "NOT_COLLECTED" in rows[4]
    assert "1,073,741,824 | 10,737,418,240 | 10.00%" in out
    assert "Pages 取得状態 UNKNOWN (HTTP_403)" in out
    assert not any(value in out for value in (
        "SERVICE_DISABLED", "SECRET", "PRIVATE", "googleapis.com", project,
        "987654321", "owner/repo", "a" * 32, "::warning::", "<script>", "ErrorInfo",
        "PERMISSION_DENIED", "metadata", "principal",
        "Billing account", "Billing check", "insufficient authentication", "other-project",
    ))
    return out, rows


@pytest.mark.parametrize("body", [
    b'{"error":{"code":403,"status":"PERMISSION_DENIED"}}',
    denial_body("CONSUMER_INVALID"),
    status_body("Billing account disabled"),
], ids=["status", "consumer", "message"])
def test_monitoring_labels_do_not_apply_to_billing(body):
    def fail(*args, **kwargs):
        raise HTTPError("https://secret.test", 403, "SECRET", {}, io.BytesIO(body))

    c = p.Client(ENV, opener=SimpleNamespace(open=fail), google_diagnostics=True)
    with pytest.raises(p.ProbeError) as caught:
        c.get("billing", "/fixture")
    assert str(caught.value) == caught.value.summary_code == "http_403"


@pytest.mark.parametrize(("endpoint", "code"), [
    ("metricDescriptors", "google_billing"),
    ("timeSeries/extra", "google_denied"),
])
def test_monitoring_message_requires_exact_endpoint(endpoint, code, capsys):
    def fail(*args, **kwargs):
        body = status_body("Billing check failed for project firebase-project")
        raise HTTPError("https://secret.test", 403, "SECRET", {}, io.BytesIO(body))

    c = p.Client(ENV, opener=SimpleNamespace(open=fail), google_diagnostics=True)
    with pytest.raises(p.ProbeError) as caught:
        c.get("monitoring", f"/v3/projects/firebase-project/{endpoint}")
    assert str(caught.value) == "http_403"
    assert caught.value.summary_code == code
    assert capsys.readouterr() == ("", "")


@pytest.mark.parametrize("case", [
    "invalid", "foreign", "wrong_type", "wrong_status", "duplicate", "conflicting",
    "missing", "object", "oversized", "timeout", "expired", "deep",
    "no_status", "no_code", "bad_status", "null_details", "foreign_consumer", "long_reason",
    "duplicate_message", "oversized_message",
])
def test_untrusted_google_denial_stays_unknown(case, capsys):
    from scripts.static_ops import quota_summary

    payload = json.loads(denial_body("SERVICE_DISABLED"))
    error = payload["error"]
    error["message"] = "Billing account disabled"
    info = error["details"][-1]
    if case == "foreign":
        info["domain"] = "googleapis.com.evil.test"
    if case == "wrong_type":
        info["@type"] += ".SECRET"
    if case == "wrong_status":
        error["code"] = 429
    if case == "conflicting":
        error["details"].append({**info, "reason": "BILLING_DISABLED"})
    if case == "missing":
        del info["reason"]
    if case == "object":
        info["reason"] = {"SECRET": "SERVICE_DISABLED"}
    if case == "no_status":
        del error["status"], error["details"]
    if case == "no_code":
        del error["code"], error["details"]
    if case == "bad_status":
        del error["details"]
        error["status"] += "\n::warning::SECRET"
    if case == "null_details":
        error["details"] = None
    if case == "foreign_consumer":
        info.update(domain="iam.googleapis.com", reason="CONSUMER_INVALID")
    if case == "long_reason":
        info["reason"] = "CONSUMER_INVALID" + "SECRET" * 2000
    raw = json.dumps(payload).encode()
    if case == "invalid":
        raw = b"SECRET\xff"
    if case == "duplicate":
        raw = raw.replace(b'"reason":', b'"reason":"SECRET","reason":')
    if case == "duplicate_message":
        raw = status_body("Billing account disabled").replace(
            b'"message":', b'"message":"SECRET","message":'
        )
    if case == "oversized_message":
        raw = status_body("Billing account disabled") + b" " * p.MAX_DENIAL_BYTES
    if case == "oversized":
        raw += b" " * p.MAX_DENIAL_BYTES
    if case == "deep":
        raw = b"[" * 2000 + raw + b"]" * 2000
    now = [0]
    sizes = []

    class Body(io.BytesIO):
        def read1(self, size):
            if case == "timeout":
                raise TimeoutError("SECRET")
            if case == "expired":
                now[0] += 181
            chunk = super().read1(min(128, size))
            sizes.append(len(chunk))
            return chunk

    def fail(*args, **kwargs):
        raise HTTPError("https://secret.test", 403, "SECRET", {}, Body(raw))

    c = p.Client(ENV, opener=SimpleNamespace(open=fail), google_diagnostics=True,
                 clock=lambda: now[0])
    with pytest.raises(p.ProbeError) as caught:
        c.get("monitoring", "/v3/projects/firebase-project/timeSeries")
    assert str(caught.value) == "http_403"
    assert quota_summary.reason(caught.value.summary_code) == "HTTP_403"
    assert capsys.readouterr() == ("", "")
    assert sum(sizes) <= p.MAX_DENIAL_BYTES + 1
    if case == "expired":
        assert len(sizes) == 1


@pytest.mark.parametrize(("service", "status", "summary"), [
    ("billing", 403, False), ("monitoring", 429, True), ("github", 403, True),
    ("cloudflare", 403, True),
])
def test_only_summary_google_403_reads_the_error_body(service, status, summary):
    class Unreadable(io.BytesIO):
        def read1(self, size):
            pytest.fail("unexpected read")

    def fail(*args, **kwargs):
        raise HTTPError("https://secret.test", status, "SECRET", {}, Unreadable())

    c = p.Client(ENV, opener=SimpleNamespace(open=fail), google_diagnostics=summary)
    with pytest.raises(p.ProbeError) as caught:
        c.get(service, "/fixture")
    assert str(caught.value) == caught.value.summary_code == f"http_{status}"


def test_request_is_bound_to_provider_and_budgeted():
    requests = []
    c = client(b"{}", requests)
    c.get("github", "/repos/owner/repo", {"month": 10})
    assert requests[0].full_url == "https://api.github.com/repos/owner/repo?month=10"
    assert requests[0].get_method() == "GET"
    assert requests[0].get_header("Authorization") == "Bearer SECRET-GH"
    assert requests[0].get_header("X-github-api-version") == "2026-03-10"
    c.requests = p.MAX_REQUESTS
    with pytest.raises(p.ProbeError, match="budget"):
        c.get("github", "/repos/owner/repo")
    assert len(requests) == 1


@pytest.mark.parametrize(
    "path", ["//evil.test", "https://evil.test", "/a?secret=x", "/a#x", "/a\nb"]
)
def test_unsafe_paths_never_send_credentials(path):
    requests = []
    with pytest.raises(p.ProbeError, match="invalid_path"):
        client(b"{}", requests).get("github", path)
    assert requests == []


def test_oversize_and_deadline_fail_closed(monkeypatch):
    monkeypatch.setattr(p, "MAX_BYTES", 10)
    with pytest.raises(p.ProbeError, match="too_large"):
        client(b"x" * 11).get("github", "/repos/owner/repo")
    c = client(b"{}")
    c.clock = lambda: c.deadline + 1
    with pytest.raises(p.ProbeError, match="budget"):
        c.get("github", "/repos/owner/repo")


@pytest.fixture
def planned_inventory_client():
    now, sent, waits = [0.0], [], []

    def sleep(seconds):
        waits.append(seconds)
        now[0] += seconds

    def open_request(request, timeout):
        sent.append(now[0])
        assert request.get_method() == "GET" and 0 < timeout <= 15
        response = io.BytesIO(b'{}')
        response.status = 200
        return response

    c = p.Client(ENV, opener=SimpleNamespace(open=open_request), clock=lambda: now[0], sleep=sleep)
    c.get("cloudflare", "/project")
    return c, now, sent, waits


def test_inventory_plan_has_exact_request_bound_and_paces_beyond_old_deadline(
    planned_inventory_client,
):
    c, now, sent, waits = planned_inventory_client
    c.plan_inventory(401)
    for _ in range(401):
        c.get("cloudflare", "/project")
    assert now[0] == 200.5 > 180
    assert c.requests == c.request_limit == 402
    assert all(later - earlier >= 0.5 for earlier, later in zip(sent, sent[1:], strict=False))
    assert len(waits) == 401
    with pytest.raises(p.ProbeError, match="request_budget_exhausted"):
        c.get("cloudflare", "/project")
    assert len(sent) == 402


@pytest.mark.parametrize("count", [0, -1, True, "1", 1.0, 2**63])
def test_inventory_budget_rejects_invalid_reservation(planned_inventory_client, count):
    c, _, sent, _ = planned_inventory_client
    with pytest.raises(p.ProbeError, match="invalid_inventory_budget"):
        c.plan_inventory(count)
    assert c.request_limit == p.MAX_REQUESTS and len(sent) == 1


@pytest.mark.parametrize("condition", ["replan", "expired", "exhausted"])
def test_inventory_budget_cannot_restart_or_extend_failed_observation(
    planned_inventory_client, condition,
):
    c, now, sent, _ = planned_inventory_client
    if condition == "replan":
        c.plan_inventory(10)
    elif condition == "expired":
        now[0] = c.deadline
    else:
        c.requests = p.MAX_REQUESTS + 1
    with pytest.raises(p.ProbeError, match="invalid_inventory_budget"):
        c.plan_inventory(100)
    assert len(sent) == 1


def test_planned_inventory_enforces_per_response_wall_time(planned_inventory_client):
    c, now, _, _ = planned_inventory_client
    c.plan_inventory(100)

    class SlowResponse(io.BytesIO):
        status = 200

        def read1(self, size):
            now[0] += 8  # Keep each read below the socket timeout, exceed total response time.
            return b' '

    c.opener = SimpleNamespace(open=lambda *args, **kwargs: SlowResponse())
    with pytest.raises(p.ProbeError, match="request_budget_exhausted"):
        c.get("cloudflare", "/project")
    assert now[0] < c.deadline


def test_planned_inventory_preserves_size_and_total_deadline_limits(
    planned_inventory_client, monkeypatch,
):
    c, now, sent, _ = planned_inventory_client
    c.plan_inventory(2)
    monkeypatch.setattr(p, "MAX_BYTES", 1)
    with pytest.raises(p.ProbeError, match="response_too_large"):
        c.get("cloudflare", "/project")
    now[0] = c.deadline
    with pytest.raises(p.ProbeError, match="request_budget_exhausted"):
        c.get("cloudflare", "/project")
    assert len(sent) == 2


@pytest.mark.parametrize("phase", ["eof", "decode"])
def test_planned_inventory_cannot_accept_response_after_deadline(
    planned_inventory_client, monkeypatch, phase,
):
    c, now, _, _ = planned_inventory_client

    class Response(io.BytesIO):
        status = 200

        def read1(self, size):
            now[0] += 8 if phase == "eof" else 0
            return super().read1(size)

    if phase == "decode":
        decode = p.strict_json

        def slow_decode(raw):
            now[0] += 16
            return decode(raw)

        monkeypatch.setattr(p, "strict_json", slow_decode)
    c.opener = SimpleNamespace(open=lambda *a, **kw: Response(b'{}'))
    c.plan_inventory(100)
    with pytest.raises(p.ProbeError, match="request_budget_exhausted"):
        c.get("cloudflare", "/project")


def test_missing_credentials_does_not_attempt_network():
    def fail(*args, **kwargs):
        pytest.fail("network called without credentials")

    c = p.Client({}, opener=SimpleNamespace(open=fail))
    result = p.probe({k: v for k, v in ENV.items() if "TOKEN" not in k}, NOW, c)
    assert {x["status"] for x in result["checks"]} == {"missing_credential"}
    assert result["status"] == "BLOCKED"


@pytest.mark.parametrize(
    "accounts,expected",
    [
        ([], "accounts_empty"),
        ([{"workersInvocationsAdaptive": []}], "invocations_empty"),
        (None, "invalid_shape"),
        ({}, "invalid_shape"),
        ([{"workersInvocationsAdaptive": None}], "invalid_shape"),
        ([{"workersInvocationsAdaptive": {}}], "invalid_shape"),
        ([{}, {}], "ambiguous_scope"),
    ],
)
def test_no_cloudflare_data_is_not_zero(accounts, expected):
    raw = {"data": {"viewer": {"accounts": accounts}}, "errors": None}
    with pytest.raises(p.ProbeError, match=expected):
        p.check_workers(client(json.dumps(raw).encode()), "a" * 32, NOW)


@pytest.mark.parametrize("rows", [
    [None], [{}], [{"sum": None}], [{"sum": {}}],
    [{"sum": {"requests": True}}], [{"sum": {"requests": -1}}],
    [{"sum": {"requests": "0"}}], [{"sum": {"requests": 0}}] * 2,
])
def test_workers_malformed_nonempty_data_is_not_reachability(rows):
    raw = {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": rows}]}}}
    result = p.probe(
        ENV, NOW, client(json.dumps(raw).encode()), only="cloudflare_worker_invocations",
    )
    assert result["checks"] == [
        {"check": "cloudflare_worker_invocations", "status": "invalid_shape"},
    ]
    assert result["status"] == "BLOCKED"


@pytest.mark.parametrize("value", [0, 1, 1.5])
def test_workers_valid_analytics_is_not_quota_and_query_remains_one_utc_day_read(value):
    calls = []
    raw = {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": [
        {"sum": {"requests": value}, "private": "SECRET"},
    ]}]}}}
    local_now = NOW.astimezone(timezone(timedelta(hours=9)))
    result = p.probe(ENV, local_now, client(json.dumps(raw).encode(), calls),
                     only="cloudflare_worker_invocations")
    assert len(calls) == 1
    query = json.loads(calls[0].data)
    assert query["variables"] == {
        "account": ENV["CLOUDFLARE_ACCOUNT_ID"],
        "start": NOW.replace(hour=0, minute=0, second=0, microsecond=0).isoformat(),
        "end": NOW.isoformat(),
    }
    assert "workersInvocationsAdaptive(limit: 1" in query["query"]
    assert "scriptName" not in query["query"] and "dimensions" not in query["query"]
    assert result["checks"][0]["status"] == "reachable_not_evidence"
    assert result["status"] == "BLOCKED"
    assert "metrics" not in result and "plans" not in result and "limits_checked_at" not in result
    assert "SECRET" not in json.dumps(result)


def test_workers_naive_time_fails_before_request():
    calls = []
    with pytest.raises(p.ProbeError, match="invalid_observation_time"):
        p.check_workers(client(b"{}", calls), "a" * 32, NOW.replace(tzinfo=None))
    assert calls == []


def worker_settings_response(**changes):
    settings = {
        "enabled": True, "availableFields": ["sum_requests", "PRIVATE_FIELD"],
        "maxDuration": 86400, "notOlderThan": 86400,
        "maxPageSize": 100, "maxNumberOfFields": 30,
        "private": "SECRET",
    }
    settings.update(changes)
    return {"data": {"viewer": {"accounts": [{"settings": {
        "workersInvocationsAdaptive": settings,
    }}]}}}


@pytest.mark.parametrize("changes,expected", [
    ({}, "settings_compatible_not_quota_evidence"),
    ({"enabled": False}, "dataset_disabled"),
    ({"availableFields": []}, "required_field_unavailable"),
    ({"availableFields": ["requests"]}, "required_field_unavailable"),
    ({"maxDuration": 43199}, "window_not_supported"),
    ({"notOlderThan": 43199}, "window_not_supported"),
    ({"maxDuration": 43200, "notOlderThan": 43200}, "settings_compatible_not_quota_evidence"),
    ({"maxPageSize": 0}, "query_limits_not_supported"),
    ({"maxNumberOfFields": 0}, "query_limits_not_supported"),
    ({"enabled": 1}, "settings_invalid"),
    ({"availableFields": None}, "settings_invalid"),
    ({"availableFields": [None]}, "settings_invalid"),
])
def test_worker_settings_one_read_has_only_fixed_statuses(changes, expected):
    calls = []
    raw = worker_settings_response(**changes)
    result = p.probe(ENV, NOW, client(json.dumps(raw).encode(), calls),
                     only="cloudflare_worker_settings")
    assert len(calls) == 1
    payload = json.loads(calls[0].data)
    assert payload["variables"] == {"account": ENV["CLOUDFLARE_ACCOUNT_ID"]}
    assert "settings { workersInvocationsAdaptive" in payload["query"]
    assert "sum {" not in payload["query"] and "mutation" not in payload["query"]
    assert result["checks"] == [{"check": "cloudflare_worker_settings", "status": expected}]
    assert result["status"] == "BLOCKED"
    output = json.dumps(result)
    assert all(value not in output for value in ("SECRET", "PRIVATE_FIELD", "86400", "maxPageSize"))
    assert all(key not in result for key in ("metrics", "plans", "limits_checked_at"))


@pytest.mark.parametrize(
    "field", ["maxDuration", "notOlderThan", "maxPageSize", "maxNumberOfFields"]
)
@pytest.mark.parametrize("value", [None, True, -1, "86400", 86400.0])
def test_worker_settings_invalid_limits_are_not_defaults(field, value):
    raw = worker_settings_response(**{field: value})
    with pytest.raises(p.ProbeError, match="settings_invalid"):
        p.check_worker_settings(client(json.dumps(raw).encode()), "a" * 32, NOW)


@pytest.mark.parametrize("accounts,expected", [
    ([], "accounts_empty"), ([{}, {}], "ambiguous_scope"),
    (None, "settings_invalid"), ([{}], "settings_invalid"),
    ([{"settings": {"workersInvocationsAdaptive": None}}], "settings_invalid"),
])
def test_worker_settings_missing_account_or_metadata_never_implies_availability(accounts, expected):
    raw = {"data": {"viewer": {"accounts": accounts}}}
    with pytest.raises(p.ProbeError, match=expected):
        p.check_worker_settings(client(json.dumps(raw).encode()), "a" * 32, NOW)


def test_worker_settings_utc_window_keeps_fractional_seconds_and_rejects_naive_time():
    raw = worker_settings_response(maxDuration=43200)
    local_now = NOW.replace(microsecond=1).astimezone(timezone(timedelta(hours=14)))
    assert p.check_worker_settings(client(json.dumps(raw).encode()), "a" * 32, local_now) == (
        "window_not_supported"
    )
    calls = []
    with pytest.raises(p.ProbeError, match="invalid_observation_time"):
        p.check_worker_settings(client(b"{}", calls), "a" * 32, NOW.replace(tzinfo=None))
    assert calls == []


def test_graphql_error_and_mutation_rejected():
    with pytest.raises(p.ProbeError, match="provider_error"):
        p.check_workers(client(b'{"errors":[{"message":"SECRET"}]}'), "a" * 32, NOW)
    with pytest.raises(p.ProbeError, match="mutation"):
        client(b"{}").get("cloudflare", "/client/v4/graphql", graphql={"query": "mutation x {}"})


@pytest.mark.parametrize(
    "response,expected",
    [
        ({}, "no_data"),
        ({"timeSeries": []}, "no_data"),
        ({"timeSeries": [{}], "nextPageToken": "SECRET"}, "incomplete_page"),
        (
            {"timeSeries": [{}], "executionErrors": [{"message": "SECRET"}]},
            "partial_provider_error",
        ),
    ],
)
def test_firestore_missing_or_partial_is_not_spark_exception(response, expected):
    with pytest.raises(p.ProbeError, match=expected):
        p.check_series(
            client(json.dumps(response).encode()),
            "firebase-project",
            "document/read_ops_count",
            NOW,
        )


def test_firestore_query_uses_current_pacific_day_and_project_filter():
    requests = []
    c = client(b'{"timeSeries":[{}]}', requests)
    p.check_series(c, "firebase-project", "document/read_ops_count", NOW)
    from urllib.parse import parse_qs, urlsplit

    query = parse_qs(urlsplit(requests[0].full_url).query)
    assert query["interval.startTime"] == ["2026-10-03T00:00:00-07:00"]
    assert 'project = "firebase-project"' in query["filter"][0]
    assert query["interval.endTime"] == [NOW.isoformat()]
    assert 'resource.type = "firestore.googleapis.com/Database"' in query["filter"][0]


@pytest.mark.parametrize("enabled", [None, 0, "false", True])
def test_billing_requires_explicit_boolean_false(enabled):
    c = client(json.dumps({"projectId": "firebase-project", "billingEnabled": enabled}).encode())
    with pytest.raises(p.ProbeError):
        p.check_billing(c, "firebase-project")


def test_github_gross_discount_net_never_infer_shared_allowance_or_publish_rows():
    # This proves API access only. 0.02 gross with 0 net is not a confirmed bill;
    # nor does net=0 prove included allowance rather than promotional credit.
    response = {
        "usageItems": [
            {
                "product": "Actions",
                "sku": "UNVERIFIED-SKU",
                "grossAmount": 0.02,
                "discountAmount": 0.02,
                "netAmount": 0,
                "repositoryName": "SECRET-private-repo",
            }
        ]
    }
    requests = []
    status = p.check_github_billing(client(json.dumps(response).encode(), requests), "owner", NOW)
    assert status == "reachable_not_evidence"
    assert "SECRET" not in status
    assert "year=2026&month=10" in requests[0].full_url


def test_probe_continues_independent_providers_and_never_returns_report():
    class Fake:
        def get(self, service, *args, **kwargs):
            if service == "cloudflare":
                assert "/billing/history" not in args[0]
                raise p.ProbeError("http_403")
            if service == "billing":
                return {"projectId": "firebase-project", "billingEnabled": False}
            if service == "monitoring":
                return {"timeSeries": [{}], "metricDescriptors": [{}]}
            return {"active_caches_size_in_bytes": 0, "max_cache_size_gb": 10, "usageItems": [{}]}

    result = p.probe(ENV, NOW, Fake())
    assert len(result["checks"]) == 13
    assert result["checks"][-1]["status"] == "reachable_not_evidence"
    assert result["status"] == "BLOCKED"
    assert "metrics" not in result and "plans_observed_at" not in result
    assert "limits_checked_at" not in result
    assert "SECRET" not in json.dumps(result)


def test_cli_always_nonzero_even_with_old_report_available():
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts/static_ops/probe_providers.py")],
        env={"STATIC_QUOTA_REPORT": '{"plans":{"automatic_billing":false}}'},
        text=True,
        capture_output=True,
    )
    assert result.returncode == 1
    assert result.stderr == ""
    assert json.loads(result.stdout)["status"] == "BLOCKED"


def test_deep_json_does_not_abort_remaining_probes():
    with pytest.raises(p.ProbeError, match="invalid_json"):
        p.strict_json(b'{"nested":' + b"[" * 10000 + b"0" + b"]" * 10000 + b"}")


def test_probe_queries_documented_database_metrics_without_guessing_outbound():
    queries = []

    class Fake:
        def get(self, service, path, query=None, **kwargs):
            if service == "monitoring" and path.endswith("/timeSeries"):
                queries.append(query["filter"])
                return {"timeSeries": [{}]}
            raise p.ProbeError("missing_credential")

    result = p.probe(ENV, NOW, Fake())
    assert len(queries) == 4
    for metric in (
        "document/read_ops_count",
        "document/write_ops_count",
        "document/delete_ops_count",
        "storage/data_and_index_storage_bytes",
    ):
        assert any(f'"firestore.googleapis.com/{metric}"' in query for query in queries)
    assert all('resource.type = "firestore.googleapis.com/Database"' in query for query in queries)
    assert result["status"] == "BLOCKED"


@pytest.mark.parametrize("name", p.CHECKS)
def test_selected_probe_cannot_read_another_provider_or_billing(name):
    calls = []

    class Fake:
        def get(self, service, path, *args, **kwargs):
            calls.append((service, path))
            raise p.ProbeError("http_403")

    result = p.probe(ENV, NOW, Fake(), only=name)
    assert len(calls) == 1
    assert result["checks"] == [{"check": name, "status": "http_403"}]
    assert result["status"] == "BLOCKED"
    if name != "github_billing_usage":
        assert "settings/billing" not in calls[0][1]


def test_unknown_probe_is_rejected_before_network():
    with pytest.raises(p.ProbeError, match="unknown_check"):
        p.probe(ENV, NOW, only="https://arbitrary.test")


def test_only_public_cache_usage_can_be_requested_without_a_token():
    requests = []
    api = p.Client({}, opener=client(b"{}", requests).opener, public_cache=True)
    api.get("github", "/repos/owner/repo/actions/cache/usage")
    assert requests[0].get_header("Authorization") is None
    for path in ("/repos/owner/repo/actions/cache/storage-limit",
                 "/users/owner/settings/billing/usage/summary", "/repos/owner/repo"):
        with pytest.raises(p.ProbeError, match="missing_credential"):
            api.get("github", path)
    assert len(requests) == 1


def test_quota_project_only_for_verified_firebase_request():
    requests = []
    c = client(b"{}", requests)
    c.get("firebase", "/v1beta1/projects/firebase-project")
    c.get("github", "/repos/owner/repo/actions/cache/usage")
    assert requests[0].get_header("X-goog-user-project") == "firebase-project"
    assert not requests[1].has_header("X-goog-user-project")
    with pytest.raises(p.ProbeError, match="invalid_scope"):
        c.get("firebase", "/v1beta1/projects/another-project")
    assert len(requests) == 2


@pytest.mark.parametrize("change, expected", [
    ({}, "reachable_not_evidence"),
    ({"BillingAccountId": "other"}, "invalid_scope"),
    ({"ConsumedQuantity": False}, "invalid_shape"),
    ({"ConsumedQuantity": -1}, "invalid_shape"),
    ({"ConsumedUnit": ""}, "invalid_shape"),
    ({"x_BillableMetricId": None}, "invalid_shape"),
])
def test_single_account_billing_probe_redacts_rows(change, expected):
    account = ENV["CLOUDFLARE_ACCOUNT_ID"]
    row = {
        "BillingAccountId": account, "ConsumedQuantity": 198234, "ConsumedUnit": "Requests",
        "x_BillableMetricId": "PRIVATE", "ChargePeriodStart": "2026-10-01T00:00:00Z",
        "ChargePeriodEnd": "2026-10-02T00:00:00Z",
    }
    calls = []
    raw = json.dumps({"success": True, "result": [row, {**row, **change}]}).encode()
    result = p.probe(ENV, NOW, client(raw, calls), only="cloudflare_billable_usage")
    assert len(calls) == 1 and calls[0].get_method() == "GET"
    assert calls[0].full_url == (
        f"https://api.cloudflare.com/client/v4/accounts/{account}/billable/usage"
    )
    assert result["checks"] == [{"check": "cloudflare_billable_usage", "status": expected}]
    assert result["status"] == "BLOCKED"
    assert all(x not in json.dumps(result) for x in ("198234", "PRIVATE", account, "SECRET"))


@pytest.mark.parametrize("change,expected", [
    ({}, "reachable_not_evidence"),
    ({"amount": True}, "invalid_shape"),
    ({"amount_to_pay": None}, "invalid_shape"),
    ({"invoice_id": ""}, "invalid_shape"),
    ({"status": None}, "invalid_shape"),
    ({"currency": " "}, "invalid_shape"),
    ({"occurred_at": "not-a-date"}, "invalid_shape"),
    ({"occurred_at": "2026-01-01T00:00:00"}, "invalid_shape"),
])
def test_billing_history_probe_is_one_redacted_sample(change, expected, monkeypatch, capsys):
    calls = []
    row = {
        "invoice_id": "PRIVATE-ID", "hosted_invoice_url": "https://example.org/PRIVATE",
        "status": "PRIVATE-STATUS", "description": "PRIVATE", "currency": "USD",
        "occurred_at": "2026-01-01T00:00:00Z", "amount": 817.25, "amount_to_pay": 0,
        **change,
    }
    raw = json.dumps({"success": True, "result": [row]}).encode()
    fake = client(raw, calls)
    monkeypatch.setattr(p, "Client", lambda env: fake)
    monkeypatch.setattr(p.os, "environ", ENV)
    monkeypatch.setattr(sys, "argv", ["probe", "--check", "cloudflare_billing_history"])
    with pytest.raises(SystemExit) as exit_info:
        p.main()
    out, err = capsys.readouterr()
    assert exit_info.value.code == 1 and not err
    assert len(calls) == 1 and calls[0].get_method() == "GET"
    account = ENV["CLOUDFLARE_ACCOUNT_ID"]
    assert calls[0].full_url == (
        f"https://api.cloudflare.com/client/v4/accounts/{account}/billing/history?page=1&per_page=1"
    )
    assert calls[0].get_header("Authorization") == "Bearer SECRET-BILLING"
    assert not any(x in out for x in ("817.25", "PRIVATE", "USD", account, "SECRET", "https://"))
    result = json.loads(out)
    assert result["status"] == "BLOCKED"
    assert result["checks"] == [{"check": "cloudflare_billing_history", "status": expected}]


@pytest.mark.parametrize("response,expected", [
    ({"success": True, "result": []}, "no_data"),
    ({"success": False, "result": []}, "provider_error"),
    ({"success": True, "errors": [{"message": "PRIVATE"}], "result": []}, "provider_error"),
    ({"success": True, "result": [{}, {}]}, "invalid_shape"),
])
def test_billing_history_missing_or_failed_sample(response, expected):
    fake = client(json.dumps(response).encode())
    result = p.probe(ENV, NOW, fake, only="cloudflare_billing_history")
    assert result["status"] == "BLOCKED"
    assert result["checks"][0]["status"] == expected
    assert "PRIVATE" not in json.dumps(result)


def test_repository_token_is_scoped_to_target_cache_reads_and_never_personal_usage():
    requests = []
    env = {**ENV, "STATIC_ACTIONS_READ_TOKEN": "AUTO"}
    api = p.Client(env, opener=client(b"{}", requests).opener)
    for suffix in ("usage", "storage-limit"):
        api.get("github", f"/repos/owner/repo/actions/cache/{suffix}")
        assert requests[-1].get_header("Authorization") == "Bearer AUTO"
    for path in ("/users/owner/settings/billing/usage/summary",
                 "/repos/owner/other/actions/cache/usage", "/repos/owner/repo/actions/artifacts"):
        api.get("github", path)
        assert requests[-1].get_header("Authorization") == "Bearer SECRET-GH"
    del env["STATIC_GITHUB_READ_TOKEN"]
    with pytest.raises(p.ProbeError, match="missing_credential"):
        api.get("github", "/users/owner/settings/billing/usage/summary")
    assert len(requests) == 5


def test_cf_billing_credential_is_scoped_and_no_fallback():
    calls = []
    env = dict(ENV)
    api = p.Client(env, opener=client(b"{}", calls).opener)
    account = ENV["CLOUDFLARE_ACCOUNT_ID"]
    path = f"/client/v4/accounts/{account}/billing/history"
    api.get("cloudflare_billing", path, {"page": 1})
    assert calls[-1].get_header("Authorization") == "Bearer SECRET-BILLING"
    with pytest.raises(p.ProbeError, match="invalid_scope"):
        api.get("cloudflare_billing", f"/client/v4/accounts/{account}/subscriptions")
    with pytest.raises(p.ProbeError, match="invalid_scope"):
        api.get("cloudflare_billing", path, graphql="mutation {}")
    del env["STATIC_CLOUDFLARE_BILLING_READ_TOKEN"]
    with pytest.raises(p.ProbeError, match="missing_credential"):
        api.get("cloudflare_billing", path)
    assert len(calls) == 1


@pytest.mark.parametrize("case", ["single", "multiple", "invalid", "denied"])
def test_monitor_masks_only_one_validated_account(monkeypatch, tmp_path, capsys, case):
    from scripts.static_ops import quota_summary

    account = "a" * 32
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.setenv("STATIC_CLOUDFLARE_READ_TOKEN", "SECRET-CF")

    def read(request, **kwargs):
        assert request.full_url == "https://api.cloudflare.com/client/v4/accounts?per_page=5&page=1"
        assert request.get_header("Authorization") == "Bearer SECRET-CF"
        if case == "denied":
            raise URLError("SECRET")
        row = {"id": "SECRET\n::warning::" if case == "invalid" else account, "name": "SECRET"}
        data = {"success": True, "result": [row], "result_info": {
            "page": 1, "count": 1, "per_page": 5, "total_count": 2 if case == "multiple" else 1,
        }}
        response = io.BytesIO(json.dumps(data).encode())
        response.status = 200
        return response

    monkeypatch.setattr(p, "build_opener", lambda *_: SimpleNamespace(open=read))
    quota_summary.mask_account()
    if case == "single":
        assert capsys.readouterr() == (f"::add-mask::{account}\n", "")
        assert output.read_text() == f"account={account}\n"
    else:
        assert capsys.readouterr() == ("", "")
        assert not output.exists()


def test_summary_uses_only_runner_wif_and_cloudflare_read(monkeypatch):
    from scripts.static_ops import collection_gate as gate

    env = {**ENV, "STATIC_ACTIONS_READ_TOKEN": "SECRET-RUNNER"}
    calls = []

    def read(request, **kwargs):
        calls.append((request.full_url, request.get_header("Authorization")))
        if request.full_url.endswith("/cache/usage"):
            data = {"full_name": "owner/repo", "active_caches_size_in_bytes": 1}
            response = io.BytesIO(json.dumps(data).encode())
            response.status = 200
            return response
        raise HTTPError(request.full_url, 403, "SECRET", {}, io.BytesIO(b"SECRET"))

    monkeypatch.setattr(p, "build_opener", lambda *_: SimpleNamespace(open=read))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *_: {"checks": [
        {"source": "github", "status": "verified"}, {"source": "firestore", "status": "SECRET"},
    ]})
    status, markdown = gate.evaluate(env, NOW, summary=True, clock=lambda: NOW)
    assert status == "BLOCKED" and "SECRET" not in markdown
    assert "1 | 10,737,418,240 | <0.01%" in markdown
    assert "50,000" not in markdown and "記録確認" not in markdown
    github = [(url, auth) for url, auth in calls if url.startswith("https://api.github.com/")]
    assert github == [(f"https://api.github.com/repos/owner/repo/actions/cache/{suffix}",
                       "Bearer SECRET-RUNNER") for suffix in ("usage", "storage-limit")]
    assert {auth for _, auth in calls} == {
        "Bearer SECRET-RUNNER", "Bearer SECRET-CF", "Bearer SECRET-GCP",
    }
    assert any("/billing/history?" in url and auth == "Bearer SECRET-CF" for url, auth in calls)
    assert all("SECRET-RUNNER" not in auth or (url, auth) in github for url, auth in calls)



def test_monitoring_consumer_project_is_scoped_to_monitoring_target_only():
    requests = []
    env = {**ENV, "STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT": "billing-consumer"}
    api = p.Client(env, opener=client(b"{}", requests).opener)
    for endpoint in ("metricDescriptors", "timeSeries"):
        api.get("monitoring", f"/v3/projects/firebase-project/{endpoint}")
        assert requests[-1].get_header("X-goog-user-project") == "billing-consumer"
        assert urlsplit(requests[-1].full_url).path == f"/v3/projects/firebase-project/{endpoint}"
    api.get("firebase", "/v1beta1/projects/firebase-project")
    assert requests[-1].get_header("X-goog-user-project") == "firebase-project"
    api.get("billing", "/v1/projects/firebase-project/billingInfo")
    assert requests[-1].get_header("X-goog-user-project") is None
    api.get("firestore", "/v1/projects/firebase-project/databases")
    assert requests[-1].get_header("X-goog-user-project") is None
    with pytest.raises(p.ProbeError, match="invalid_scope"):
        api.get("monitoring", "/v3/projects/unrelated-project/timeSeries")
    with pytest.raises(p.ProbeError, match="invalid_scope"):
        api.get("monitoring", "/v3/projects/firebase-project/alertPolicies")
    assert len(requests) == 5


@pytest.mark.parametrize("consumer", ["firebase-project", "invalid/project"])
def test_monitoring_consumer_cannot_use_same_project_or_invalid_id(consumer):
    calls = []
    env = {**ENV, "STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT": consumer}
    api = p.Client(env, opener=client(b"{}", calls).opener)
    with pytest.raises(p.ProbeError):
        api.get("monitoring", "/v3/projects/firebase-project/timeSeries")
    assert not calls


def test_monitoring_without_consumer_project_keeps_existing_request():
    requests = []
    api = client(b"{}", requests)
    api.get("monitoring", "/v3/projects/firebase-project/timeSeries")
    assert requests[-1].get_header("X-goog-user-project") is None
