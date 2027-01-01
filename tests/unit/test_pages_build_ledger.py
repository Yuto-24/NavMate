import io
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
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


class ProjectInventory:
    """Paginate synthetic responses independently of the monitor's choice of requests."""

    def __init__(self, projects, deployments=None, budget=39):
        self.projects = projects
        self.deployments = deployments or {}
        self.request_limit = budget
        self.requests = 0
        self.calls = []

    def get(self, service, path, query):
        assert service == "cloudflare" and self.requests < self.request_limit
        self.requests += 1
        prefix = f"/client/v4/accounts/{ACCOUNT}/pages/projects"
        page, size = query["page"], query["per_page"]
        if path == prefix:
            records = self.projects
            assert size == 10
        else:
            name = path.split("/")[-2]
            assert path == f"{prefix}/{name}/deployments" and size == 25
            records = self.deployments.get(name, [])
        self.calls.append((path, page, size))
        rows = records[(page - 1) * size:page * size]
        return {"success": True, "result": rows, "result_info": {
            "page": page, "per_page": size, "count": len(rows), "total_count": len(records),
            "total_pages": (len(records) + size - 1) // size,
        }}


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
    assert scan.status == "duplicate_inventory_id" and not scan.retained_scan_complete
    assert len(scan.starts) == 1
    duplicate = dict(valid, stages=[{"name": "build", "status": "success",
                                    "started_on": "2027-01-01T02:00:00Z"}])
    scan = ledger.collect(client([valid, duplicate]), ACCOUNT, NOW)
    assert scan.status == "duplicate_inventory_id" and not scan.retained_scan_complete
    assert scan.public_summary()["observed_starts"] is None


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
        "failed_stage": None, "has_observations": True,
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
        "failed_stage": None if complete else "deployment_inventory",
        "has_observations": bool(count),
        "raw_data": "PRIVATE_SECRET",
    }}
    checks = [{"check": name, "status": "no_data"} for name in (
        "firebase_identity_and_spark", "github_cache_configuration",
        "cloudflare_worker_invocations",
    )]
    inventory = "cloudflare_pages_inventory"
    if complete:
        fragments[inventory] = {"coverage": "retained_inventory_not_quota"}
    checks.append({"check": inventory, "status": (
        "inventory_validated_not_evidence" if complete else "incomplete_inventory"
    )})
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
    scopes = {"firebase_project": "SECRET", "cloudflare_account": ACCOUNT}
    fragments = {"pages_observed_builds": {
        "month": "2027-01", "observed_starts": 99, "retained_scan_complete": True,
    }}
    inventory = "cloudflare_pages_inventory"
    fragments[inventory] = {"coverage": "retained_inventory_not_quota"}
    checks = [{"check": name, "status": "no_data"} for name in (
        "firebase_identity_and_spark", "cloudflare_worker_invocations",
    )]
    checks.append({"check": inventory, "status": "inventory_validated_not_evidence"})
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
    expected = 1 if other_start else None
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
                items, total, pages = rows, 1025, 41
            return {"success": True, "result": items, "result_info": {
                "page": query["page"], "per_page": query["per_page"], "count": len(items),
                "total_count": total, "total_pages": pages,
            }}

    source = Client()
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert len(source.calls) == 2
    assert scan.status == "inventory_oversized"
    assert not scan.retained_scan_complete
    assert scan.public_summary()["observed_starts"] == (1 if include_start else None)


def test_malformed_rows_do_not_hide_later_conflicts_or_starts_on_the_same_page():
    original = row()
    skipped = dict(original, stages=[], is_skipped=True)
    valid = row()
    source = client([original, row(stages="SECRET"), skipped, valid])
    result = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2 and not result.retained_scan_complete
    assert result.starts == ledger.collect(client([valid]), ACCOUNT, NOW).starts


@pytest.mark.parametrize("change", [
    {"is_skipped": True}, {"deployment_trigger": {"type": "ad_hoc"}},
], ids=["skipped", "ad_hoc"])
@pytest.mark.parametrize("conflict_first", [False, True])
@pytest.mark.parametrize("other_start", [False, True])
def test_same_project_contradictory_history_excludes_only_its_uuid(
    change, conflict_first, other_start,
):
    original = row()
    conflict = dict(original, id=original["id"].upper(), **change)
    pair = [conflict, original] if conflict_first else [original, conflict]
    others = [row()] if other_start else []
    source = client(pair + others)
    result = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2 and not result.retained_scan_complete
    assert result.status == "invalid_build_history"
    assert result.public_summary()["observed_starts"] == (1 if other_start else None)
    assert result.starts == ledger.collect(client(others), ACCOUNT, NOW).starts


def test_unbound_bad_row_cannot_invalidate_the_previous_uuid():
    valid = row()
    source = client([valid, row(id="invalid"), row(project_id="wrong-project")])
    result = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2 and not result.retained_scan_complete
    assert result.starts == ledger.collect(client([valid]), ACCOUNT, NOW).starts


@pytest.mark.parametrize("field", ["latest_deployment", "canonical_deployment"])
def test_project_deployment_can_prove_a_start_before_the_listing_budget_runs_out(field):
    deployment = row(environment="production" if field == "canonical_deployment" else "preview")
    source = ProjectInventory([{**PROJECT, field: deployment}], budget=1)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 1 and scan.status == "request_budget_exhausted"
    assert scan.has_observations and scan.failed_stage == "deployment_inventory"
    assert scan.starts == ledger.collect(client([deployment]), ACCOUNT, NOW).starts
    assert scan.public_summary()["observed_starts"] == 1
    assert not scan.retained_scan_complete and scan.summary()["quota_status"] == "UNKNOWN"


@pytest.mark.parametrize("same", [True, False])
@pytest.mark.parametrize("full", [True, False])
def test_project_snapshots_and_normal_listing_deduplicate_by_bound_uuid(same, full):
    canonical = row(environment="production")
    latest = dict(canonical, id=canonical["id"].upper()) if same else row()
    project = dict(PROJECT, canonical_deployment=canonical, latest_deployment=latest)
    records = [canonical] if same else [canonical, latest]
    source = ProjectInventory([project], {PROJECT["name"]: records}, budget=2 if full else 1)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert scan.retained_scan_complete == full and source.requests == (2 if full else 1)
    assert scan.public_summary()["observed_starts"] == len(records)
    assert scan.starts == ledger.collect(client(records), ACCOUNT, NOW).starts


def test_project_only_start_is_partial_even_if_the_list_is_empty():
    deployment = row(stages=[], deployment_trigger={"type": "deploy_hook"}, latest_stage={
        "name": "build", "status": "active", "started_on": "2026-12-31T19:00:00-05:00",
    })
    project = dict(PROJECT, latest_deployment=deployment)
    scan = ledger.collect(ProjectInventory([project]), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and scan.status == "incomplete_inventory"
    assert scan.public_summary()["observed_starts"] == 1


def test_matching_snapshots_allow_equivalent_instants_and_build_progress():
    valid = row(environment="production")
    snapshot = dict(valid, created_on="2027-01-01T09:00:00+09:00",
                    modified_on="2027-01-01T01:01:00Z", stages=[], latest_stage={
                        "name": "build", "status": "active",
                        "started_on": "2027-01-01T10:00:00.000000000+09:00",
                    })
    project = dict(PROJECT, latest_deployment=snapshot, canonical_deployment=valid)
    scan = ledger.collect(ProjectInventory([project], {PROJECT["name"]: [valid]}), ACCOUNT, NOW)
    assert scan.retained_scan_complete and scan.public_summary()["observed_starts"] == 1


@pytest.mark.parametrize("change", [
    {"created_on": "2027-01-01T00:00:00.000000001Z"},
    {"environment": "production"}, {"deployment_trigger": {"type": "ad_hoc"}},
    {"is_skipped": False, "stages": [{"name": "build", "status": "idle", "started_on": None}]},
])
def test_conflicting_non_starts_cannot_prove_zero(change):
    skipped = row(is_skipped=True, stages=[])
    project = dict(PROJECT, latest_deployment=dict(skipped, **change))
    source = ProjectInventory([project], {PROJECT["name"]: [skipped]})
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2 and scan.status == "invalid_build_history"
    assert not scan.retained_scan_complete and scan.public_summary()["observed_starts"] is None


@pytest.mark.parametrize("same", [True, False])
def test_previous_month_starts_must_agree_but_never_count(same):
    stage = {"name": "build", "status": "success", "started_on": "2026-12-31T23:00:00Z"}
    old = row(created_on="2026-12-31T22:00:00Z", stages=[stage])
    snapshot = old if same else dict(old, stages=[dict(stage, started_on="2026-12-31T23:15:00Z")])
    project = dict(PROJECT, latest_deployment=snapshot)
    scan = ledger.collect(ProjectInventory([project], {PROJECT["name"]: [old]}), ACCOUNT, NOW)
    assert scan.retained_scan_complete == same
    assert scan.public_summary()["observed_starts"] == (0 if same else None)


@pytest.mark.parametrize("fields", [{}, {"canonical_deployment": None, "latest_deployment": None}])
def test_missing_project_snapshots_cannot_prove_zero_on_an_incomplete_scan(fields):
    project = {**PROJECT, **fields}
    scan = ledger.collect(ProjectInventory([project], budget=1), ACCOUNT, NOW)
    assert not scan.has_observations and scan.public_summary()["observed_starts"] is None
    complete = ledger.collect(ProjectInventory([project]), ACCOUNT, NOW)
    assert complete.retained_scan_complete and complete.public_summary()["observed_starts"] == 0


@pytest.mark.parametrize("change", [
    {"project_id": "wrong"}, {"project_name": "wrong"}, {"id": "broken"},
    {"id": "00000000-0000-1000-8000-000000000000"}, {"is_skipped": "false"},
    {"deployment_trigger": {}}, {"deployment_trigger": {"type": "ad_hoc"}},
    {"is_skipped": True, "stages": []}, {"stages": []},
    {"stages": [{"name": "build", "status": "idle", "started_on": None}]},
    {"stages": [{"name": "build", "status": "success", "started_on": None}]},
    {"stages": [], "latest_stage": {"name": "queued", "status": "active"}},
    {"modified_on": "2027-01-01T00:30:00Z"}, {"modified_on": "2027-01-01T04:00:00"},
    {"created_on": "2026-12-31T22:00:00Z", "stages": [
        {"name": "build", "status": "success", "started_on": "2027-01-01T00:30:00+01:00"},
    ]},
    {"modified_on": "2027-01-03T00:00:01Z", "stages": [
        {"name": "build", "status": "active", "started_on": "2027-01-03T00:00:00.000000001Z"},
    ]},
])
def test_project_snapshot_cannot_fabricate_a_start(change):
    project = dict(PROJECT, latest_deployment=row(**change))
    scan = ledger.collect(ProjectInventory([project], budget=1), ACCOUNT, NOW)
    assert not scan.starts and scan.public_summary()["observed_starts"] is None


def test_canonical_requires_production_and_a_bad_bound_copy_invalidates_the_normal_start():
    valid = row()
    project = dict(PROJECT, canonical_deployment=valid)
    scan = ledger.collect(ProjectInventory([project], {PROJECT["name"]: [valid]}), ACCOUNT, NOW)
    assert not scan.retained_scan_complete and not scan.starts
    assert scan.public_summary()["observed_starts"] is None


@pytest.mark.parametrize("bad", ["PRIVATE", [], {}, {"id": "bad"}, {"project_id": "foreign"},
                                  {"project_name": "foreign"}])
def test_unbound_project_data_cannot_remove_unrelated_normal_evidence(bad):
    valid = row()
    nested = dict(valid, **bad) if isinstance(bad, dict) and bad else bad
    project = dict(PROJECT, latest_deployment=nested)
    source = ProjectInventory([project], {PROJECT["name"]: [valid]})
    result = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2
    assert result.starts == ledger.collect(client([valid]), ACCOUNT, NOW).starts


@pytest.mark.parametrize("other_surface", ["canonical_deployment", "list"])
@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("change", [
    {"is_skipped": True}, {"deployment_trigger": {"type": "ad_hoc"}},
    {"is_skipped": True, "stages": []}, {"stages": "PRIVATE"},
    {"environment": "preview"}, {"deployment_trigger": {"type": "deploy_hook"}},
    {"created_on": "2027-01-01T00:00:00.000000001Z"},
    {"stages": [{"name": "build", "status": "success",
                 "started_on": "2027-01-01T01:00:00.000000001Z"}]},
    {"created_on": "2026-12-30T00:00:00Z", "modified_on": "2026-12-31T23:59:59Z",
     "stages": [{"name": "build", "status": "success", "started_on": "2026-12-31T01:00:00Z"}]},
])
def test_conflicting_project_evidence_disqualifies_only_the_bound_id(
    other_surface, reverse, change,
):
    valid = row(environment="production")
    conflict = dict(valid, id=valid["id"].upper(), **change)
    first, second = (conflict, valid) if reverse else (valid, conflict)
    project = dict(PROJECT, latest_deployment=first)
    unrelated = row()
    records = [unrelated]
    if other_surface == "list":
        records.insert(0, second)
    else:
        project[other_surface] = second
    source = ProjectInventory([project], {PROJECT["name"]: records})
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 2 and not scan.retained_scan_complete
    assert scan.starts == ledger.collect(client([unrelated]), ACCOUNT, NOW).starts
    assert scan.public_summary()["observed_starts"] == 1


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("surface", ["list", "canonical_deployment"])
def test_same_uuid_claimed_by_different_projects_is_ambiguous(reverse, surface):
    valid = row(environment="production")
    other = {"id": "second-id", "name": "second"}
    collision = dict(valid, project_id=other["id"], project_name=other["name"])
    projects = [dict(PROJECT, latest_deployment=valid), other]
    listings = {}
    if surface == "list":
        listings[other["name"]] = [collision]
    else:
        other[surface] = collision
    source = ProjectInventory(projects[::-1] if reverse else projects, listings)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 3 and not scan.retained_scan_complete
    assert scan.public_summary()["observed_starts"] is None


@pytest.mark.parametrize("problem", ["missing_page", "duplicate_id", "duplicate_name"])
def test_incomplete_or_ambiguous_project_inventory_discards_all_snapshots(problem):
    projects = [dict(PROJECT, latest_deployment=row())]
    projects.extend({"id": f"id-{i}", "name": f"project-{i}"} for i in range(10))
    if problem == "duplicate_id":
        projects[-1]["id"] = PROJECT["id"]
    if problem == "duplicate_name":
        projects[-1]["name"] = PROJECT["name"]
    source = ProjectInventory(projects, budget=1 if problem == "missing_page" else 39)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == (1 if problem == "missing_page" else 2)
    assert not scan.has_observations and scan.failed_stage == "project_inventory"
    assert scan.public_summary()["observed_starts"] is None


@pytest.mark.parametrize("kind", ["repeat", "bad_history", "other_project", "listed_duplicate"])
def test_project_evidence_does_not_control_list_pagination(kind):
    first, last = row(), row()
    second = {"id": "another-id", "name": "another-project"}
    records = [first] + [row(is_skipped=True, stages=[]) for _ in range(24)] + [last]
    if kind == "listed_duplicate":
        records[1] = first
    listings = {PROJECT["name"]: records}
    plain = ProjectInventory([PROJECT, second], listings)
    ledger.collect(plain, ACCOUNT, NOW)

    if kind == "other_project":
        collision = dict(first, project_id=second["id"], project_name=second["name"])
        projects = [PROJECT, dict(second, latest_deployment=collision)]
    else:
        snapshot = dict(first, is_skipped=True) if kind == "bad_history" else first
        projects = [dict(PROJECT, latest_deployment=snapshot), second]
    source = ProjectInventory(projects, listings)
    scan = ledger.collect(source, ACCOUNT, NOW)
    assert source.calls == plain.calls
    assert source.requests == (3 if kind == "listed_duplicate" else 4)
    if kind == "listed_duplicate":
        assert scan.status == "duplicate_inventory_id" and len(scan.starts) == 1
    elif kind == "repeat":
        assert scan.retained_scan_complete and len(scan.starts) == 2
    else:
        assert not scan.retained_scan_complete
        assert scan.starts == ledger.collect(client([last]), ACCOUNT, NOW).starts


def test_public_summary_uses_all_project_pages_without_disclosing_nested_fields(monkeypatch):
    from scripts.static_ops import collection_gate as gate

    class Monitor(ProjectInventory):
        def get(self, service, path, query=None, *, graphql=None):
            if "/pages/projects" not in path:
                raise ledger.cf.api.ProbeError("no_data")
            return super().get(service, path, query)

    projects = [PROJECT] + [{"id": f"private-{i}", "name": f"private-{i}"} for i in range(10)]
    snapshots = list(projects)
    for index in (0, 10):
        project = projects[index]
        latest = row(project_id=project["id"], project_name=project["name"],
                     build_config={"web_analytics_token": "SECRET"},
                     source={"config": {"owner": "PRIVATE_OWNER"}},
                     env_vars={"KEY": {"value": "PRIVATE_VALUE"}})
        snapshots[index] = dict(project, latest_deployment=latest)
    listings = {PROJECT["name"]: [row(is_skipped=True, stages=[])]}
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kw: {"checks": []})
    calls = []
    for rows, count in ((projects, "UNKNOWN"), (snapshots, "2 件")):
        source = Monitor(rows, listings, budget=3)
        status, report = gate.evaluate({"CLOUDFLARE_ACCOUNT_ID": ACCOUNT}, NOW, client=source,
                                       summary=True, clock=lambda: NOW)
        assert status == "BLOCKED" and source.requests == 3
        calls.append(source.calls)
        assert "REQUEST_BUDGET_EXHAUSTED" in report and "DEPLOYMENT_INVENTORY" in report
        assert f"今回の下限） {count} （一部取得" in report
        assert "月間500回枠の消費数 UNKNOWN" in report
        assert all(value not in report for value in (
            ACCOUNT, PROJECT["name"], PROJECT["id"], "private-", "SECRET", "PRIVATE",
            "latest_deployment", "build_config", "env_vars", "source",
            snapshots[0]["latest_deployment"]["id"], snapshots[-1]["latest_deployment"]["id"],
        ))
    assert calls[0] == calls[1]


@pytest.mark.parametrize("change", [
    {"deployment_trigger": {"type": "ad_hoc"}}, {"is_skipped": True},
    {"latest_stage": {"name": "build", "status": "skipped", "started_on": None}},
    {"latest_stage": {"name": "build", "status": "idle", "started_on": None}},
    {"stages": [{"name": "build", "status": "idle", "started_on": "2027-01-01T01:00:00Z"}]},
    {"modified_on": "2027-01-03T00:00:00.000000001Z", "stages": [
        {"name": "build", "status": "success", "started_on": "2027-01-03T00:00:00.000000001Z"},
    ]},
])
def test_contradictory_or_future_start_never_counts_as_an_observation(change):
    result = ledger.collect(client([row(**change)]), ACCOUNT, NOW)
    assert not result.retained_scan_complete
    assert result.public_summary()["observed_starts"] is None


@pytest.mark.parametrize(("failure", "observed"), [
    ("request_deadline_exceeded", 1), ("response_too_large", 1),
    ("inventory_changed_during_pagination", 1), ("duplicate_inventory_id", 1),
    ("incomplete_inventory", 2), ("invalid_build_history", None),
])
def test_later_page_failure_keeps_only_verified_observations(failure, observed):
    elapsed = 0
    first = row()

    def open_request(request, **kwargs):
        nonlocal elapsed
        if request.full_url.endswith("/projects?page=1&per_page=10"):
            items, page, size, total, pages = [PROJECT], 1, 10, 1, 1
        elif request.full_url.endswith("/deployments?page=1&per_page=25"):
            items = [first] + [row(stages=[], is_skipped=True) for _ in range(24)]
            page, size, total, pages = 1, 25, 27, 2
        else:
            assert request.full_url.endswith("/deployments?page=2&per_page=25")
            page, size, total, pages = 2, 25, 27, 2
            items = [row()]
            if failure == "duplicate_inventory_id":
                items = [dict(first, id=first["id"].upper()), row(stages=[], is_skipped=True)]
            elif failure == "invalid_build_history":
                items = [dict(first, is_skipped=True), row(stages=[], is_skipped=True)]
            elif failure == "inventory_changed_during_pagination":
                total = 26
            elif failure == "request_deadline_exceeded":
                elapsed = 180
        raw = json.dumps({"success": True, "result": items, "result_info": {
            "page": page, "per_page": size, "count": len(items),
            "total_count": total, "total_pages": pages,
        }}).encode()
        if failure == "response_too_large" and page == 2:
            raw += b" " * ledger.cf.api.MAX_BYTES
        response = io.BytesIO(raw)
        response.status = 200
        return response

    source = ledger.cf.api.Client(
        {"STATIC_CLOUDFLARE_READ_TOKEN": "SECRET"}, opener=SimpleNamespace(open=open_request),
        clock=lambda: elapsed,
    )
    result = ledger.collect(source, ACCOUNT, NOW)
    assert source.requests == 3 and source.deadline == 180 and not source.inventory_planned
    assert not result.retained_scan_complete and result.status == failure
    assert result.public_summary()["observed_starts"] == observed


@pytest.mark.parametrize("reason", [
    "INVENTORY_OVERSIZED", "REQUEST_BUDGET_EXHAUSTED", "REQUEST_DEADLINE_EXCEEDED",
    "RESPONSE_TOO_LARGE", "INVALID_RESPONSE",
])
@pytest.mark.parametrize("stage", ["PROJECT_INVENTORY", "DEPLOYMENT_INVENTORY"])
def test_pages_diagnostics_distinguish_stage_and_stop_without_exposing_history(
    monkeypatch, stage, reason,
):
    from scripts.static_ops import collection_gate as gate

    class Client:
        requests = 0
        request_limit = 1 if stage == "PROJECT_INVENTORY" else 2

        def get(self, service, path, query=None, *, graphql=None):
            if "/pages/projects" not in path:
                raise ledger.cf.api.ProbeError("no_data")
            self.requests += 1
            size = query["per_page"]
            projects = path.endswith("/projects")
            if projects and stage == "DEPLOYMENT_INVENTORY":
                items, pages, total = [PROJECT], 1, 1
            else:
                if reason == "REQUEST_DEADLINE_EXCEEDED":
                    raise ledger.cf.api.RequestDeadlineExceeded()
                if reason == "RESPONSE_TOO_LARGE":
                    raise ledger.cf.api.ProbeError("response_too_large")
                if reason == "INVALID_RESPONSE":
                    raise ledger.cf.api.ProbeError("SECRET\n::warning::")
                items = ([{"name": f"private-{i}", "id": f"private-id-{i}"} for i in range(size)]
                         if projects else [row(stages=[], is_skipped=True) for _ in range(size)])
                pages = 41 if reason == "INVENTORY_OVERSIZED" else 2
                total = size * pages
            return {"success": True, "result": items, "result_info": {
                "page": query["page"], "per_page": size, "count": len(items),
                "total_count": total, "total_pages": pages,
            }}

    source = Client()
    monkeypatch.setattr(gate.verify_limits, "audit", lambda *args, **kw: {"checks": []})
    status, report = gate.evaluate({"CLOUDFLARE_ACCOUNT_ID": ACCOUNT}, NOW, client=source,
                                   summary=True, clock=lambda: NOW)
    assert status == "BLOCKED" and source.requests == source.request_limit
    assert f"Pages 取得状態 UNKNOWN ({reason})" in report and stage in report
    assert "今回の下限） UNKNOWN" in report and "月間500回枠の消費数 UNKNOWN" in report
    observed = stage == "DEPLOYMENT_INVENTORY" and reason in {
        "INVENTORY_OVERSIZED", "REQUEST_BUDGET_EXHAUSTED",
    }
    assert ("一部取得・開始未確認" in report) == observed
    assert all(s not in report for s in ("SECRET", "::warning", "private-", ACCOUNT,
                                         PROJECT["id"], PROJECT["name"], "保持履歴の取得完了"))


class _ProviderClock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now

    def sleep(self, duration):
        assert duration >= 0
        self.now += duration


class _ProviderPages:
    """Exercise the actual HTTP client with no network and a fake clock."""

    def __init__(self, projects, deployments, *, headers=None, error_at=None, error_code=429):
        self.projects = projects
        self.deployments = deployments
        self.clock = _ProviderClock()
        self.calls = []
        self.headers = headers
        self.error_at = error_at
        self.error_code = error_code

    def open(self, request, timeout):
        assert 0 < timeout <= 15
        target = urlsplit(request.full_url)
        assert target.netloc == "api.cloudflare.com"
        query = parse_qs(target.query)
        page, size = int(query["page"][0]), int(query["per_page"][0])
        prefix = f"/client/v4/accounts/{ACCOUNT}/pages/projects"
        assert target.path == prefix or target.path.startswith(prefix + "/")
        self.calls.append((target.path, page, size, self.clock()))
        count = len(self.calls)
        if self.error_at == count:
            raise HTTPError(request.full_url, self.error_code, "synthetic denial",
                            {"Retry-After": "60"}, None)
        rows = (self.projects if target.path == prefix
                else self.deployments[target.path.split("/")[-2]])
        batch = rows[(page - 1) * size:page * size]
        response = io.BytesIO(json.dumps({
            "success": True, "result": batch, "result_info": {
                "page": page, "per_page": size, "count": len(batch),
                "total_count": len(rows), "total_pages": (len(rows) + size - 1) // size,
            },
        }).encode())
        response.status = 200
        response.headers = (
            self.headers(count) if self.headers is not None else {
                "Ratelimit": f'"default";r={1200-count};t={max(1,300-int(self.clock()))}',
                "Ratelimit-Policy": '"default";q=1200;w=300',
            }
        )
        return response

    def actual_client(self, *, previous=39):
        provider = ledger.cf.api.Client({
            "CLOUDFLARE_ACCOUNT_ID": ACCOUNT, "STATIC_CLOUDFLARE_READ_TOKEN": "synthetic",
        }, opener=self, clock=self.clock, sleep=self.clock.sleep)
        provider.requests = previous
        provider.request_limit = 39  # Separate workflow mask used one prior request.
        return provider


@pytest.mark.parametrize("total", [825, 2027])
def test_provider_budget_reads_past_old_800_and_shared_40_limits(total):
    data = [row(deployment_trigger={"type": "ad_hoc"}, stages=[]) for _ in range(total - 1)]
    data.append(row())
    source = _ProviderPages([PROJECT], {PROJECT["name"]: data})
    provider = source.actual_client()
    scan = ledger.collect(provider, ACCOUNT, NOW, provider_budget=True)
    assert scan.retained_scan_complete and scan.summary()["observed_starts"] == 1
    necessary = 1 + (total + 24) // 25
    assert len(source.calls) == necessary  # project list plus necessary deployment pages
    assert provider.requests == 39 + necessary
    assert all(b[3] - a[3] >= .25 for a, b in zip(source.calls, source.calls[1:], strict=False))
    assert source.clock() < 300


def test_provider_budget_prioritizes_git_without_excluding_direct_projects():
    projects = [
        {"id": f"project-{i}", "name": f"project-{i}",
         "source": {"type": "github" if i == 48 else "direct"}}
        for i in range(50)
    ]
    deployments = {item["name"]: [row(
        project_id=item["id"], project_name=item["name"],
        deployment_trigger={"type": "ad_hoc"}, stages=[],
    )] for item in projects}
    deployments["project-48"] = [row(project_id="project-48", project_name="project-48")]
    source = _ProviderPages(projects, deployments)
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.retained_scan_complete and scan.summary()["observed_starts"] == 1
    assert len(source.calls) == 55
    assert source.calls[5][0].endswith("/project-48/deployments")
    assert set(c[0].split("/")[-2] for c in source.calls[5:]) == set(deployments)


@pytest.mark.parametrize("header,expected", [
    ('"default";r=40;t=30', "provider_rate_limit_remaining"),
    ('"default";r=0;t=30', "provider_rate_limit_remaining"),
    ('"default";r=41;t=300', "request_deadline_exceeded"),
    ('"default";r=1201;t=30', "provider_rate_limit_unverified"),
    ('"default";r=oops;t=30', "provider_rate_limit_unverified"),
    ('"default";r=100;t=60,"tiny";r=1;t=20', "provider_rate_limit_remaining"),
])
def test_provider_budget_stops_at_remaining_reserve_or_deadline(header, expected):
    source = _ProviderPages([PROJECT], {PROJECT["name"]: [row()]}, headers=lambda _: {
        "Ratelimit": header, "Ratelimit-Policy": '"default";q=1200;w=300,"tiny";q=10;w=60',
    })
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.status == expected
    assert scan.failed_stage == "deployment_inventory"
    assert not scan.retained_scan_complete and scan.summary()["observed_starts"] is None
    assert len(source.calls) == 1


def test_provider_budget_429_stops_all_projects_preserving_previous_start():
    projects = [PROJECT, {"id": "other-id", "name": "other-project"}]
    source = _ProviderPages(projects, {
        PROJECT["name"]: [row()], "other-project": [],
    }, error_at=3)
    provider = source.actual_client()
    scan = ledger.collect(provider, ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "http_429"
    assert scan.summary()["observed_starts"] == 1
    assert len(source.calls) == 3
    with pytest.raises(ledger.cf.api.ProbeError, match="http_429"):
        provider.get("cloudflare", source.calls[-1][0], {"page": 1, "per_page": 25})
    assert len(source.calls) == 3


def test_provider_budget_without_headers_uses_quarter_rate():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: [row()]}, headers=lambda _: {})
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.retained_scan_complete
    assert source.calls[1][3] - source.calls[0][3] >= 1.0


def test_provider_budget_uses_last_known_reserve_when_next_header_missing():
    data = [row() for _ in range(26)]
    source = _ProviderPages([PROJECT], {PROJECT["name"]: data}, headers=lambda i: (
        {"Ratelimit": '"default";r=41;t=10', "Ratelimit-Policy": '"default";q=1200;w=300'}
        if i == 1 else {}
    ))
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "provider_rate_limit_remaining"
    assert scan.summary()["observed_starts"] == 25
    assert len(source.calls) == 2


def test_provider_budget_hard_cap_accounts_for_earlier_calls_and_reserved_shared_capacity():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: [row()]})
    provider = source.actual_client(previous=ledger.cf.api.PAGES_MONITOR_REQUESTS - 1)
    scan = ledger.collect(provider, ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "request_budget_exhausted"
    assert len(source.calls) == 1 and provider.requests == 1159


def test_provider_budget_only_permits_existing_read_only_pages_targets():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: []})
    provider = source.actual_client()
    provider.begin_pages_monitor()
    with pytest.raises(ledger.cf.api.ProbeError, match="invalid_scope"):
        provider.get("cloudflare", f"/client/v4/accounts/{ACCOUNT}/subscriptions")
    with pytest.raises(ledger.cf.api.ProbeError, match="invalid_scope"):
        provider.get("cloudflare", f"/client/v4/accounts/{ACCOUNT}/pages/projects",
                     {"page": 1, "per_page": 100})
    assert not source.calls


def test_ordinary_client_does_not_expand_without_explicit_pages_monitor_opt_in():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: [row()]})
    provider = source.actual_client()
    scan = ledger.collect(provider, ACCOUNT, NOW)
    assert scan.status == "request_budget_exhausted"
    assert not source.calls and provider.request_limit == 39


def test_provider_budget_leaves_time_for_existing_audit_with_slow_earlier_probes():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: []})
    provider = source.actual_client()
    assert provider.deadline == 180
    source.clock.sleep(180)
    provider.begin_pages_monitor()
    assert provider.deadline == 450  # 90-second audit and 60-second runner reserve
    source.clock.sleep(270)
    with pytest.raises(ledger.cf.api.RequestDeadlineExceeded):
        provider.get("cloudflare", f"/client/v4/accounts/{ACCOUNT}/pages/projects",
                     {"page": 1, "per_page": 10})
    assert not source.calls


def test_provider_budget_keeps_missing_policy_in_partial_headers():
    source = _ProviderPages([PROJECT], {PROJECT["name"]: [row() for _ in range(26)]},
        headers=lambda i: {
            "Ratelimit": ('"default";r=1000;t=50,"tiny";r=2;t=10'
                          if i == 1 else '"default";r=999;t=50'),
            "Ratelimit-Policy": ('"default";q=1200;w=300,"tiny";q=10;w=60'
                                 if i == 1 else '"default";q=1200;w=300'),
        })
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "provider_rate_limit_remaining"
    assert len(source.calls) == 2 and scan.summary()["observed_starts"] == 25


def test_provider_budget_counts_failed_attempt_without_rate_headers():
    second = {"id": "project-other", "name": "project-other"}
    source = _ProviderPages([PROJECT, second], {PROJECT["name"]: [], second["name"]: [row()]},
        headers=lambda _: {
            "Ratelimit": '"default";r=41;t=10',
            "Ratelimit-Policy": '"default";q=1200;w=300',
        }, error_at=2, error_code=404)
    scan = ledger.collect(source.actual_client(), ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "provider_rate_limit_remaining"
    assert len(source.calls) == 2 and scan.summary()["observed_starts"] is None


@pytest.mark.parametrize("failure", ["http-error", "non-200", "transport"])
def test_provider_budget_tracks_prior_cloudflare_failure_before_pages(failure):
    clock = _ProviderClock()
    calls = []

    def open_request(request, timeout):
        calls.append(request.full_url)
        if len(calls) == 1:
            response = io.BytesIO(b'{"success": true}')
            response.status = 200
            response.headers = {
                "Ratelimit": '"default";r=41;t=120',
                "Ratelimit-Policy": '"default";q=1200;w=300',
            }
            return response
        if failure == "http-error":
            raise HTTPError(request.full_url, 403, "synthetic denial", {}, None)
        if failure == "transport":
            raise URLError("synthetic transport")
        response = io.BytesIO()
        response.status = 403
        response.headers = {}
        return response

    provider = ledger.cf.api.Client({
        "CLOUDFLARE_ACCOUNT_ID": ACCOUNT, "STATIC_CLOUDFLARE_READ_TOKEN": "synthetic",
    }, opener=SimpleNamespace(open=open_request), clock=clock, sleep=clock.sleep)
    provider.get("cloudflare", f"/client/v4/accounts/{ACCOUNT}/subscriptions")
    with pytest.raises(ledger.cf.api.ProbeError):
        provider.get("cloudflare", f"/client/v4/accounts/{ACCOUNT}/billing/history")
    scan = ledger.collect(provider, ACCOUNT, NOW, provider_budget=True)
    assert scan.status == "provider_rate_limit_remaining"
    assert scan.failed_stage == "project_inventory"
    assert len(calls) == 2 and scan.summary()["observed_starts"] is None
