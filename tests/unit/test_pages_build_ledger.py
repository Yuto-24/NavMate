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
