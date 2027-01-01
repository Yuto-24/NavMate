"""Composition and redaction contracts; fixtures are never live provider evidence."""

import copy
import importlib.util
import json
import sys
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sys.path.insert(0, str(ROOT / "scripts/static_ops"))
try:
    gate = load("collection_gate_under_test", ROOT / "scripts/static_ops/collection_gate.py")
finally:
    sys.path.pop(0)
fixtures = load("gate_schema_fixtures", ROOT / "tests/unit/test_static_operations.py")
NOW = fixtures.NOW


def evidence(now=NOW, publication=False):
    report = fixtures.report(now)
    if not publication:
        del report["plans"]["github_runner"]
        for key in ("github_owner", "github_repository"):
            del report["scopes"][key]
        for key in ("actions_storage_gb_hours", "actions_cache_storage_bytes"):
            del report["metrics"][key]
    limit_module = gate.verify_limits
    expected_limits = limit_module.LIMITS if publication else limit_module.MONITOR_LIMITS
    expected_sources = limit_module.SOURCES if publication else limit_module.MONITOR_SOURCES
    for name, limit in expected_limits.items():
        report["metrics"][name]["limit"] = limit
    limits = {
        "status": "OK",
        "limits": dict(expected_limits),
        "limits_checked_at": now.isoformat(),
        "checks": [
            {"source": source, "url": url, "status": "verified", "sha256": "a" * 64}
            for source, url in expected_sources.items()
        ],
    }
    return {
        "plans": report["plans"],
        "plan_observations": {name: now.isoformat() for name in report["plans"]},
        "metrics": report["metrics"],
        "scopes": report["scopes"],
        "limits": limits,
        "now": now,
    }


def test_complete_mode_specific_collection_passes_both_gates():
    assert gate.assemble(**evidence())["observations"] == 7
    result = gate.assemble(**evidence(publication=True), publication=True)
    assert result["gate"] == "free-plans-only"


@pytest.mark.parametrize(
    "name,publication",
    [(name, False) for name in sorted(gate.METRICS)]
    + [(name, True) for name in sorted(gate.PUBLICATION_METRICS)],
)
def test_every_metric_is_required_even_for_publication(name, publication):
    data = evidence(publication=publication)
    del data["metrics"][name]
    with pytest.raises(ValueError, match="incomplete_metric_collection"):
        gate.assemble(**data, publication=publication)


@pytest.mark.parametrize("field", sorted(gate.PLAN_FIELDS))
@pytest.mark.parametrize("section", ["plans", "plan_observations"])
def test_each_plan_and_its_observation_are_required(field, section):
    data = evidence()
    del data[section][field]
    with pytest.raises(ValueError, match="incomplete_plan_collection"):
        gate.assemble(**data)


@pytest.mark.parametrize("hours", [-37, 1])
def test_one_bad_plan_timestamp_cannot_hide_behind_other_fresh_sources(hours):
    data = evidence()
    data["plan_observations"]["workers"] = (NOW + timedelta(hours=hours)).isoformat()
    with pytest.raises(ValueError):
        gate.assemble(**data)


@pytest.mark.parametrize(
    "mutation",
    [
        lambda d: d["limits"].update(status="BLOCKED"),
        lambda d: d["limits"]["checks"].pop(),
        lambda d: d["limits"]["checks"][0].update(status="no_data"),
        lambda d: d["limits"]["checks"][0].update(url="https://untrusted.example"),
        lambda d: d["limits"]["checks"][0].update(sha256=""),
        lambda d: d["limits"]["limits"].update(pages_builds=501),
        lambda d: d["metrics"]["pages_builds"].update(limit=501),
        lambda d: d["limits"].update(limits_checked_at=(NOW - timedelta(days=32)).isoformat()),
    ],
)
def test_limits_must_be_semantically_verified_and_fresh(mutation):
    data = evidence(publication=True)
    mutation(data)
    with pytest.raises(ValueError):
        gate.assemble(**data, publication=True)


def test_publication_preserves_optional_usage_warning_behavior():
    data = evidence()
    data["metrics"]["workers_requests"]["used"] = 100_000
    with pytest.raises(ValueError):
        gate.assemble(**data)
    data = evidence(publication=True)
    data["metrics"]["workers_requests"]["used"] = 100_000
    assert gate.assemble(**data, publication=True)["status"] == "OK"
    data["metrics"]["workers_requests"]["observed_at"] = (NOW - timedelta(hours=37)).isoformat()
    with pytest.raises(ValueError):
        gate.assemble(**data, publication=True)


def test_paid_cache_cannot_be_hidden_by_plan_only_publication():
    data = evidence(publication=True)
    data["metrics"]["actions_cache_storage_bytes"]["billing"]["billed_amount_usd"] = 0.02
    with pytest.raises(ValueError):
        gate.assemble(**data, publication=True)


def test_assembly_does_not_refresh_any_evidence_timestamp(monkeypatch):
    data = evidence()
    oldest = (NOW - timedelta(hours=5)).isoformat()
    limits_time = (NOW - timedelta(days=10)).isoformat()
    data["plan_observations"]["firebase"] = oldest
    data["limits"]["limits_checked_at"] = limits_time
    before = copy.deepcopy(data)
    captured = []
    original = gate.operations.quota

    def validate(report, *args, **kwargs):
        captured.append(copy.deepcopy(report))
        return original(report, *args, **kwargs)

    monkeypatch.setattr(gate.operations, "quota", validate)
    gate.assemble(**data)
    assert data == before
    assert captured[0]["plans_observed_at"] == oldest
    assert captured[0]["limits_checked_at"] == limits_time
    assert captured[0]["metrics"] == before["metrics"]


@pytest.mark.parametrize("publication", [False, True])
def test_no_report_fallback_or_native_data_export(monkeypatch, publication):
    class NoReportEnv(dict):
        def get(self, key, default=None):
            assert key != "STATIC_QUOTA_REPORT", "legacy report must never be consulted"
            return super().get(key, default)

    monkeypatch.setattr(
        gate.native, "collect_fragments",
        lambda *args, **kwargs: (
            {"PRIVATE-owner-data": "SECRET"}, [{"check": "firebase", "status": "no_data"}],
        ),
    )
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kwargs: evidence()["limits"])
    result = gate.evaluate(
        NoReportEnv(STATIC_QUOTA_REPORT="SECRET"), NOW,
        publication=publication, clock=lambda: NOW,
    )
    assert result["status"] == "BLOCKED"
    output = json.dumps(result)
    assert "SECRET" not in output and "PRIVATE" not in output
    assert "metrics" not in result and "plans" not in result and "limits_checked_at" not in result


@pytest.mark.parametrize("publication", [False, True])
def test_collection_revalidates_after_provider_period_rollover(monkeypatch, publication):
    # A valid report at collection start must not authorize publication next month.
    started = NOW.replace(day=30, hour=23, minute=59, second=59)
    data = evidence(started, publication=publication)
    original = gate.assemble
    assert original(**data, publication=publication)["status"] == "OK"
    finished = started + timedelta(seconds=2)
    seen = []

    def complete_collection(*args, **kwargs):
        seen.append(args[-1])
        return original(**{**data, "now": args[-1]}, **kwargs)

    monkeypatch.setattr(gate.native, "collect_fragments", lambda *args, **kwargs: ({}, []))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kwargs: data["limits"])
    monkeypatch.setattr(gate, "assemble", complete_collection)
    result = gate.evaluate({}, started, clock=lambda: finished, publication=publication)
    assert seen == [finished]
    assert result["status"] == "BLOCKED"
    assert result["attempted_at"] == started.isoformat()
    assert result["evaluated_at"] == finished.isoformat()
    assert data["limits"]["limits_checked_at"] == started.isoformat()


def test_collection_blocks_backwards_evaluation_clock(monkeypatch):
    monkeypatch.setattr(gate.native, "collect_fragments", lambda *args, **kwargs: ({}, []))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kwargs: evidence()["limits"])
    monkeypatch.setattr(gate, "assemble", lambda *args, **kwargs: pytest.fail("clock invalid"))
    assert gate.evaluate({}, NOW, clock=lambda: NOW - timedelta(seconds=1))["status"] == "BLOCKED"


@pytest.mark.parametrize("requests", [None, 0, 123456789.5])
def test_workers_private_analytics_never_satisfy_account_quota(monkeypatch, requests):
    env = {"CLOUDFLARE_ACCOUNT_ID": "a" * 32}

    class Client:
        def get(self, service, path, query=None, *, graphql=None):
            if graphql is None:
                raise gate.native.api.ProbeError("http_403")
            assert graphql["variables"]["account"] == env["CLOUDFLARE_ACCOUNT_ID"]
            rows = [] if requests is None else [{"sum": {"requests": requests}}]
            return {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": rows}]}}}

    fragments, checks = gate.native.collect_fragments(env, NOW, Client())
    assert "workers_requests" not in fragments
    name = "cloudflare_worker_invocations"
    if requests is None:
        assert name not in fragments
        assert {"check": name, "status": "invocations_empty", "observation": "UNKNOWN"} in checks
    else:
        assert fragments[name]["requests"] == requests
        assert fragments[name]["queried_at"] == NOW.isoformat()
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kwargs: evidence()["limits"])
    result = gate.evaluate(env, NOW, client=Client(), clock=lambda: NOW)
    assert result["status"] == "BLOCKED" and result["quota_status"] == "UNKNOWN"
    assert "workers_quota_coverage" in result["unresolved_evidence"]
    assert "123456789" not in json.dumps(result) and "a" * 32 not in json.dumps(result)


@pytest.mark.parametrize(("value", "display"), [
    (0, "0 件"), (123456.75, "123,456.75 件"),
    (None, "UNKNOWN"), (False, "UNKNOWN"), (-1, "UNKNOWN"), ("7", "UNKNOWN"),
    (float("nan"), "UNKNOWN"), (float("inf"), "UNKNOWN"), (2**63, "UNKNOWN"),
])
def test_public_workers_reference_uses_single_scoped_query(monkeypatch, capsys, value, display):
    account = "a" * 32
    now = datetime(2027, 1, 2, 3, 4, 5, tzinfo=timezone(timedelta(hours=9)))
    monkeypatch.setattr(gate, "datetime", SimpleNamespace(now=lambda tz: now))
    monkeypatch.setattr(gate, "os", SimpleNamespace(environ={"CLOUDFLARE_ACCOUNT_ID": account}))
    monkeypatch.setattr(sys, "argv", ["collection_gate.py", "--summary"])
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kw: {"checks": []})
    queries = []

    def get(self, service, path, query=None, *, graphql=None):
        assert service == "cloudflare"
        if graphql is None:
            raise gate.native.api.ProbeError("no_data")
        assert path == "/client/v4/graphql"
        queries.append(graphql["variables"])
        rows = [] if value is None else [{"sum": {"requests": value}, "name": "SECRET"}]
        return {"data": {"viewer": {"accounts": [{"workersInvocationsAdaptive": rows}]}}}

    monkeypatch.setattr(gate.native.api.Client, "get", get)
    with pytest.raises(SystemExit) as exit_info:
        gate.main()
    out, err = capsys.readouterr()
    assert exit_info.value.code == 1 and not err and "BLOCKED" in out
    assert queries == [{"account": account, "start": "2027-01-01T00:00:00+00:00",
                        "end": "2027-01-01T18:04:05+00:00"}]
    assert f"Workers 呼び出し（アカウント全体・参考値） {display}" in out
    assert "Freeプランの適用 UNKNOWN" in out and "日次枠の消費数 UNKNOWN" in out
    assert all(s not in out for s in ("SECRET", account, "GitHub"))
    assert ("参考値が無料枠の80%超" in out) == (value == 123456.75)
    if display != "UNKNOWN":
        assert "2027-01-01 00:00:00" in out and "観測時刻 2027-01-01 18:04:05 UTC" in out
        assert all(s in out for s in ("サンプリング", "キャッシュ", "拒否"))
    else:
        assert "Workers 取得状態 UNKNOWN" in out
        if value is None:
            assert "INVOCATIONS_EMPTY" in out


@pytest.mark.parametrize("invalid", [
    "scope", "start", "queried_at", "backwards", "utc_reset", "stale", "bad_shape",
])
def test_workers_reference_rejects_mismatched_fragments_and_utc_rollover(monkeypatch, invalid):
    started = datetime(2027, 1, 1, 23, 59, 59, tzinfo=UTC)
    finished = started + timedelta(seconds={"backwards": -1, "utc_reset": 1,
                                             "stale": 37 * 3600}.get(invalid, 0))
    local = timezone(timedelta(hours=9))
    account = "a" * 32
    fragment = {"scope": account, "start": "2027-01-01T00:00:00+00:00",
                "queried_at": started.isoformat(), "requests": 76543}
    if invalid in fragment:
        fragment[invalid] = "PRIVATE\n::warning::"
    elif invalid == "bad_shape":
        fragment = []
    monkeypatch.setattr(gate.native.api, "worker_invocations", lambda *args: fragment)
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kw: {"checks": []})

    def get(*args, **kwargs):
        raise gate.native.api.ProbeError("no_data")

    status, report = gate.evaluate(
        {"CLOUDFLARE_ACCOUNT_ID": account}, started.astimezone(local),
        client=SimpleNamespace(get=get), summary=True, clock=lambda: finished.astimezone(local),
    )
    assert status == "BLOCKED" and "Workers 取得状態 UNKNOWN" in report
    assert "Workers 呼び出し（アカウント全体・参考値） UNKNOWN" in report
    assert all(s not in report for s in ("76,543", "76543", "PRIVATE", "::warning", account))
    if invalid == "utc_reset":
        assert "PERIOD_CHANGED" in report


def test_summary_unexpected_failure_never_prints_exception(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("SECRET\n::warning::")

    monkeypatch.setattr(gate, "evaluate", fail)
    monkeypatch.setattr(sys, "argv", ["collection_gate.py", "--summary"])
    with pytest.raises(SystemExit) as exit:
        gate.main()
    assert exit.value.code == 1
    assert capsys.readouterr() == ("BLOCKED / UNKNOWN\n", "")

def test_monitor_does_not_read_github_even_when_credentials_are_present():
    class Client:
        def get(self, service, *args, **kwargs):
            assert service != "github"
            raise gate.native.api.ProbeError("http_403")
    env = {"GITHUB_REPOSITORY": "owner/repo", "GITHUB_REPOSITORY_OWNER": "owner",
           "STATIC_ACTIONS_READ_TOKEN": "unused-credential"}
    fragments, checks = gate.native.collect_fragments(env, NOW, Client())
    assert all(not key.startswith("github_") for key in fragments)
    assert all(not check["check"].startswith("github_") for check in checks)

def test_monitor_schema_cannot_authorize_publication():
    data = evidence()
    report = {"schema_version": 3, "plans": data["plans"], "metrics": data["metrics"],
              "scopes": data["scopes"], "plans_observed_at": NOW.isoformat(),
              "limits_checked_at": NOW.isoformat()}
    for collected in (True, False):
        with pytest.raises(ValueError, match="Monitor-only"):
            gate.operations.quota(
                report, NOW, data["scopes"], publication=True, collected=collected,
            )


def summary_evidence():
    data = evidence()
    project = data["scopes"]["firebase_project"]
    account = "a" * 32
    data["scopes"]["cloudflare_account"] = account
    fragments = {name: metric for name, metric in data["metrics"].items()
                 if name in {"firestore_reads", "firestore_writes", "firestore_storage_bytes"}}
    fragments.update(
        firebase_identity_and_spark={"project": project, "plan": "Spark",
                                     "observed_at": NOW.isoformat()},
        cloudflare_subscriptions_inventory={"subscriptions": []},
        cloudflare_pages_inventory={"coverage": "retained_inventory_not_quota"},
        pages_observed_builds={"month": NOW.strftime("%Y-%m"), "observed_starts": 0,
                               "retained_scan_complete": True},
        cloudflare_worker_invocations={
            "scope": account, "start": NOW.replace(hour=0, minute=0, second=0,
                                                   microsecond=0).isoformat(),
            "queried_at": NOW.isoformat(), "requests": 0,
        },
    )
    checks = [{"check": key, "status": status} for key, status in (
        ("cloudflare_subscriptions_inventory", "inventory_validated_not_evidence"),
        ("cloudflare_pages_inventory", "inventory_validated_not_evidence"),
        ("cloudflare_worker_invocations", "analytics_collected_not_quota_evidence"),
        ("firestore_deletes", "no_data"),
        ("daily_quota", "quota_response_validated"),
    )]
    return dict(started=NOW, finished=NOW, scopes=data["scopes"], fragments=fragments,
                partial={}, checks=checks, audit=data["limits"], diagnostics={})


@pytest.mark.parametrize("kind", ["firestore_reads", "firestore_writes",
                                 "firestore_storage_bytes", "pages_builds", "workers_requests"])
@pytest.mark.parametrize("over", [False, True])
def test_summary_monitor_strictly_over_eighty(kind, over):
    data = summary_evidence()
    limit = gate.verify_limits.MONITOR_LIMITS[kind]
    value = limit * 4 // 5 + int(over)
    if kind == "pages_builds":
        data["fragments"]["pages_observed_builds"]["observed_starts"] = value
    elif kind == "workers_requests":
        data["fragments"]["cloudflare_worker_invocations"]["requests"] = value
    else:
        data["fragments"][kind]["used"] = value
    # The storage limit is not divisible by 5; floor is below 80%.
    errors = gate.quota_summary.monitor_errors(**data)
    assert bool(errors) is over
    if over:
        assert len(errors) == 1 and "80%超" in errors[0]


@pytest.mark.parametrize("failure", ["read", "delete", "pages", "worker", "billing",
                                    "invoice", "charge", "subscription", "limits"])
def test_summary_monitor_rejects_observed_faults(failure):
    data = summary_evidence()
    if failure == "read":
        del data["fragments"]["firestore_reads"]
    elif failure == "delete":
        data["checks"][3]["status"] = "http_429"
    elif failure == "pages":
        data["checks"][1]["status"] = "http_429"
    elif failure == "worker":
        data["checks"][2]["status"] = "http_403"
    elif failure == "billing":
        del data["fragments"]["firebase_identity_and_spark"]
    elif failure == "invoice":
        data["diagnostics"]["invoice"] = None
    elif failure == "charge":
        data["diagnostics"]["positive_bill"] = True
    elif failure == "subscription":
        data["fragments"]["cloudflare_subscriptions_inventory"]["subscriptions"] = [
            {"price": 1, "state": "Provisioned"},
        ]
    else:
        data["audit"]["status"] = "BLOCKED"
    assert gate.quota_summary.monitor_errors(**data)


def test_summary_evaluation_ok_with_known_unknowns(monkeypatch):
    data = summary_evidence()
    monkeypatch.setattr(gate.native, "collect_fragments",
                        lambda *a, **kw: (data["fragments"], data["checks"]))
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *a, **kw: data["audit"])
    monkeypatch.setattr(gate, "assemble", lambda *a, **kw: pytest.fail("publication gate reused"))
    env = {"CLOUDFLARE_ACCOUNT_ID": data["scopes"]["cloudflare_account"],
           "VITE_FIREBASE_PROJECT_ID": data["scopes"]["firebase_project"]}
    checks = data["checks"]
    checks.append({"check": "firebase_identity_and_spark",
                   "status": "fragment_collected_not_complete_report"})
    status, out = gate.evaluate(env, NOW, client=object(), summary=True, clock=lambda: NOW)
    assert status == "OK"
    assert "UNKNOWN" in out and "総合判定 **OK**" in out


@pytest.mark.parametrize("status", ["invalid_quota_series", "http_429"])
def test_summary_monitor_daily_failure_is_not_known_delete_no_data(status):
    data = summary_evidence()
    data["checks"][-1]["status"] = status
    errors = gate.quota_summary.monitor_errors(**data)
    assert "Firestore 日次利用量の取得失敗" in errors
    assert "Firestore 削除の取得失敗" in errors


@pytest.mark.parametrize("status", [
    "http_403", "no_data", "subscription_metadata_unavailable",
    "subscription_fields_unavailable", "unsupported_subscription_pagination",
    "unsupported_rate_plan", "subscription_frequency_unavailable",
    "subscription_auxiliary_unavailable",
])
def test_summary_monitor_known_subscription_gap_is_not_failure(status):
    data = summary_evidence()
    del data["fragments"]["cloudflare_subscriptions_inventory"]
    data["checks"][0]["status"] = status
    assert not gate.quota_summary.monitor_errors(**data)
    assert gate.quota_summary.reason(status) == status.upper()
    data["diagnostics"]["positive_subscription"] = True
    assert gate.quota_summary.monitor_errors(**data) == ["Cloudflare 有料契約を確認"]


@pytest.mark.parametrize("status", [
    "http_429", "http_503", "transport_failed", "invalid_shape",
    "invalid_page_metadata", "inconsistent_page_metadata", "request_budget_exhausted",
    "invalid_subscription_record_type", "invalid_subscription_frequency_type",
    "invalid_subscription_state_type",
    "invalid_subscription_state_enum", "invalid_subscription_rate_plan_type",
    "invalid_subscription_externally_managed_type", "invalid_subscription_is_contract_type",
    "invalid_subscription_rate_plan_sets_type",
])
def test_summary_monitor_subscription_real_fault_still_fails(status):
    data = summary_evidence()
    del data["fragments"]["cloudflare_subscriptions_inventory"]
    data["checks"][0]["status"] = status
    assert gate.quota_summary.monitor_errors(**data) == ["Cloudflare 契約情報の取得失敗"]
    expected = "INVALID_RESPONSE" if status == "invalid_shape" else status.upper()
    assert gate.quota_summary.reason(status) == expected

def test_summary_monitor_auxiliary_and_positive_unknown_is_redacted(monkeypatch):
    data = summary_evidence()
    del data["fragments"]["cloudflare_subscriptions_inventory"]
    data["checks"][0]["status"] = "subscription_auxiliary_unavailable"
    data["checks"].append({"check": "firebase_identity_and_spark",
                           "status": "fragment_collected_not_complete_report"})
    data["diagnostics"].update(
        subscription_auxiliary_fields=["rate_plan.sets", "PRIVATE VALUE", "frequency"],
        positive_subscription_state_unknown=True,
    )
    assert not gate.quota_summary.monitor_errors(**data)
    args = data.copy()
    args["status"] = "OK"
    args["invoice"] = False
    out = gate.quota_summary.render(**args)
    assert "契約補助情報 UNKNOWN（frequency、rate_plan.sets）" in out
    assert "契約の正の価格を確認、契約状態 UNKNOWN" in out
    assert "PRIVATE VALUE" not in out
    assert "SUBSCRIPTION_AUXILIARY_UNAVAILABLE" in out
    args["diagnostics"]["positive_subscription"] = True
    assert gate.quota_summary.monitor_errors(**data) == ["Cloudflare 有料契約を確認"]
