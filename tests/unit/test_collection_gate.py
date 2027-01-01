"""Composition and redaction contracts; fixtures are never live provider evidence."""

import copy
import importlib.util
import json
import sys
from datetime import timedelta
from pathlib import Path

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
