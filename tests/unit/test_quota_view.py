import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts.static_ops import quota_view as view

ROOT = Path(__file__).parents[2]
NOW = datetime(2026, 10, 3, 12, tzinfo=UTC)
LIMITS = {"status": "OK", "limits": view.verify_limits.LIMITS}


def test_cli_refuses_redirected_output():
    result = subprocess.run(
        [sys.executable, "scripts/static_ops/quota_view.py"], cwd=ROOT,
        env={}, capture_output=True, timeout=5,
    )
    assert result.returncode == 2
    assert not result.stdout and not result.stderr


@pytest.mark.parametrize("marker", ["GITHUB_ACTIONS", "CI"])
def test_cli_refuses_ci_even_with_terminal(monkeypatch, marker):
    monkeypatch.setenv(marker, "true")
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.setattr(view.native, "collect_fragments", lambda *a, **k: pytest.fail())
    assert view.main() == 2


def cache():
    return {
        "observed_at": NOW.isoformat(), "used": 9 * 1024**3,
        "limit": 10 * 1024**3, "window": "instant", "scope": "SECRET",
    }


def test_local_entrypoint_never_emits_native_fields(monkeypatch, capsys):
    calls = []

    def collect(env, started, *, partial):
        assert env is os.environ
        calls.append(started)
        return {
            "github_cache_usage": dict(cache(), observed_at=started.isoformat()),
            "github_actions_storage_summary": {"unit": "SECRET", "grossQuantity": 123456789},
        }, [{"check": "github_cache_configuration", "status": "http_402"}]

    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.setattr(view.native, "collect_fragments", collect)
    monkeypatch.setattr(view.verify_limits, "audit", lambda started: calls == [started] and LIMITS)
    assert view.main() == 1
    out = capsys.readouterr().out
    assert "SECRET" not in out and "123456789" not in out
    assert "402" in out and "80%" in out and "BLOCKED" in out


def test_estimates_and_subtotals_never_get_remaining_quota():
    fragments = {
        "cloudflare_worker_invocations": {"requests": 99123, "scope": "SECRET"},
        "firestore_storage_bytes": dict(cache(), used=1024, limit=1024**3),
    }
    partial = {"firestore_reads": {"used": 45001, "observed_at": NOW.isoformat()}}
    checks = [{"check": "firestore_reads", "status": "incomplete_daily_coverage"}]
    out = view.render(NOW, NOW, fragments, checks, partial, LIMITS)
    assert "SECRET" not in out and "80%" not in out
    assert "1,024 | 1,073,741,824 | 1,073,740,800" in out
    assert "UNKNOWN | 100,000 | UNKNOWN" in out and "99,123" in out
    assert "UNKNOWN | 50,000 | UNKNOWN" in out and "45,001" in out
    after = view.render(NOW, NOW + timedelta(days=1), fragments, checks, partial, LIMITS)
    assert "99,123" not in after and "45,001" not in after
    stale = view.render(NOW, NOW + timedelta(hours=37), fragments, checks, partial, LIMITS)
    assert "1,073,740,800" not in stale


def test_free_headroom_requires_current_verified_limits_and_keeps_config_separate():
    fragments = {"github_cache_usage": cache()}
    out = view.render(NOW, NOW, fragments, [], {}, {"status": "BLOCKED"})
    assert "9,663,676,416 | UNKNOWN | UNKNOWN" in out
    assert "80%" not in out
    fragments["github_cache_configuration"] = dict(cache(), configured_limit=9 * 1024**3)
    out = view.render(NOW, NOW, fragments, [], {}, LIMITS)
    assert "9,663,676,416 | 10,737,418,240 | 1,073,741,824" in out
    assert "9,663,676,416 | — | 0" in out
    assert "80%" in out


def test_missing_billing_never_grants_spark_or_remaining_capacity():
    partial = {"firestore_storage_bytes": dict(cache(), used=900000000, limit=1024**3)}
    checks = [
        {"check": "firebase_identity_and_spark", "status": "billing_http_429"},
        {"check": "firestore_storage_bytes", "status": "unverified_billing"},
    ]
    out = view.render(NOW, NOW, {}, checks, partial, LIMITS)
    assert "Cloud Billing HTTP 429" in out and "Spark" not in out
    assert "900,000,000 | 1,073,741,824 | UNKNOWN" in out
    assert "80%" not in out


def test_monthly_gigabyte_hours_and_absent_skus_in_private_cli(monkeypatch, capsys):
    class Client:
        def get(self, service, path, query=None):
            if path.endswith("/actions/cache/usage"):
                raise view.native.api.ProbeError("missing_credential")
            assert service == "github" and path == "/users/owner/settings/billing/usage/summary"
            row = {
                "product": "Actions", "sku": "actions_storage", "unitType": "gigabyte-hours",
                "grossQuantity": 1234.567, "grossAmount": 42.17, "discountAmount": 42.17,
                "netAmount": 0,
            }
            return {
                "user": "owner", "timePeriod": {k: query[k] for k in ("year", "month")},
                "usageItems": [row] if query["sku"] == "actions_storage" else [],
            }

    monkeypatch.setattr(view, "datetime", SimpleNamespace(now=lambda zone: NOW))
    monkeypatch.setattr(view.os, "environ", {
        "GITHUB_REPOSITORY": "owner/repo", "GITHUB_REPOSITORY_OWNER": "owner",
    })
    for stream in (sys.stdin, sys.stdout):
        monkeypatch.setattr(stream, "isatty", lambda: True)
    monkeypatch.setattr(view.native.api, "Client", lambda *a, **kw: Client())
    monkeypatch.setattr(view.verify_limits, "audit", lambda started: LIMITS)
    assert view.main(["--details"]) == 1
    out = capsys.readouterr().out
    assert "1,234.567 | UNKNOWN | UNKNOWN" in out and "GB-hours" in out
    assert "明細の純額 0" in out and "42.17" not in out
    assert "GitHub Actions ストレージ (2026-10 UTC)" in out
    assert "| GitHub Compute 付属枠 (USD) | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |" in out
    assert "BLOCKED" in out and "80%" not in out
    for label in ("Packages", "キャッシュ"):
        assert f"| GitHub {label} (2026-10 UTC) | UNKNOWN | UNKNOWN | UNKNOWN" in out


def test_inventory_and_spark_do_not_establish_invoice_or_outbound():
    out = view.render(NOW, NOW, {
        "cloudflare_subscriptions_inventory": [{}],
        "cloudflare_worker_invocations": {"requests": 7},
        "firebase_identity_and_spark": {},
    }, [], {}, LIMITS)
    assert "| Cloudflare 確定請求 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |" in out
    assert "| Firestore 月間転送 (B) | UNKNOWN | 10,737,418,240 | UNKNOWN | UNKNOWN |" in out
    assert "BLOCKED" in out
