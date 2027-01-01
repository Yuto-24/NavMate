import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from scripts.static_ops import pages_build_ledger as ledger

ACCOUNT = "a" * 32
PROJECT = {"id": "project-id", "name": "project-name"}
NOW = datetime(2027, 1, 3, tzinfo=UTC)


def row(**changes):
    value = dict(
        id=str(uuid4()), project_id=PROJECT["id"], project_name=PROJECT["name"],
        created_on="2027-01-01T00:00:00Z", modified_on="2027-01-01T03:00:00Z",
        environment="preview", is_skipped=False, deployment_trigger={"type": "github:push"},
        stages=[{"name": "build", "status": "failure", "started_on": "2027-01-01T01:00:00Z"}],
    )
    value.update(changes)
    return value


def client(rows):
    class Client:
        requests = 0
        request_limit = 40

        def get(self, service, path, query):
            self.requests += 1
            assert service == "cloudflare"
            items = [PROJECT] if path.endswith("/projects") else rows
            return {"success": True, "result": items, "result_info": dict(
                page=query["page"], per_page=query["per_page"], count=len(items),
                total_count=len(items), total_pages=1 if items else 0,
            )}
    return Client()


def test_actual_build_starts_excluding_direct_and_skipped():
    rows = [row(), row(environment="production", stages=[
        {"name": "build", "status": "active", "started_on": "2027-01-01T01:00:00Z"}]),
        row(deployment_trigger={"type": "ad_hoc"}, stages=[]),
        row(is_skipped=True, stages=[]),
        row(stages=[{"name": "build", "status": "canceled", "started_on": None}]),
        row(stages=[{"name": "build", "status": "idle", "started_on": None}]),
    ]
    source = client(rows)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert scan.retained_scan_complete and len(scan.starts) == 2
    assert source.requests == 2
    rendered = json.dumps(scan.summary())
    assert ACCOUNT not in rendered and PROJECT["name"] not in rendered
    assert all(item["id"] not in rendered for item in rows)
    assert scan.summary()["quota_status"] == "UNKNOWN"


def test_incomplete_and_unverified_zero():
    valid = row()
    malformed = row(stages=[{"name": "build", "status": "success", "started_on": None}])
    scan = ledger.collect(client([valid, malformed]), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and scan.summary()["observed_starts"] == 1
    assert ledger.collect(client([malformed]), ACCOUNT, NOW).summary()["observed_starts"] is None
    assert ledger.collect(client([]), ACCOUNT, NOW).summary()["observed_starts"] == 0


def test_duplicate_and_conflict():
    valid = row()
    scan = ledger.collect(client([valid, valid]), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and len(scan.starts) == 1
    duplicate = dict(valid, stages=[{"name": "build", "status": "success",
                                    "started_on": "2027-01-01T02:00:00Z"}])
    scan = ledger.collect(client([valid, duplicate]), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and len(scan.starts) == 1


def test_utc_boundary_and_merge_across_deleted_and_retry():
    valid = row()
    old = row(created_on="2026-12-31T23:00:00Z", stages=[
        {"name": "build", "status": "success", "started_on": "2027-01-01T00:30:00+01:00"}])
    scan = ledger.collect(client([valid, old]), ACCOUNT, NOW)
    assert len(scan.starts) == 1 and scan.retained_scan_complete
    original = ledger.merge(None, scan, NOW)
    retry = dict(valid, stages=[{"name": "build", "status": "success",
                                 "started_on": "2027-01-01T02:00:00Z"}])
    scan2 = ledger.collect(client([retry]), ACCOUNT, NOW + timedelta(hours=1))
    merged = ledger.merge(original, scan2, NOW + timedelta(hours=1))
    assert ledger.ledger_summary(merged)["observed_starts"] == 1
    later = NOW + timedelta(hours=2)
    empty = ledger.collect(client([]), ACCOUNT, later)
    assert ledger.ledger_summary(ledger.merge(merged, empty, later))["observed_starts"] == 1
    next_month = datetime(2027, 2, 1, tzinfo=UTC)
    next_scan = ledger.collect(client([]), ACCOUNT, next_month)
    next_ledger = ledger.merge(merged, next_scan, next_month)
    assert ledger.ledger_summary(next_ledger)["observed_starts"] == 0
    with pytest.raises(ledger.cf.api.ProbeError):
        ledger.merge(merged, ledger.collect(client([]), "b" * 32, later), later)
    with pytest.raises(ledger.cf.api.ProbeError):
        ledger.merge(merged, empty, next_month)
    assert ACCOUNT not in json.dumps(merged) and valid["id"] not in json.dumps(merged)


@pytest.mark.parametrize("name", ["queued", "initialize", "clone_repo"])
def test_prebuild_current_stage_does_not_stop_following_rows(name):
    pending = row(stages=[], latest_stage={"name": name, "status": "active",
                                           "started_on": "2027-01-01T01:00:00Z"})
    scan = ledger.collect(client([pending, row()]), ACCOUNT, NOW)
    assert scan.retained_scan_complete and len(scan.starts) == 1


def test_latest_stage_build_and_idle_placeholder():
    stage = {"name": "build", "status": "active", "started_on": "2027-01-01T01:00:00Z"}
    active = row(latest_stage=stage, stages=[
        {"name": "clone_repo", "status": "success", "started_on": "2027-01-01T00:10:00Z"},
        {"name": "build", "status": "idle", "started_on": None},
    ])
    scan = ledger.collect(client([active]), ACCOUNT, NOW)
    assert scan.retained_scan_complete and len(scan.starts) == 1
    contradictory = dict(active, stages=[dict(stage, started_on="2027-01-01T01:00:00.001Z")])
    scan = ledger.collect(client([contradictory]), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and scan.summary()["observed_starts"] is None


def test_same_id_timestamp_correction_and_new_id():
    original = row()
    first = ledger.merge(None, ledger.collect(client([original]), ACCOUNT, NOW), NOW)
    correction = dict(original, stages=[
        {"name": "build", "status": "success", "started_on": "2027-01-01T01:00:00.001Z"},
    ])
    later = NOW + timedelta(minutes=1)
    current = ledger.collect(client([correction, row()]), ACCOUNT, later)
    updated = ledger.merge(first, current, later)
    assert ledger.ledger_summary(updated)["observed_starts"] == 2
    with pytest.raises(ledger.cf.api.ProbeError):
        ledger.merge(dict(first, version=1), current, later)


def test_public_summary_contains_only_the_approved_observation():
    valid = row()
    scan = ledger.collect(client([valid]), ACCOUNT, NOW)
    assert scan.public_summary() == {
        "month": "2027-01", "observed_starts": 1, "retained_scan_complete": True,
    }
    assert "scope" not in json.dumps(scan.public_summary())
    assert valid["id"] not in json.dumps(scan.public_summary())


@pytest.mark.parametrize(
    "count,complete,finish,expected",
    [
        (2, True, NOW, "2 件 （保持履歴の取得完了"),
        (1, False, NOW, "1 件 （一部取得・欠測あり"),
        (0, True, NOW, "0 件 （保持履歴の取得完了"),
        (0, False, NOW, "UNKNOWN （取得不能"),
        (None, False, NOW, "UNKNOWN （取得不能"),
        (True, True, NOW, "UNKNOWN （取得不能"),
        (5, True, NOW + timedelta(days=2), "UNKNOWN （観測期限切れ"),
    ],
)
def test_public_summary_distinguishes_lower_bound_and_unknown(count, complete, finish, expected):
    from scripts.static_ops import quota_summary

    scopes = {"firebase_project": "SECRET", "github_repository": "SECRET"}
    fragments = {"pages_observed_builds": {
        "month": "2027-01", "observed_starts": count, "retained_scan_complete": complete,
        "raw_data": "PRIVATE_SECRET",
    }}
    checks = [{"check": name, "status": "no_data"} for name in (
        "firebase_identity_and_spark", "github_cache_configuration",
        "cloudflare_pages_inventory", "cloudflare_worker_invocations",
    )]
    report = quota_summary.render(
        "BLOCKED", NOW, finish, scopes, fragments, {}, checks, {"checks": []}, False, {},
    )
    assert "今回の下限） " + expected in report
    assert "月間500回枠の消費数 UNKNOWN" in report
    assert "SECRET" not in report


def test_public_summary_invalidates_count_across_utc_month():
    from scripts.static_ops import quota_summary

    start = datetime(2027, 1, 31, 23, 59, tzinfo=UTC)
    finish = start + timedelta(minutes=2)
    scopes = {"firebase_project": "SECRET", "github_repository": "SECRET"}
    fragments = {"pages_observed_builds": {
        "month": "2027-01", "observed_starts": 99, "retained_scan_complete": True,
    }}
    checks = [{"check": name, "status": "no_data"} for name in (
        "firebase_identity_and_spark", "github_cache_configuration",
        "cloudflare_pages_inventory", "cloudflare_worker_invocations",
    )]
    report = quota_summary.render(
        "BLOCKED", start, finish, scopes, fragments, {}, checks, {"checks": []}, False, {},
    )
    assert "今回の下限） UNKNOWN （UTC月切替" in report
    assert "99 件" not in report


@pytest.mark.parametrize("kind", ["skipped", "started", "malformed"])
@pytest.mark.parametrize("other_start", [True, False])
def test_account_wide_duplicate_uuid_is_conflicting(kind, other_start):
    other_project = {"id": "other-project-id", "name": "other-project"}
    original = row()
    collision = dict(
        original, id=original["id"].upper(), project_id=other_project["id"],
        project_name=other_project["name"],
    )
    if kind == "skipped":
        collision.update(is_skipped=True, stages=[])
    elif kind == "malformed":
        collision.update(stages=[{"name": "build", "status": "success", "started_on": None}])
    second_rows = [collision]
    if other_start:
        second_rows.append(row(project_id=other_project["id"], project_name=other_project["name"]))

    class Client:
        def get(self, service, path, query):
            assert service == "cloudflare"
            if path.endswith("/projects"):
                rows = [PROJECT, other_project]
            elif f"/{PROJECT['name']}/deployments" in path:
                rows = [original]
            else:
                rows = second_rows
            return {"success": True, "result": rows, "result_info": {
                "page": query["page"], "per_page": query["per_page"], "count": len(rows),
                "total_count": len(rows), "total_pages": 1,
            }}

    result = ledger.collect(Client(), ACCOUNT, NOW)
    assert result.status == "duplicate_inventory_id"
    assert not result.retained_scan_complete
    expected = 1 if other_start and kind != "malformed" else None
    assert result.public_summary()["observed_starts"] == expected

@pytest.mark.parametrize("include_start", [False, True])
def test_large_retained_history_keeps_only_first_page_observation(include_start):
    rows = [
        row(deployment_trigger={"type": "ad_hoc"}, stages=[]),
        row(is_skipped=True, stages=[]),
        row(stages=[{"name": "build", "status": "idle", "started_on": None}]),
    ]
    if include_start:
        rows.append(row())

    class Client:
        def __init__(self):
            self.calls = []

        def get(self, service, path, query):
            assert service == "cloudflare"
            self.calls.append(path)
            if path.endswith("/projects"):
                items, total, pages = [PROJECT], 1, 1
            else:
                items, total, pages = rows, 820, 41
            return {"success": True, "result": items, "result_info": {
                "page": query["page"], "per_page": query["per_page"], "count": len(items),
                "total_count": total, "total_pages": pages,
            }}

    source = Client()
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert len(source.calls) == 2
    assert scan.status == "request_budget_exhausted"
    assert not scan.retained_scan_complete
    assert scan.public_summary()["observed_starts"] == (1 if include_start else None)
