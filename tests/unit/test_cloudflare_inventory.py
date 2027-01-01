"""Synthetic Cloudflare fixtures; inventory must never become plan/quota evidence."""

import copy
import io
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

ROOT = Path(__file__).parents[2]
sys.path.insert(0, str(ROOT / "scripts/static_ops"))
try:
    import cloudflare_inventory as cf
    import collect_providers as collection
    import collection_gate as gate
finally:
    sys.path.pop(0)

ACCOUNT = "a" * 32
NOW = datetime(2026, 10, 7, tzinfo=UTC)


class Client:
    def __init__(self, responses):
        self.responses = copy.deepcopy(responses)
        self.calls = []

    def get(self, service, path, query=None, *, graphql=None):
        if graphql is not None:
            raise cf.api.ProbeError("http_403")
        self.calls.append((service, path, query))
        return self.responses.pop(0)


def page(rows, number=1, total=None, total_pages=1):
    return {
        "success": True, "errors": [], "result": copy.deepcopy(rows),
        "result_info": {
            "page": number, "per_page": 10 if rows and "name" in rows[0] else cf.PAGE_SIZE,
            "count": len(rows),
            "total_count": len(rows) if total is None else total, "total_pages": total_pages,
        },
    }


def deployment(name="project-1", id="deployment-1"):
    return {
        "id": id, "project_id": name, "project_name": name,
        "created_on": "2026-10-01T00:00:00Z", "modified_on": "2026-10-01T00:01:00Z",
        "environment": "preview", "is_skipped": True,
        "build_config": {"web_analytics_token": "SECRET"},
        "env_vars": {"password": {"value": "SECRET"}},
    }


def subscription():
    return {
        "id": "subscription-1", "currency": "USD", "price": 0,
        "current_period_start": "2026-10-01T00:00:00Z",
        "current_period_end": "2026-11-01T00:00:00Z", "frequency": "monthly", "state": "Paid",
        "rate_plan": {
            "id": "free", "currency": "USD", "public_name": "Free Plan", "scope": "zone",
            "externally_managed": False, "is_contract": False, "sets": ["unmapped-product"],
        },
        "unrecognized_private_field": "SECRET",
    }


def test_all_project_and_deployment_pages_are_consumed_and_sensitive_fields_dropped():
    projects = [{"id": f"project-{i}", "name": f"project-{i}"} for i in range(11)]
    projects[0]["deployment_configs"] = {"production": {"env_vars": {"SECRET": "SECRET"}}}
    responses = [page(projects[:10], total=11, total_pages=2), page(projects[10:], 2, 11, 2)]
    records = [deployment("project-0", f"deployment-{i}") for i in range(21)]
    responses += [page(records[:20], total=21, total_pages=2), page(records[20:], 2, 21, 2)]
    responses += [page([deployment(f"project-{i}")]) for i in range(1, 11)]
    client = Client(responses)
    result = cf.pages_inventory(client, ACCOUNT)
    assert len(result["projects"]) == 11
    assert len(result["projects"][0]["deployments"]) == 21
    assert not client.responses
    assert all(service == "cloudflare" and query.keys() == {"page", "per_page"}
               for service, _, query in client.calls)
    assert [call[2]["per_page"] for call in client.calls[:4]] == [10, 10, 20, 20]
    assert client.calls[1][2]["page"] == client.calls[3][2]["page"] == 2
    assert result["coverage"] == "retained_inventory_not_quota"
    output = json.dumps(result)
    assert "SECRET" not in output and "pages_builds" not in output and '"used"' not in output
    assert result["projects"][0]["deployments"][0]["is_skipped"] is True
    assert result["projects"][0]["deployments"][0]["environment"] == "preview"


@pytest.mark.parametrize("field", ["page", "count", "per_page", "total_count", "total_pages"])
@pytest.mark.parametrize("value", [None, True, -1, 1.0, "1"])
def test_missing_or_non_integer_pagination_metadata_is_rejected(field, value):
    response = page([{"id": "p", "name": "p"}])
    response["result_info"][field] = value
    with pytest.raises(cf.api.ProbeError):
        cf.pages_inventory(Client([response]), ACCOUNT)


@pytest.mark.parametrize(
    "mutation",
    [
        lambda r: r.pop("result_info"),
        lambda r: r.update(result=None),
        lambda r: r.update(result=[None]),
        lambda r: r.update(success=False),
        lambda r: r.update(success=1),
        lambda r: r.update(errors=[{"message": "SECRET"}]),
        lambda r: r["result_info"].update(count=2),
        lambda r: r["result_info"].update(page=2),
        lambda r: r["result_info"].update(per_page=1),
        lambda r: r["result_info"].update(total_count=2),
        lambda r: r["result_info"].update(total_pages=41, total_count=41),
        lambda r: r["result"][0].update(name="../../subscriptions"),
        lambda r: r["result"][0].update(name="project?secret=SECRET"),
    ],
)
def test_invalid_pages_never_return_partial_inventory_or_private_errors(mutation):
    response = page([{"id": "p", "name": "p"}])
    mutation(response)
    with pytest.raises(cf.api.ProbeError) as error:
        cf.pages_inventory(Client([response]), ACCOUNT)
    assert "SECRET" not in str(error.value)


@pytest.mark.parametrize("total,total_pages,second_id", [(3, 2, "b"), (2, 3, "b"), (2, 2, "a")])
def test_page_count_drift_and_duplicate_ids_are_rejected(total, total_pages, second_id):
    client = Client([
        page([{"id": "a", "name": "a"}], total=2, total_pages=2),
        page([{"id": second_id, "name": "b"}], 2, total, total_pages),
    ])
    with pytest.raises(cf.api.ProbeError):
        cf.pages_inventory(client, ACCOUNT)
    assert len(client.calls) == 2


def test_short_final_page_cannot_hide_missing_records():
    client = Client([
        page([{"id": "a", "name": "a"}], total=3, total_pages=2),
        page([{"id": "b", "name": "b"}], 2, 3, 2),
    ])
    with pytest.raises(cf.api.ProbeError, match="incomplete_inventory"):
        cf.pages_inventory(client, ACCOUNT)


def test_duplicate_project_name_cannot_select_a_different_project():
    client = Client([page([{"id": "a", "name": "same"}, {"id": "b", "name": "same"}])])
    with pytest.raises(cf.api.ProbeError, match="duplicate_project_name"):
        cf.pages_inventory(client, ACCOUNT)
    assert len(client.calls) == 1


def test_duplicate_subscription_cannot_satisfy_total_count():
    with pytest.raises(cf.api.ProbeError, match="duplicate_inventory_id"):
        cf.subscriptions_inventory(Client([page([subscription(), subscription()])]), ACCOUNT)


@pytest.mark.parametrize("collector", [cf.pages_inventory, cf.subscriptions_inventory])
def test_explicit_empty_inventory_is_not_zero_or_free(collector):
    with pytest.raises(cf.api.ProbeError, match="no_data"):
        collector(Client([page([])]), ACCOUNT)


@pytest.mark.parametrize("field,value", [
    ("project_id", "another"), ("project_name", "another"), ("is_skipped", 0),
    ("created_on", "invalid"), ("created_on", "2026-10-01T00:00:00"),
    ("modified_on", "2026-09-30T00:00:00Z"), ("environment", "unknown"),
])
def test_deployment_scope_and_native_timestamps_are_validated(field, value):
    record = deployment()
    record[field] = value
    with pytest.raises(cf.api.ProbeError):
        cf.pages_inventory(Client([page([{"id": "project-1", "name": "project-1"}]),
                                   page([record])]), ACCOUNT)


def test_complete_subscription_list_is_neither_product_plan_nor_billing_control():
    response = page([subscription()])
    del response["result_info"]["total_pages"]  # Not documented for subscriptions.
    client = Client([response])
    result = cf.subscriptions_inventory(client, ACCOUNT)
    assert result["coverage"] == "subscription_inventory_not_plan"
    assert client.calls == [("cloudflare", f"/client/v4/accounts/{ACCOUNT}/subscriptions", None)]
    assert "SECRET" not in json.dumps(result)
    assert "plans" not in result and "automatic_billing" not in result
    assert "observed_at" not in result and "limits_checked_at" not in result


def test_subscription_pagination_cannot_guess_undocumented_query_parameters():
    client = Client([page([subscription()], total=2)])
    with pytest.raises(cf.api.ProbeError, match="unsupported_subscription_pagination"):
        cf.subscriptions_inventory(client, ACCOUNT)
    assert len(client.calls) == 1


@pytest.mark.parametrize("field,value", [
    ("price", None), ("price", True), ("price", -1), ("price", float("nan")),
    ("price", float("inf")), ("rate_plan", {}), ("state", "unknown"),
    ("current_period_end", "2026-09-01T00:00:00Z"),
])
def test_invalid_subscription_cannot_become_a_plan(field, value):
    record = subscription()
    record[field] = value
    with pytest.raises(cf.api.ProbeError):
        cf.subscriptions_inventory(Client([page([record])]), ACCOUNT)


@pytest.mark.parametrize("value", ["0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"])
def test_timestamp_overflow_is_redacted_and_does_not_abort_other_inventory(value):
    record = subscription()
    record["current_period_start"] = value
    client = Client([page([record]), page([{"id": "project-1", "name": "project-1"}]),
                     page([deployment()])])
    fragments, checks = collection.collect_fragments(
        {"CLOUDFLARE_ACCOUNT_ID": ACCOUNT}, NOW, client,
    )
    statuses = {item["check"]: item["status"] for item in checks}
    assert statuses["cloudflare_subscriptions_inventory"] == "invalid_inventory_timestamp"
    assert statuses["cloudflare_pages_inventory"] == "inventory_validated_not_evidence"
    assert "cloudflare_subscriptions_inventory" not in fragments
    assert "cloudflare_pages_inventory" in fragments
    assert value not in json.dumps(checks)


def test_real_client_budget_bounds_inventory_requests():
    calls = []

    def open_request(request, **kwargs):
        calls.append(request)
        raw = page([{"id": "p", "name": "p"}], total=2, total_pages=2)
        response = io.BytesIO(json.dumps(raw).encode())
        response.status = 200
        return response

    client = cf.api.Client({"STATIC_CLOUDFLARE_READ_TOKEN": "SECRET"},
                           opener=SimpleNamespace(open=open_request))
    client.requests = cf.api.MAX_REQUESTS - 1
    with pytest.raises(cf.api.ProbeError, match="request_budget_exhausted"):
        cf.pages_inventory(client, ACCOUNT)
    assert len(calls) == 1


@pytest.mark.parametrize("publication", [False, True])
def test_inventory_collection_cannot_clear_gate_or_export_contracts(monkeypatch, publication):
    env = {"CLOUDFLARE_ACCOUNT_ID": ACCOUNT}

    def responses():
        return [page([subscription()]), page([{"id": "project-1", "name": "project-1"}]),
                page([deployment()])]

    fragments, checks = collection.collect_fragments(env, NOW, Client(responses()))
    assert len(fragments) == 2
    statuses = {item["check"]: item["status"] for item in checks}
    assert statuses["cloudflare_subscriptions_inventory"] == "inventory_validated_not_evidence"
    assert statuses["cloudflare_pages_inventory"] == "inventory_validated_not_evidence"
    summary = collection.collect(env, NOW, Client(responses()))
    assert summary["status"] == "BLOCKED"
    monkeypatch.setattr(
        gate.verify_limits, "audit", lambda *args, **kwargs: {"status": "BLOCKED", "checks": []},
    )
    result = gate.evaluate(env, NOW, client=Client(responses()), publication=publication,
                           clock=lambda: NOW)
    assert result["status"] == "BLOCKED"
    for output in (summary, result):
        encoded = json.dumps(output)
        assert all(value not in encoded for value in (ACCOUNT, "SECRET", "subscription-1", "Paid"))
        assert all(key not in output for key in ("plans", "metrics", "limits_checked_at"))


@pytest.mark.parametrize("budget", ["requests", "time"])
def test_monitor_prioritizes_inventory_over_optional_reads(monkeypatch, capsys, budget):
    env = {
        "CLOUDFLARE_ACCOUNT_ID": ACCOUNT, "STATIC_CLOUDFLARE_READ_TOKEN": "SECRET",
        "GITHUB_REPOSITORY": "owner/repo", "GITHUB_REPOSITORY_OWNER": "owner",
        "STATIC_GITHUB_READ_TOKEN": "SECRET",
    }
    responses = {
        "usage": {"full_name": "owner/repo", "active_caches_size_in_bytes": 0},
        "storage-limit": {"max_cache_size_gb": 10},
        "subscriptions": page([subscription()]),
        "projects": page([{"id": "project-1", "name": "project-1"}]),
        "deployments": page([deployment()]),
    }
    elapsed = 0
    calls = []

    def open_request(request, **kwargs):
        nonlocal elapsed
        path = request.full_url.split("?")[0].rsplit("/", 1)[1]
        calls.append(path)
        if budget == "time" and path == "graphql":
            elapsed = client.deadline
        response = io.BytesIO(json.dumps(responses.get(path, {})).encode())
        response.status = 200
        return response

    client = cf.api.Client(env, opener=SimpleNamespace(open=open_request), clock=lambda: elapsed)
    if budget == "requests":
        client.requests = cf.api.MAX_REQUESTS - 3
    monkeypatch.setattr(gate.native.api, "Client", lambda *args, **kwargs: client)
    monkeypatch.setattr(
        gate.verify_limits, "audit", lambda *args, **kwargs: {"status": "OK", "checks": []},
    )
    monkeypatch.setattr(gate, "os", SimpleNamespace(environ=env))
    monkeypatch.setattr(sys, "argv", ["collection_gate.py"])
    with pytest.raises(SystemExit) as exit_info:
        gate.main()
    assert exit_info.value.code == 1
    output = capsys.readouterr().out
    assert "SECRET" not in output
    result = json.loads(output)
    assert result["status"] == "BLOCKED" and result["quota_status"] == "UNKNOWN"
    checks = {item["check"]: item for item in result["collection"]}
    for name in ("cloudflare_subscriptions_inventory", "cloudflare_pages_inventory"):
        assert checks[name]["status"] == "inventory_validated_not_evidence"
    assert checks["cloudflare_worker_invocations"]["status"] == "request_budget_exhausted"
    assert checks["cloudflare_worker_invocations"]["observation"] == "UNKNOWN"
    assert not any(key.startswith("github_") for key in checks)
    expected = ["subscriptions", "projects", "deployments"]
    assert calls == expected + (["graphql"] if budget == "time" else [])


@pytest.mark.parametrize("total,projects,expected_deployment_reads", [
    (800, 1, 32), (801, 1, 33), (1001, 1, 41), (800, 2, 64),
])
def test_public_summary_collects_workers_and_invoice_before_pages_exhaust_budget(
    monkeypatch, tmp_path, capsys, total, projects, expected_deployment_reads,
):
    env = {
        "CLOUDFLARE_ACCOUNT_ID": ACCOUNT,
        "STATIC_CLOUDFLARE_READ_TOKEN": "SECRET",
    }
    billing = {
        "id": "private-event", "invoice_id": "private-invoice",
        "type": "invoice", "occurred_at": NOW.isoformat(),
        "currency": "USD", "status": "paid",
        "amount_to_pay": 10, "amount_remaining": 0,
    }
    responses = {
        "subscriptions": page([subscription()]),
        "graphql": {"data": {"viewer": {"accounts": [
            {"workersInvocationsAdaptive": [{"sum": {"requests": 12345}}]},
        ]}}},
        "history": {"success": True, "result": [billing],
                    "result_info": {"page": 1, "per_page": 50, "next_page": False}},
        "projects": page([{"id": f"project-{i}", "name": f"project-{i}"}
                          for i in range(1, projects + 1)]),
    }
    calls = []
    clients = []
    responses["accounts"] = page([{"id": ACCOUNT}])
    responses["accounts"]["result_info"]["per_page"] = 5

    def open_request(request, **kwargs):
        url = urlsplit(request.full_url)
        path = url.path.rsplit("/", 1)[1]
        calls.append(path)
        if path == "projects":
            assert parse_qs(url.query) == {"page": ["1"], "per_page": ["10"]}
        if path == "deployments":
            params = parse_qs(url.query)
            number = int(params["page"][0])
            index = calls.count("deployments") - 1
            assert params == {"page": [str(1 + index // projects)], "per_page": ["25"]}
            name = f"project-{1 + index % projects}"
            assert url.path.endswith(f"/{name}/deployments")
            from uuid import UUID

            records = [
                dict(
                    deployment(name, id=str(UUID(int=(index * 25 + i), version=4))),
                    is_skipped=False, deployment_trigger={"type": "github:push"},
                    stages=[{
                        "name": "build", "status": "success",
                        "started_on": "2026-10-01T00:00:30Z",
                    }],
                )
                for i in range(min(25, total - (number - 1) * 25))
            ]
            data = page(records, number, total, (total + 24) // 25)
            data["result_info"]["per_page"] = 25
        else:
            data = responses[path]
        response = io.BytesIO(json.dumps(data).encode())
        response.status = 200
        response.headers = {
            "Ratelimit": f'"default";r={1200-len(calls)};t=300',
            "Ratelimit-Policy": '"default";q=1200;w=300',
        }
        return response

    real_client = cf.api.Client

    elapsed = [0.0]

    def pause(duration):
        elapsed[0] += duration

    def create_client(*args, **kwargs):
        client = real_client(*args, opener=SimpleNamespace(open=open_request),
                             clock=lambda: elapsed[0], sleep=pause, **kwargs)
        clients.append(client)
        return client

    monkeypatch.setattr(cf.api, "Client", create_client)
    output = tmp_path / "account-mask-output"
    monkeypatch.setattr(gate.quota_summary, "os", SimpleNamespace(environ={
        **env, "GITHUB_ACTIONS": "true", "GITHUB_OUTPUT": str(output),
    }))
    gate.quota_summary.mask_account()
    capsys.readouterr()
    assert output.read_text() == f"account={ACCOUNT}\n"
    monkeypatch.setattr(
        gate.verify_limits, "audit", lambda *args, **kwargs: {"status": "BLOCKED", "checks": []},
    )
    monkeypatch.setattr(gate, "os", SimpleNamespace(environ=env))
    monkeypatch.setattr(gate, "datetime", SimpleNamespace(now=lambda tz: NOW))
    monkeypatch.setattr(sys, "argv", ["collection_gate.py", "--summary"])
    with pytest.raises(SystemExit) as exit_info:
        gate.main()
    report, err = capsys.readouterr()
    assert exit_info.value.code == 1 and "BLOCKED" in report and not err
    assert len(clients) == 2
    assert clients[1].request_limit == cf.api.PAGES_MONITOR_REQUESTS
    assert clients[1].requests == len(calls) - 1
    assert not clients[1].inventory_planned
    assert calls[:5] == ["accounts", "subscriptions", "graphql", "history", "projects"]
    assert calls[5:] == ["deployments"] * expected_deployment_reads
    assert len(calls) == 5 + expected_deployment_reads <= cf.api.PAGES_MONITOR_REQUESTS
    assert f"今回の下限） {total * projects:,} 件 （保持履歴の取得完了" in report
    assert "Pages 取得状態 OK" in report
    assert elapsed[0] < cf.api.PAGES_PROVIDER_WINDOW
    assert "月間500回枠の消費数 UNKNOWN" in report
    assert "Workers \u53d6\u5f97\u72b6\u614b OK" in report
    assert "Workers 呼び出し（アカウント全体・参考値） 12,345 件" in report
    assert "paid\uff09 \u8a18\u9332\u78ba\u8a8d" in report
    assert all(key not in report for key in (
        ACCOUNT, "SECRET", "project-", "private-invoice", "private-event", "USD",
    ))


def test_oversized_inventory_observation_is_opt_in_and_does_not_fetch_another_page():
    rows = [{"id": "a", "name": "a"}]
    oversized = page(rows, total=41, total_pages=41)
    for observe, expected_count in ((False, 0), (True, 1)):
        client = Client([oversized])
        observed = []

        def normalize(row, observed=observed):
            observed.append(row)
            return cf.project(row)

        with pytest.raises(cf.api.ProbeError, match="request_budget_exhausted"):
            cf.paginated(client, "/projects", normalize, per_page=10,
                         observe_oversized_page=observe)
        assert len(observed) == expected_count
        assert len(client.calls) == 1


def test_oversized_inventory_never_observes_invalid_metadata():
    response = page([{"id": "a", "name": "a"}], total=41, total_pages=41)
    response["result_info"]["count"] = 2
    client = Client([response])
    observed = []

    def normalize(row):
        observed.append(row)
        return cf.project(row)

    with pytest.raises(cf.api.ProbeError, match="inconsistent_page_metadata"):
        cf.paginated(client, "/projects", normalize, per_page=10,
                     observe_oversized_page=True)
    assert observed == [] and len(client.calls) == 1


@pytest.mark.parametrize(("case", "expected"), [
    ("missing_metadata", "subscription_metadata_unavailable"),
    ("partial_metadata", "subscription_metadata_unavailable"),
    ("missing_optional", "subscription_fields_unavailable"),
    ("unknown_rate", "unsupported_rate_plan"),
    ("partial_page", "unsupported_subscription_pagination"),
    ("empty", "no_data"),
    ("malformed_metadata", "invalid_page_metadata"),
    ("malformed_optional", "subscription_auxiliary_unavailable"),
    ("contradictory", "inconsistent_page_metadata"),
    ("duplicate", "duplicate_inventory_id"),
])
def test_monitor_contract_unknown_is_separate_from_malformed(case, expected):
    row = subscription()
    rows = [row]
    if case == "empty":
        rows = []
    if case == "duplicate":
        rows = [row, row]
    if case == "missing_optional":
        del row["rate_plan"]["sets"]
    if case == "malformed_optional":
        row["rate_plan"]["sets"] = False
    if case == "unknown_rate":
        row["rate_plan"]["id"] = "future-product"
    response = page(rows)
    if case == "missing_metadata":
        del response["result_info"]
    elif case == "partial_metadata":
        del response["result_info"]["per_page"]
    elif case == "malformed_metadata":
        response["result_info"] = []
    elif case == "contradictory":
        response["result_info"]["count"] = 2
    elif case == "partial_page":
        response["result_info"].update(total_count=2, total_pages=2, per_page=1)
    connection = Client([response])
    with pytest.raises(cf.api.ProbeError, match=expected):
        cf.subscriptions_inventory(connection, ACCOUNT, monitor_diagnostics={})
    assert len(connection.calls) == 1


@pytest.mark.parametrize("absence", ["metadata", "fields", "rate"])
def test_monitor_contract_paid_record_not_hidden_by_unknown(absence):
    row = subscription()
    row["price"] = 5
    if absence == "fields":
        del row["rate_plan"]["sets"]
    if absence == "rate":
        row["rate_plan"]["id"] = "future-product"
    response = page([row])
    if absence == "metadata":
        del response["result_info"]
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"positive_subscription": True}


def test_monitor_contract_complete_does_not_claim_free_plan():
    diagnostics = {}
    value = cf.subscriptions_inventory(
        Client([page([subscription()])]), ACCOUNT, monitor_diagnostics=diagnostics,
    )
    assert value["coverage"] == "subscription_inventory_not_plan" and not diagnostics


@pytest.mark.parametrize("errors", [False, {}, "", None, 0])
def test_monitor_contract_invalid_errors_type_not_known_unknown(errors):
    diagnostics = {}
    response = page([])
    response["errors"] = errors
    del response["result_info"]
    with pytest.raises(cf.api.ProbeError, match="invalid_inventory_response"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics=diagnostics)


@pytest.mark.parametrize("info", [
    {"page": 1, "total_pages": 2},
    {"page": 1, "total_count": 2},
    {"page": 1, "per_page": 10, "total_count": 2},
])
def test_monitor_contract_empty_declared_history_is_fault(info):
    response = page([])
    response["result_info"] = info
    with pytest.raises(cf.api.ProbeError, match="incomplete_inventory|inconsistent_page_metadata"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics={})


def test_monitor_contract_short_first_page_is_fault():
    response = page([subscription()], total=2, total_pages=1)
    with pytest.raises(cf.api.ProbeError, match="inconsistent_page_metadata"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics={})

@pytest.mark.parametrize("paid_first", [False, True])
def test_empty_subscription_object_is_missing_without_hiding_paid_row(paid_first):
    row = subscription()
    row["price"] = 5
    rows = [row, {}] if paid_first else [{}, row]
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_fields_unavailable"):
        cf.subscriptions_inventory(Client([page(rows)]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"positive_subscription": True}


def test_empty_subscription_object_remains_strictly_unverified():
    response = page([{}])
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_shape"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT)
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_fields_unavailable"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert not diagnostics


@pytest.mark.parametrize(("field", "value", "reason"), [
    ("state", 5, "invalid_subscription_state_type"),
    ("state", "unrecognized", "invalid_subscription_state_enum"),
])
def test_monitor_subscription_shape_fault_has_fixed_field_reason(field, value, reason):
    row = subscription()
    target = row["rate_plan"] if field in {"externally_managed", "is_contract", "sets"} else row
    target[field] = value
    with pytest.raises(cf.api.ProbeError, match=reason):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT, monitor_diagnostics={})


def test_monitor_subscription_record_is_not_an_object():
    response = page([{}])
    response["result"] = [None]
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_record_type"):
        cf.subscriptions_inventory(Client([response]), ACCOUNT, monitor_diagnostics={})

@pytest.mark.parametrize("paid_first", [False, True])
def test_monitor_unknown_frequency_still_observes_paid_rows(paid_first):
    unknown = subscription()
    unknown["frequency"] = "future-renewal"
    unknown["id"] = "unknown-frequency"
    paid = subscription()
    paid["price"] = 5
    rows = [paid, unknown] if paid_first else [unknown, paid]
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_frequency_unavailable"):
        cf.subscriptions_inventory(Client([page(rows)]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"positive_subscription": True}


def test_monitor_unknown_frequency_does_not_hide_paid_same_row():
    row = subscription()
    row.update(frequency="future-renewal", price=5)
    diagnostics = {}
    connection = Client([page([row])])
    with pytest.raises(cf.api.ProbeError, match="subscription_frequency_unavailable"):
        cf.subscriptions_inventory(connection, ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"positive_subscription": True}
    assert len(connection.calls) == 1
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_shape"):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT)


@pytest.mark.parametrize(("field", "value", "reason"), [
    ("state", "unrecognized", "invalid_subscription_state_enum"),
    ("price", None, "invalid_subscription_price"),
])
def test_monitor_unknown_frequency_does_not_hide_other_error(field, value, reason):
    row = subscription()
    row.update(frequency="future-renewal")
    row[field] = value
    with pytest.raises(cf.api.ProbeError, match=reason):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT, monitor_diagnostics={})


def test_monitor_unknown_frequency_remains_unknown_without_paid_evidence():
    row = subscription()
    row["frequency"] = "future-renewal"
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_frequency_unavailable"):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert not diagnostics


def test_monitor_unknown_frequency_does_not_hide_malformed_later_row():
    unknown = subscription()
    unknown.update(id="unknown-frequency", frequency="future-renewal")
    invalid = subscription()
    invalid["state"] = None
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_state_type"):
        cf.subscriptions_inventory(
            Client([page([unknown, invalid])]), ACCOUNT, monitor_diagnostics={},
        )

@pytest.mark.parametrize(("field", "value"), [
    ("currency", None), ("frequency", None), ("frequency", []),
    ("rate_plan", None), ("rate_plan.id", 7), ("rate_plan.currency", {}),
    ("rate_plan.scope", False), ("rate_plan.public_name", None),
    ("rate_plan.externally_managed", None), ("rate_plan.is_contract", 0),
    ("rate_plan.sets", None), ("rate_plan.sets", [9]),
])
@pytest.mark.parametrize("paid", [False, True])
def test_monitor_auxiliary_fault_does_not_hide_price_or_state(field, value, paid):
    row = subscription()
    if paid:
        row["price"] = 5
    if field.startswith("rate_plan."):
        row["rate_plan"][field.split(".")[1]] = value
    else:
        row[field] = value
    diagnostics = {}
    connection = Client([page([row])])
    with pytest.raises(cf.api.ProbeError, match="subscription_auxiliary_unavailable"):
        cf.subscriptions_inventory(connection, ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics["subscription_auxiliary_fields"] == [field]
    assert diagnostics.get("positive_subscription", False) is paid
    assert len(connection.calls) == 1
    with pytest.raises(cf.api.ProbeError):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT)


@pytest.mark.parametrize("paid_first", [False, True])
def test_monitor_auxiliary_fault_does_not_hide_other_paid_row(paid_first):
    first = subscription()
    first["id"] = "auxiliary-incomplete"
    first["rate_plan"]["sets"] = None
    second = subscription()
    second["price"] = 3
    rows = [second, first] if paid_first else [first, second]
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_auxiliary_unavailable"):
        cf.subscriptions_inventory(Client([page(rows)]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"subscription_auxiliary_fields": ["rate_plan.sets"],
                           "positive_subscription": True}


def test_monitor_auxiliary_fault_does_not_hide_invalid_later_core_or_duplicate():
    first = subscription()
    first["id"] = "auxiliary-incomplete"
    first["rate_plan"]["sets"] = None
    row = subscription()
    row["price"] = False
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_price"):
        cf.subscriptions_inventory(Client([page([first, row])]), ACCOUNT, monitor_diagnostics={})
    with pytest.raises(cf.api.ProbeError, match="duplicate_inventory_id"):
        cf.subscriptions_inventory(Client([page([first, first])]), ACCOUNT, monitor_diagnostics={})


@pytest.mark.parametrize("price", [True, -1, "5", float("nan")])
def test_monitor_auxiliary_fault_does_not_relax_invalid_core_price(price):
    row = subscription()
    row["price"] = price
    row["rate_plan"]["sets"] = None
    with pytest.raises(cf.api.ProbeError, match="invalid_subscription_price"):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT, monitor_diagnostics={})


def test_monitor_positive_price_without_state_is_explicit_unknown():
    row = subscription()
    row["price"] = 2
    del row["state"]
    row["rate_plan"]["sets"] = None
    diagnostics = {}
    with pytest.raises(cf.api.ProbeError, match="subscription_fields_unavailable"):
        cf.subscriptions_inventory(Client([page([row])]), ACCOUNT, monitor_diagnostics=diagnostics)
    assert diagnostics == {"positive_subscription_state_unknown": True,
                           "subscription_auxiliary_fields": ["rate_plan.sets"]}
