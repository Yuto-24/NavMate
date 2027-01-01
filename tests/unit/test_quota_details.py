import copy
import sys
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from scripts.static_ops import quota_details as details
from scripts.static_ops import quota_view as view

NOW = datetime(2026, 12, 27, 12, 0, 30, tzinfo=UTC)
END = "2026-12-27T11:56:00Z"
START = "2026-12-27T08:00:00Z"
PROJECT = "private-project"
LIMITS = {"status": "OK", "limits": view.verify_limits.LIMITS}


def quota(op, *, usage):
    metric = "rate/net_usage" if usage else "limit"
    labels = {"quota_metric": f"firestore.googleapis.com/{op}_operations_per_project"}
    interval = {"endTime": END}
    if usage:
        labels["method"] = ""
        interval["startTime"] = START
    else:
        labels["limit_name"] = f"{op.title()}OperationsPerProjectPerDay"
    return {
        "metric": {"labels": labels, "type": f"serviceruntime.googleapis.com/quota/{metric}"},
        "resource": {"type": "consumer_quota", "labels": {
            "project_id": PROJECT, "service": "firestore.googleapis.com", "location": "global",
        }},
        "metricKind": "DELTA" if usage else "GAUGE", "valueType": "INT64",
        "points": [{"interval": interval, "value": {"int64Value": "41000" if usage else "50000"}}],
    }


def client(*responses):
    results = iter(responses)
    calls = []

    def get(*args):
        calls.append(args)
        return next(results)

    return SimpleNamespace(get=get, calls=calls)


def test_project_daily_quota_requires_limit_and_same_pacific_day():
    connection = client(
        {"timeSeries": [quota("read", usage=True), quota("write", usage=True)], "unit": "1"},
        {"timeSeries": [quota("read", usage=False)], "unit": "1"},
    )
    daily = details.firestore_quota(connection, PROJECT, NOW)
    assert daily == {"firestore_reads": {"used": 41000, "observed_at": "2026-12-27T11:56:00+00:00"}}
    query = connection.calls[0][2]
    assert query["aggregation.perSeriesAligner"] == "ALIGN_SUM"
    assert query["aggregation.alignmentPeriod"] == "14160s"
    assert "aggregation.perSeriesAligner" not in connection.calls[1][2]
    assert 'resource.type = "consumer_quota"' in query["filter"]
    fragments = {"daily_quota": daily, "firebase_identity_and_spark": {"project": PROJECT}}
    out = view.render(NOW, NOW, fragments, [], {}, LIMITS)
    assert "41,000 | 50,000 | 9,000" in out and "80%" in out
    assert PROJECT not in out
    after = view.render(NOW, NOW + timedelta(days=1), fragments, [], {}, LIMITS)
    assert "41,000" not in after


@pytest.mark.parametrize("bad", [
    "scope", "method", "day", "partial", "several", "unit", "negative", "type", "duplicate",
    "no_series", "different_limit", "wrong_period", "foreign_service",
])
def test_daily_measurements_reject_unverified_evidence(bad):
    row = quota("read", usage=True)
    usage = {"timeSeries": [row], "unit": "1"}
    limit = quota("read", usage=False)
    if bad == "scope":
        row["resource"]["labels"]["project_id"] = "other"
    if bad == "method":
        row["metric"]["labels"]["method"] = "one-method"
    if bad == "day":
        row["points"][0]["interval"]["startTime"] = "2026-12-27T08:00:00.000000001Z"
    if bad == "partial":
        usage["nextPageToken"] = "SECRET"
    if bad == "several":
        row["points"] *= 2
    if bad == "unit":
        usage["unit"] = "By"
    if bad == "negative":
        row["points"][0]["value"]["int64Value"] = "-1"
    if bad == "type":
        row["metricKind"] = "GAUGE"
    if bad == "duplicate":
        usage["timeSeries"] *= 2
    if bad == "no_series":
        usage["timeSeries"] = []
    if bad == "different_limit":
        limit["points"][0]["value"]["int64Value"] = "49999"
    if bad == "wrong_period":
        limit["metric"]["labels"]["limit_name"] = "ReadOperationsPerProjectPerMinute"
    if bad == "foreign_service":
        limit["resource"]["labels"]["service"] = "another.googleapis.com"
    connection = client(usage, {"timeSeries": [limit], "unit": "1"})
    with pytest.raises(details.api.ProbeError):
        details.firestore_quota(connection, PROJECT, NOW)


def test_midnight_waits_for_visibility():
    with pytest.raises(details.api.ProbeError, match="quota_not_visible"):
        details.firestore_quota(client(), PROJECT, datetime.fromisoformat(START))


def test_empty_artifact_inventory_is_confirmed_zero():
    empty = client({"total_count": 0, "artifacts": []})
    assert details.artifacts(empty, "owner/repo", NOW) == (0, 0)
    for rows in (None, {}, "", ()):
        with pytest.raises(details.api.ProbeError, match="invalid_shape"):
            details.artifacts(client({"total_count": 0, "artifacts": rows}), "owner/repo", NOW)
    with pytest.raises(details.api.ProbeError, match="incomplete_inventory"):
        details.artifacts(client({"total_count": 1, "artifacts": []}), "owner/repo", NOW)


def test_expired_artifacts_excluded_and_page_drift_rejected():
    rows = [{
        "id": i, "size_in_bytes": 32, "expired": i == 0,
        "created_at": START, "expires_at": "2026-12-29T00:00:00Z",
    } for i in range(101)]
    first = {"total_count": 101, "artifacts": rows[:100]}
    last = {"total_count": 101, "artifacts": rows[100:]}
    assert details.artifacts(client(first, last), "owner/repo", NOW) == (100, 3200)
    for bad in (dict(last, total_count=100), dict(last, artifacts=rows[:1]),
                dict(last, artifacts=[])):
        with pytest.raises(details.api.ProbeError):
            details.artifacts(client(first, bad), "owner/repo", NOW)


def test_retained_build_activity_separates_direct_skipped_and_ambiguous():
    project = {"name": "site", "id": "p"}
    deployment = {
        "id": "d", "project_id": "p", "project_name": "site",
        "created_on": START, "modified_on": END, "environment": "preview", "is_skipped": False,
        "deployment_trigger": {"type": "github:push"},
        "stages": [{"name": "build", "started_on": END, "status": "success"}],
    }
    start = NOW.replace(day=1)

    def kind(row):
        return details.deployment_activity(row, project, start, NOW)["kind"]

    assert kind(deployment) == "started"
    with pytest.raises(details.api.ProbeError):
        kind(dict(deployment, is_skipped=True))
    idle = dict(deployment, stages=[{"name": "build", "status": "idle"}])
    assert kind(idle) == "other"
    assert kind(dict(idle, is_skipped=True)) == "skipped"
    assert kind(dict(idle, deployment_trigger={"type": "ad_hoc"})) == "direct"
    old = copy.deepcopy(idle)
    old.update(created_on="2026-11-30T12:10:00Z", modified_on="2026-11-30T12:11:00Z")
    assert kind(old) is None


def test_private_totals_do_not_expose_identifiers_or_imply_billing():
    fragments = {
        "github_actions_storage_summary": {
            "unit": "GB-hr", "grossQuantity": 13.5, "scope": "SECRET", "netAmount": 723.8,
        },
        "pages_activity": {"started": 12, "skipped": 7, "direct": 728, "other": 1},
        "artifacts": (13, 80000),
    }
    out = view.render(NOW, NOW, fragments, [], {}, LIMITS)
    assert all(x not in out for x in ("13.5", "GB-hours", "80,000", "GitHub"))
    assert "UNKNOWN | 500 | UNKNOWN" in out and "728" in out
    assert "SECRET" not in out and "723.8" not in out
    assert "13.5" not in view.render(NOW, NOW + timedelta(days=6), fragments, [], {}, LIMITS)


def test_details_only_on_explicit_terminal_request(monkeypatch, capsys):
    calls = []
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    for stream in (view.sys.stdin, view.sys.stdout):
        monkeypatch.setattr(stream, "isatty", lambda: True)
    monkeypatch.setattr(view.native, "collect_fragments", lambda *a, **k: ({}, []))
    monkeypatch.setattr(details, "collect", lambda *args: calls.append(True))
    monkeypatch.setattr(view.verify_limits, "audit", lambda started, **kwargs: LIMITS)
    assert view.main() == 1
    assert view.main(["--other"]) == 2
    assert calls == []
    assert view.main(["--details"]) == 1
    assert calls == [True]
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert view.main(["--details"]) == 2
    assert calls == [True]
    assert "BLOCKED" in capsys.readouterr().out


def test_all_projects_verified_again_after_inventory():
    project = {"id": "p", "name": "site"}
    row = {
        "id": "record", "project_name": "site", "project_id": "p",
        "created_on": START, "modified_on": END, "is_skipped": False, "environment": "preview",
        "deployment_trigger": {"type": "ad_hoc"}, "stages": [{"name": "deploy"}],
    }

    def page(record, size):
        return {"result": [record], "success": True, "result_info": {
            "page": 1, "total_count": 1, "count": 1, "total_pages": 1, "per_page": size,
        }}

    for drift in (False, True):
        after = dict(project, id="changed") if drift else project
        listing = client(page(project, 10))
        final_listing = client(page(after, 10))
        deployments = client(page(row, 25), {"result": project, "success": True})
        plans = []
        deployments.plan_inventory = plans.append
        clients = iter((listing, deployments, final_listing))
        if drift:
            with pytest.raises(details.api.ProbeError, match="inventory_changed"):
                details.pages_activity(clients.__next__, "a" * 32, NOW)
        else:
            result = details.pages_activity(clients.__next__, "a" * 32, NOW)
            assert result == {"started": 0, "direct": 1, "skipped": 0, "other": 0}
        assert plans == [1]


def empty_page(size):
    return {"success": True, "result": [], "result_info": {
        "page": 1, "total_count": 0, "count": 0, "total_pages": 0, "per_page": size,
    }}


def test_empty_pages_inventory_is_zero_only_for_detail():
    clients = iter((client(empty_page(10)), client(empty_page(10))))
    assert details.pages_activity(clients.__next__, "a" * 32, NOW) == {
        "started": 0, "skipped": 0, "direct": 0, "other": 0,
    }
    with pytest.raises(details.api.ProbeError, match="no_data"):
        details.cf.paginated(client(empty_page(10)), "/test", details.cf.project, per_page=10)


def test_empty_deployment_does_not_hide_other_project_activity():
    projects = [{"id": "p", "name": "empty"}, {"id": "q", "name": "active"}]
    project_page = {"success": True, "result": projects, "result_info": {
        "page": 1, "total_count": 2, "count": 2, "total_pages": 1, "per_page": 10,
    }}
    deployment = {
        "id": "record", "project_name": "active", "project_id": "q",
        "created_on": START, "modified_on": END, "is_skipped": False, "environment": "preview",
        "deployment_trigger": {"type": "ad_hoc"}, "stages": [{"name": "deploy"}],
    }
    active = {"success": True, "result": [deployment], "result_info": {
        "page": 1, "total_count": 1, "count": 1, "total_pages": 1, "per_page": 25,
    }}
    empty_client = client(empty_page(25), {"success": True, "result": projects[0]})
    active_client = client(active, {"success": True, "result": projects[1]})
    plans = []
    empty_client.plan_inventory = plans.append
    active_client.plan_inventory = plans.append
    clients = iter((client(project_page), empty_client, active_client, client(project_page)))
    assert details.pages_activity(clients.__next__, "a" * 32, NOW) == {
        "started": 0, "skipped": 0, "direct": 1, "other": 0,
    }
    assert plans == [1, 1]


@pytest.mark.parametrize("field,value", [("total_count", 1), ("total_pages", 1), ("per_page", 9)])
def test_incomplete_empty_pages_inventory_rejected(field, value):
    response = empty_page(10)
    response["result_info"][field] = value
    with pytest.raises(details.api.ProbeError, match="inconsistent_page_metadata"):
        details.pages_activity(iter((client(response),)).__next__, "a" * 32, NOW)


def test_billing_failure_keeps_verified_quota_usage_only(monkeypatch):
    def read_quota(client, project, now):
        assert project == PROJECT
        return {"firestore_reads": {"used": 42222, "observed_at": END}}

    monkeypatch.setattr(details, "firestore_quota", read_quota)
    checks = [{"check": "firebase_identity_and_spark", "status": "billing_http_429"}]
    fragments = {}
    details.collect({}, NOW, fragments, checks, {})
    assert not fragments
    details.collect({}, NOW, fragments, checks, {"verified_project": PROJECT})
    out = view.render(NOW, NOW, fragments, checks, {}, LIMITS)
    assert "42,222 | 50,000 | UNKNOWN" in out
    assert "Cloud Billing HTTP 429" in out
    assert "Spark" not in out and "80%" not in out and PROJECT not in out


@pytest.mark.parametrize("delete_source", ["quota", "operations", "missing"])
def test_monitor_uses_current_daily_quota_and_storage_with_bounded_reads(
    monkeypatch, delete_source,
):
    from scripts.static_ops import collection_gate as gate

    daily = ["read", "write"]
    if delete_source == "quota":
        daily.append("delete")
    limits = [quota(op, usage=False) for op in daily]
    for row in limits[1:]:
        row["points"][0]["value"]["int64Value"] = "20000"

    def database(metric, storage):
        return {"timeSeries": [{
            "metric": {"type": f"firestore.googleapis.com/{metric}"},
            "resource": {"type": "firestore.googleapis.com/Database", "labels": {
                "project_id": PROJECT, "database_id": "(default)", "location": "nam5",
            }},
            "metricKind": "GAUGE" if storage else "DELTA", "valueType": "INT64",
            "unit": "By" if storage else "1",
            "points": [{
                "interval": {"endTime": END} if storage else {"startTime": START, "endTime": END},
                "value": {"int64Value": "12345678" if storage else "0"},
            }],
        }]}

    responses = [
        {"name": f"projects/{PROJECT}", "projectId": PROJECT, "projectNumber": "123",
         "state": "ACTIVE"},
        {"projectId": PROJECT, "billingEnabled": False},
        {"databases": [{"name": f"projects/{PROJECT}/databases/(default)", "freeTier": True,
                        "type": "FIRESTORE_NATIVE", "locationId": "nam5"}]},
        {"unit": "1", "timeSeries": [quota(op, usage=True) for op in daily]},
        {"unit": "1", "timeSeries": limits},
    ]
    if delete_source != "quota":
        responses.append(database("document/delete_ops_count", False)
                         if delete_source == "operations" else {})
    responses.append(database("storage/data_and_index_storage_bytes", True))
    connection = client(*responses)
    captured = {}

    def assemble(plans, times, metrics, *args, **kwargs):
        captured.update(metrics)
        raise ValueError("incomplete_plan_collection")

    monkeypatch.setattr(gate, "assemble", assemble)
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *a, **kwargs: {"checks": []})
    result = gate.evaluate({"VITE_FIREBASE_PROJECT_ID": PROJECT}, NOW, client=connection,
                           clock=lambda: NOW)
    assert result["status"] == "BLOCKED"
    assert len(connection.calls) == len(responses) <= 7
    assert captured["firestore_storage_bytes"]["used"] == 12345678
    for op in daily:
        key = f"firestore_{op}s"
        metric = captured[key]
        assert metric["scope"] == PROJECT and metric["used"] == 41000
        assert metric["limit"] == view.verify_limits.LIMITS[key]
        observed = gate.operations.instant(metric["observed_at"])
        assert observed == datetime.fromisoformat(END)
        gate.operations.quota_window(key, metric, NOW, observed)
        with pytest.raises(ValueError):
            gate.operations.quota_window(key, metric, NOW + timedelta(days=1), observed)
    if delete_source == "operations":
        assert captured["firestore_deletes"]["used"] == 0
    if delete_source == "missing":
        assert "firestore_deletes" not in captured
        assert {"check": "firestore_deletes", "status": "no_data",
                "observation": "UNKNOWN"} in result["collection"]
    assert all(value not in str(result) for value in ("41000", "12345678", PROJECT))


def billing_page(rows, *, page=1, total=None):
    return {"success": True, "result": rows, "result_info": {
        "page": page, "per_page": 50, "count": len(rows),
        "total_count": len(rows) if total is None else total,
    }}


def billing_event(i, *, occurred="2026-12-12T00:00:00Z", kind="charge", amount=0.25):
    return {"id": f"PRIVATE-{i}", "type": kind, "currency": "USD", "status": "paid",
            "occurred_at": occurred, "amount": amount, "amount_to_pay": 0}


def test_billing_history_complete_paginated_account_events_and_private_totals():
    rows = [billing_event(i) for i in range(50)]
    other = billing_event(50, kind="credit")
    old = billing_event(51, occurred="2026-11-30T23:00:00Z", amount=999)
    connection = client(billing_page(rows, total=52), billing_page([other, old], page=2, total=52))
    values = details.cloudflare_billing_history(connection, "a" * 32, NOW)
    assert values["currencies"]["USD"]["amount"] == 12.5
    assert values["other_events"] == 1
    assert len(connection.calls) == 2
    assert connection.calls[0][0] == "cloudflare_billing"
    assert connection.calls[1][2] == {"page": 2, "per_page": 50}
    out = view.render(NOW, NOW, {"cloudflare_billing_history": values}, [], {}, LIMITS)
    assert "12.50" in out and "PRIVATE" not in out and "999" not in out
    assert "未請求利用額" in out


@pytest.mark.parametrize("bad", [
    billing_page([], total=1),
    billing_page([billing_event(0)], page=2),
    billing_page([billing_event(0, amount=-0.5)]),
    billing_page([billing_event(0, occurred="2026-12-31T00:00:00Z")]),
    billing_page([billing_event(0), billing_event(0)]),
])
def test_billing_history_invalid_or_incomplete_fails_closed(bad):
    with pytest.raises(details.api.ProbeError):
        details.cloudflare_billing_history(client(bad), "a" * 32, NOW)


def test_billing_history_empty_is_not_unbilled_zero():
    values = details.cloudflare_billing_history(client(billing_page([])), "a" * 32, NOW)
    out = view.render(NOW, NOW, {"cloudflare_billing_history": values}, [], {}, LIMITS)
    assert "当月 charge 記録なし" in out and "未請求利用額は未確認" in out

def test_billing_history_observed_invoice_schema_and_next_page():
    def invoice(i, occurred="2026-12-12T00:00:00Z"):
        return {"id": f"private-{i}", "invoice_id": f"inv-{i}", "type": "invoice",
                "occurred_at": occurred, "currency": "usd", "status": "paid",
                "amount_to_pay": 0, "amount_remaining": 0}

    def page(rows, index=1, more=False):
        return {"success": True, "result": rows,
                "result_info": {"page": index, "per_page": 50, "next_page": more}}

    values = details.cloudflare_billing_history(
        client(page([invoice(0), invoice(1, "2026-11-12T00:00:00Z")])), "a" * 32, NOW
    )
    assert values["history_count"] == 2 and not values["currencies"]
    assert values["invoices"]["USD"] == {
        "events": 1, "amount_to_pay": 0, "amount_remaining": 0
    }
    out = view.render(NOW, NOW, {"cloudflare_billing_history": values}, [], {}, LIMITS)
    assert "Cloudflare 請求書 (USD" in out and "未払い残額 0" in out
    assert "private-" not in out and "inv-" not in out
    for bad in (page([invoice(0)], more=True), page([invoice(0)], more="false"),
                page([invoice(0), invoice(0)])):
        with pytest.raises(details.api.ProbeError):
            details.cloudflare_billing_history(client(bad), "a" * 32, NOW)


@pytest.mark.parametrize("case", ["ok", "billing", "write", "cache", "expired", "reset"])
def test_summary_keeps_only_current_scoped_measurements(monkeypatch, case, capsys):
    from scripts.static_ops import collection_gate as gate

    account = "a" * 32
    repo = "private-owner/private-repo"
    env = {"VITE_FIREBASE_PROJECT_ID": PROJECT, "CLOUDFLARE_ACCOUNT_ID": account,
           "GITHUB_REPOSITORY": repo, "GITHUB_REPOSITORY_OWNER": "private-owner"}
    usage = [quota(op, usage=True) for op in ("read", "write")]
    limits = [quota(op, usage=False) for op in ("read", "write")]
    limits[1]["points"][0]["value"]["int64Value"] = "20000"
    usage[1]["points"][0]["value"]["int64Value"] = "0"
    if case == "write":
        usage[1]["points"][0]["value"]["int64Value"] = "42|SECRET\n::warning::"
        usage.append(quota("delete", usage=True))
        limits.append(quota("delete", usage=False))
        limits[-1]["points"][0]["value"]["int64Value"] = "20000"
    database = {"name": f"projects/{PROJECT}/databases/(default)", "freeTier": True,
                "type": "FIRESTORE_NATIVE", "locationId": "nam5"}
    storage = {"metric": {"type": "firestore.googleapis.com/storage/data_and_index_storage_bytes"},
               "resource": {"type": "firestore.googleapis.com/Database", "labels": {
                   "project_id": PROJECT, "database_id": "(default)", "location": "nam5"}},
               "metricKind": "GAUGE", "valueType": "INT64", "unit": "By", "points": [{
                   "interval": {"endTime": END}, "value": {"int64Value": "536870912"}}]}
    invoice = {"id": "SECRET", "invoice_id": "private-invoice", "type": "invoice",
               "occurred_at": END, "currency": "usd", "status": "paid",
               "amount_to_pay": 923.76, "amount_remaining": 0}
    monitoring = iter([{"timeSeries": usage, "unit": "1"}, {"timeSeries": limits, "unit": "1"}])

    def get(service, path, query=None, *, graphql=None):
        if service == "firebase":
            return {"name": f"projects/{PROJECT}", "projectId": PROJECT, "projectNumber": "123",
                    "state": "ACTIVE"}
        if service == "billing":
            if case == "billing":
                raise details.api.ProbeError("http_403")
            return {"projectId": PROJECT, "billingEnabled": False}
        if service == "firestore":
            return {"databases": [database]}
        if service == "monitoring":
            if "delete_ops_count" in query["filter"]:
                assert case != "write"
                return {}
            if "storage/data_and_index" in query["filter"]:
                return {"timeSeries": [storage]}
            return next(monitoring)
        if path.endswith("/cache/usage"):
            return {"full_name": repo, "active_caches_size_in_bytes": 1024**3,
                    "metadata": "other-repository"}
        if path.endswith("/storage-limit") and case != "cache":
            return {"max_cache_size_gb": 5}
        if path.endswith("/billing/history"):
            assert service == "cloudflare" and account in path
            return billing_page([invoice])
        if graphql:
            return {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": [
                {"sum": {"requests": 932781}}]}]}}}
        raise details.api.ProbeError("SECRET\n::warning::")

    def audit(*args, **kwargs):
        return {"checks": [{"source": source, "status": "verified"}
                           for source in ("firestore", "github")]}
    monkeypatch.setattr(gate.verify_limits, "audit", audit)
    finish = NOW + {"expired": timedelta(hours=37), "reset": timedelta(days=1)}.get(
        case, timedelta()
    )
    status, out = gate.evaluate(env, NOW, client=SimpleNamespace(get=get), summary=True,
                                clock=lambda: finish)
    assert status == "BLOCKED" and "BLOCKED" in out
    assert all(x not in out for x in ("private", "SECRET", "::warning", "other-repository",
                                      "923.76", "usd", account))
    assert ("932,781 件" in out) == (case not in {"expired", "reset"})
    assert capsys.readouterr() == ("", "")
    if case == "expired":
        assert "STALE_OR_INVALID" in out
        assert all(x not in out for x in ("41,000", "536,870,912", "Spark", "記録確認", "OK"))
        return
    assert "GitHub" not in out and "5,368,709,120" not in out
    assert "536,870,912 | 1,073,741,824" in out
    assert "記録確認" in out and "未請求分 UNKNOWN" in out
    assert ("Workers 取得状態 OK" in out) == (case != "reset")
    assert "GitHub" not in out
    if case == "reset":
        assert "41,000" not in out
        return
    assert "2026-12-27 11:56:00" in out
    assert ("Spark" in out) == (case != "billing")
    if case == "billing":
        assert "Firebase 課金 UNKNOWN (HTTP_403)" in out
        assert "DB確認" not in out
    assert "41,000 | 50,000 | " + ("UNKNOWN" if case == "billing" else "82.00%") in out
    assert ("| 0 | 20,000" in out) == (case != "write")
    if case == "write":
        assert "INVALID_QUOTA_SERIES" in out
        assert "日次削除（PT・件） | 41,000 | 20,000 | 205.00%" in out
    else:
        assert "日次削除（PT・件） | UNKNOWN" in out
        assert "UNKNOWN (NO_DATA)" in out


@pytest.mark.parametrize("case", ["empty", "pending", "last_month", "incomplete", "invalid"])
def test_public_invoice_status_requires_current_validated_record(case):
    from scripts.static_ops import quota_summary

    row = {"id": "private", "invoice_id": "private-invoice", "type": "invoice",
           "occurred_at": END, "currency": "usd", "status": "paid",
           "amount_to_pay": 9.88, "amount_remaining": 0}
    if case == "pending":
        row["status"] = "pending"
    if case == "last_month":
        row["occurred_at"] = "2026-11-30T23:59:59Z"
    if case == "invalid":
        row["amount_remaining"] = "SECRET"
    page = billing_page([] if case == "empty" else [row], total=2 if case == "incomplete" else None)
    assert not quota_summary.invoice_record(client(page), {"CLOUDFLARE_ACCOUNT_ID": "a" * 32}, NOW)


@pytest.mark.parametrize(("result", "elapsed", "expected"), [
    ("paid", 1, "記録確認"),
    ("empty", 1, "UNKNOWN (NO_PAID_INVOICE)"),
    ("paid", 2, "UNKNOWN (PERIOD_CHANGED)"),
    ("empty", 2, "UNKNOWN (PERIOD_CHANGED)"),
    ("denied", 2, "UNKNOWN (HTTP_403)"),
    ("malformed", 2, "UNKNOWN (INVALID_RESPONSE)"),
    ("paid", 37 * 3600, "UNKNOWN (STALE_OR_INVALID)"),
    ("empty", -1, "UNKNOWN (STALE_OR_INVALID)"),
])
def test_summary_invoice_utc_month(monkeypatch, capsys, result, elapsed, expected):
    from scripts.static_ops import collection_gate as gate

    started = datetime(2026, 12, 31, 23, 59, 58, tzinfo=UTC)
    times = iter([started, started + timedelta(seconds=elapsed)])
    monkeypatch.setattr(gate, "datetime", SimpleNamespace(now=lambda tz: next(times)))
    monkeypatch.setattr(sys, "argv", ["collection_gate.py", "--summary"])
    monkeypatch.setattr(gate, "os", SimpleNamespace(environ={"CLOUDFLARE_ACCOUNT_ID": "a" * 32}))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *_, **kwargs: {"checks": []})

    def get(self, service, path, query=None, **kwargs):
        if not path.endswith("/billing/history"):
            raise details.api.ProbeError("no_data")
        if result == "denied":
            raise details.api.ProbeError("http_403")
        if result == "malformed":
            return billing_page([{"invoice_id": "PRIVATE"}])
        invoice = dict(billing_event(1, kind="invoice"), invoice_id="PRIVATE", amount_remaining=0)
        return billing_page([invoice] if result == "paid" else [])

    monkeypatch.setattr(gate.native.api.Client, "get", get)
    with pytest.raises(SystemExit) as exit:
        gate.main()
    out, err = capsys.readouterr()
    assert exit.value.code == 1 and "BLOCKED" in out
    assert not err and "PRIVATE" not in out and "a" * 32 not in out
    assert f"- Cloudflare 当月請求書（UTC・paid） {expected}" in out.splitlines()


@pytest.mark.parametrize("case", [
    "firebase", "database", "both", "foreign", "wrong_limit", "reset", "monitoring",
    "wrong_project", "extra_database", "billing_enabled", "private",
])
def test_summary_daily_project_evidence_never_enters_gate(monkeypatch, capsys, case):
    from scripts.static_ops import collection_gate as gate

    env = {"VITE_FIREBASE_PROJECT_ID": PROJECT, "CLOUDFLARE_ACCOUNT_ID": "a" * 32}
    queries = []

    def get(service, path, query=None, **kwargs):
        if service == "firebase":
            if case in {"firebase", "private"}:
                raise details.api.ProbeError("http_403")
            return {"name": f"projects/{PROJECT}", "projectNumber": "123", "state": "ACTIVE",
                    "projectId": "foreign" if case == "wrong_project" else PROJECT}
        if service == "billing":
            if case == "both":
                raise details.api.ProbeError("http_403")
            return {"projectId": PROJECT, "billingEnabled": case == "billing_enabled"}
        if service == "firestore":
            if case == "extra_database":
                return {"databases": [{}, {}]}
            raise details.api.ProbeError("http_503")
        if service == "monitoring":
            assert path == f"/v3/projects/{PROJECT}/timeSeries"
            assert "consumer_quota" in query["filter"]
            queries.append(query)
            if case == "monitoring":
                raise details.api.ProbeError("http_429")
            usage = "net_usage" in query["filter"]
            row = quota("read", usage=usage)
            if case == "foreign" and usage:
                row["resource"]["labels"]["project_id"] = "foreign"
            if case == "wrong_limit" and not usage:
                row["points"][0]["value"]["int64Value"] = "49999"
            return {"timeSeries": [row], "unit": "1"}
        if path.endswith("/pages/projects"):
            return {"success": True, "result": [{}], "result_info": {
                "page": 1, "per_page": 10, "total_pages": 41, "count": 1, "total_count": 401,
            }}
        if path.endswith("/billing/history"):
            if case == "firebase":
                return billing_page([])
            if case == "database":
                raise details.api.ProbeError("http_403")
        raise details.api.ProbeError("http_403\n::warning::SECRET")

    monkeypatch.setattr(gate.verify_limits, "audit", lambda *_, **kwargs: {
        "checks": [{"source": "firestore", "status": "verified"}],
    })
    assemble = gate.assemble

    def checked(plans, observations, metrics, *args, **kwargs):
        assert not plans and not observations and not metrics
        return assemble(plans, observations, metrics, *args, **kwargs)

    monkeypatch.setattr(gate, "assemble", checked)
    finish = NOW + timedelta(days=case == "reset")
    result = gate.evaluate(env, NOW, client=SimpleNamespace(get=get), summary=case != "private",
                           clock=lambda: finish)
    assert capsys.readouterr() == ("", "")
    if case == "private":
        assert not queries and result["status"] == "BLOCKED"
        return
    status, out = result
    assert status == "BLOCKED" and "BLOCKED" in out
    assert all(s not in out for s in (PROJECT, "foreign", "SECRET", "::warning", "a" * 32, "82%"))
    assert "Pages 取得状態 UNKNOWN (INVENTORY_OVERSIZED)" in out
    assert "PROJECT_INVENTORY" in out and "今回の下限） UNKNOWN" in out
    assert "保存量（B） | UNKNOWN" in out
    assert ("41,000" in out) == (case in {"firebase", "database", "both"})
    if case in {"firebase", "database", "both"}:
        assert len(queries) == 2
        assert "41,000 | 50,000 | UNKNOWN | 2026-12-27 11:56:00 | OK (SUMMARY_ONLY)" in out
    if case == "firebase":
        assert "Firebase プロジェクト確認 UNKNOWN (HTTP_403)" in out
        assert "Firebase 課金 UNKNOWN (NOT_COLLECTED)" in out
        assert "paid） UNKNOWN (NO_PAID_INVOICE)" in out
    elif case == "database":
        assert "Firestore DB確認 UNKNOWN (HTTP_503)" in out
        assert "Firebase 課金 無効（Spark未確認）" in out
        assert "paid） UNKNOWN (HTTP_403)" in out
    elif case == "both":
        assert "Firestore DB確認 UNKNOWN (HTTP_503)" in out
        assert "Firebase 課金 UNKNOWN (HTTP_403)" in out
        assert "paid） UNKNOWN (INVALID_RESPONSE)" in out
    elif case == "monitoring":
        assert "HTTP_429" in out
    elif case in {"wrong_project", "extra_database", "billing_enabled"}:
        assert not queries


@pytest.mark.parametrize(("kind", "gross", "due", "positive"), [
    ("charge", 42, 0, False),
    ("charge", 42, 1, True),
    ("invoice", 42, 0, True),
    ("invoice", 0, 0, False),
])
def test_monitor_billing_only_flags_confirmed_positive_due(kind, gross, due, positive):
    row = billing_event(1, kind=kind, amount=gross)
    if kind == "invoice":
        row.update(invoice_id="PRIVATE", amount_to_pay=gross, amount_remaining=due)
    else:
        row["amount_to_pay"] = due
    diagnostics = {}
    details.cloudflare_billing_history(
        client(billing_page([row])), "a" * 32, NOW, monitor=True, diagnostics=diagnostics,
    )
    assert diagnostics.get("positive_bill", False) is positive
    assert not any(value == "PRIVATE" for value in diagnostics.values())
