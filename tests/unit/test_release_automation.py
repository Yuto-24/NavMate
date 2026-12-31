"""Release orchestration: mocked APIs and real existing publication state machine."""

import copy
import json
import os
import re
import sys
from pathlib import Path

import pytest

from scripts.static_ops import app_release as app
from scripts.static_ops import release_automation as auto
from tests.unit.test_static_app_release import NEW, OLD, SimulatedOperator

RELEASE = {"id": 123, "tag_name": "v1.23.0", "draft": False, "prerelease": False,
           "published_at": "2026-10-28T00:00:00Z"}
REPO = {"full_name": "Yuto-24/NavMate", "private": False}


class Source(app.Operator):
    def __init__(self, version="1.23.0", *, branch=None):
        super().__init__(Path("/tmp"))
        self.version = version
        self.selected = {**RELEASE, "tag_name": "v" + version}
        self.run = {"status": "completed", "conclusion": "success", "event": "push",
                    "path": auto.PUBLISHER, "head_repository": REPO,
                    "head_branch": branch or (
                        "release/1.x" if version.startswith("1.") else "main"
                    ),
                    "head_sha": NEW}
        self.tag = {"type": "commit", "sha": NEW}
        self.calls = []
        self.fetch_sha = NEW
        self.source_version = version
        self.ancestor = True
        self.main_contains = self.run["head_branch"] == "main"

    def gh(self, path):
        self.calls.append(path)
        if path.startswith("actions/runs/"):
            return copy.deepcopy(self.run)
        if path.startswith("releases/"):
            return copy.deepcopy(self.selected)
        if path.startswith("git/ref/tags/"):
            return {"object": self.tag}
        if path.startswith("git/tags/"):
            return {"object": {"type": "commit", "sha": NEW}}
        pytest.fail(path)

    def git(self, *args):
        self.calls.append(args)
        if args[0] == "show":
            return self.source_version
        if args[0] == "rev-parse":
            return self.fetch_sha
        if args[0] == "merge-base":
            app.require(self.ancestor, "Not on release line")
        if args[0] == "for-each-ref":
            return "refs/remotes/origin/main" if self.main_contains else ""
        return ""


@pytest.mark.parametrize("version,branch", [
    ("1.23.0", "release/1.x"), ("2.1.0", "main"), ("2.2.1", "release/2.x"),
])
@pytest.mark.parametrize("trigger", ["workflow_run", "release", "workflow_dispatch"])
def test_real_release_and_tag_selected_for_supported_branches(version, branch, trigger):
    op = Source(version, branch=branch)
    event = {"repository": REPO,
             "action": "completed" if trigger == "workflow_run" else "published",
             "workflow_run": {"id": 42}, "release": op.selected,
             "inputs": {"release_id": "123"}}
    selected = auto.select_release(op, event, trigger)
    assert auto.candidate(op, selected) == NEW
    assert selected["tag_name"] == "v" + version
    assert not any("PATCH" in str(call) for call in op.calls)


@pytest.mark.parametrize("field,value", [("draft", True), ("prerelease", True),
    ("published_at", None), ("id", True), ("id", 0), ("tag_name", "v2.1.0-rc.1"),
    ("tag_name", "v2.01.0"), ("tag_name", "$(bad)")])
def test_unpublished_or_nonstable_releases_fail(field, value):
    with pytest.raises(app.Blocked):
        auto.stable({**RELEASE, field: value})


@pytest.mark.parametrize("field,value", [("status", "in_progress"), ("conclusion", "failure"),
    ("event", "pull_request"), ("path", ".github/workflows/unrelated.yml"),
    ("head_repository", {"full_name": "fork/repo"}), ("head_branch", "dev"),
    ("head_sha", "main")])
def test_bridge_never_trusts_failed_foreign_or_unrelated_runs(field, value):
    op = Source()
    op.run[field] = value
    with pytest.raises(app.Blocked, match="trusted release publisher"):
        auto.select_release(op, {"repository": REPO, "action": "completed",
                                 "workflow_run": {"id": 42}}, "workflow_run")


def test_source_ci_completion_cannot_enter_release_publisher():
    op = Source()
    op.run["path"] = auto.source_ci.WORKFLOW
    with pytest.raises(app.Blocked, match="trusted release publisher"):
        auto.select_release(op, {"repository": REPO, "action": "completed",
                                 "workflow_run": {"id": 42}}, "workflow_run")


@pytest.mark.parametrize("damage", ["deleted", "changed", "moved", "version", "foreign"])
def test_candidate_revalidates_release_tag_version_and_ancestry(damage):
    op = Source()
    if damage == "deleted":
        op.selected["draft"] = True
    if damage == "changed":
        op.selected["id"] = 456
    if damage == "moved":
        op.fetch_sha = OLD
    if damage == "version":
        op.source_version = "1.22.0"
    if damage == "foreign":
        op.ancestor = False
    with pytest.raises(app.Blocked):
        auto.candidate(op, RELEASE)


def test_annotated_tag_peels_to_commit():
    op = Source()
    op.tag = {"type": "tag", "sha": OLD}
    assert auto.candidate(op, RELEASE) == NEW
    assert "git/tags/" + OLD in op.calls


@pytest.mark.parametrize("version,target,sha,current,expected", [
    ("1.22.0", "1.23.0", NEW, OLD, "PUBLISH"),
    ("1.23.0", "2.0.0", NEW, OLD, "PUBLISH"),
    ("2.0.0", "1.99.0", NEW, OLD, "SUPERSEDED"),
    ("1.24.0", "1.23.0", NEW, OLD, "SUPERSEDED"),
    ("1.23.0", "1.23.0", OLD, OLD, "ALREADY_CURRENT"),
    ("1.9.0", "1.10.0", NEW, OLD, "PUBLISH"),
])
def test_global_semver_prevents_duplicates_out_of_order_releases_and_v1_after_v2(
    version, target, sha, current, expected
):
    assert auto.disposition(target, sha, {"version": version, "commit": current, "dirty": False},
                            current) == expected


@pytest.mark.parametrize("damage", ["version-collision", "partial-upload", "dirty", "unknown"])
def test_uncertain_production_cannot_be_silently_retried(damage):
    live = {"version": "1.23.0", "commit": OLD, "dirty": False}
    if damage == "partial-upload":
        live["commit"] = NEW
    if damage == "dirty":
        live["dirty"] = True
    if damage == "unknown":
        live["version"] = "unknown"
    with pytest.raises((app.Blocked, ValueError)):
        auto.disposition("1.23.0", NEW, live, OLD)


def test_policy_reuses_exact_prepared_candidate_when_no_new_run(tmp_path):
    op = SimulatedOperator(tmp_path)
    auto.execute(op, NEW, OLD, tmp_path)
    assert op.uploaded != tmp_path / "prepared"
    assert (op.uploaded / "upload/dist-static/release.json").read_bytes() == (
        tmp_path / "prepared/upload/dist-static/release.json").read_bytes()
    assert "fresh-build" not in op.calls
    assert op.calls.index("prepare-build") < op.calls.index("pause")
    assert op.calls.index("pause") < op.calls.index("prepared-feed-preflight")
    status = json.loads((tmp_path / "publish-status.json").read_text())
    assert "reuse-prepared" in [item["phase"] for item in status["timings"]]
    assert op.calls.index("verify") < op.calls.index("approve") < op.calls.index("resume")
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == NEW
    assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"


class RecoveryOperator(SimulatedOperator):
    def target(self, variables):
        return copy.deepcopy(self.state["target"])

    def set_variable(self, name, value):
        if name == "STATIC_AUTOMATION_ENABLED" and value == "false" and self.fail == "lost-pause":
            self.calls.append("pause")
            self.state["variables"][name] = value
            raise app.Blocked("Pause response lost")
        return super().set_variable(name, value)

    def set_workflow(self, enabled):
        if not enabled and self.fail == "unconfirmed-disable":
            self.calls.append("disable")
            self.workflow_state = "disabled_manually"
            raise app.Blocked("Workflow state change could not be confirmed")
        return super().set_workflow(enabled)


@pytest.mark.parametrize("stage", ["paused-snapshot", "prepared-feed-preflight", "fresh-build",
                                    "pre-upload", "unconfirmed-disable", "lost-pause"])
def test_pre_upload_failure_restores_scheduler_and_keeps_the_failure(tmp_path, stage):
    op = RecoveryOperator(tmp_path)
    op.fail = stage
    if stage == "fresh-build":
        op.weather_current = False
    with pytest.raises(app.Blocked):
        auto.execute(op, NEW, OLD, tmp_path)
    assert "upload" not in op.calls
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == OLD
    assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"
    assert op.workflow_state == "active"
    assert op.calls[-3:].count("resume") == 1
    status = json.loads((tmp_path / "publish-status.json").read_text())
    assert status["status"] == "BLOCKED"
    assert status["pause_recovery"] == "RESTORED"
    op.fail = None
    replay = tmp_path / "replay"
    replay.mkdir()
    auto.execute(op, NEW, OLD, replay)
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == NEW


@pytest.mark.parametrize("stage", ["snapshot", "prepare-build", "upload", "verify",
                                    "approve", "enable", "resume"])
def test_no_automatic_resume_before_pause_or_after_upload_attempt(tmp_path, stage):
    op = RecoveryOperator(tmp_path)
    op.fail = stage
    with pytest.raises(app.Blocked):
        auto.execute(op, NEW, OLD, tmp_path)
    assert op.calls.count("upload") <= 1
    assert "rollback" not in op.calls
    if stage in ("upload", "verify", "approve", "enable", "resume"):
        assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "false"


@pytest.mark.parametrize("reason", ["new-run", "deployment-advanced"])
def test_changed_feed_rebuilds_and_uploads_the_new_candidate(tmp_path, reason):
    op = RecoveryOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    if reason == "new-run":
        op.weather_current = False
    else:
        op.state["target"]["id"] = "updated-weather-deployment"
    auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert op.uploaded != tmp_path / "fresh"
    assert (op.uploaded / "upload/dist-static/index.html").read_text() == "fresh"
    assert op.calls.count("fresh-build") == 1
    assert ("prepared-feed-preflight" in op.calls) == (reason == "new-run")


@pytest.mark.parametrize("damage", ["release", "feed", "plan", "expired"])
@pytest.mark.parametrize("fallback", [False, True])
def test_candidate_evidence_and_deadline_rechecked_before_upload(
    tmp_path, monkeypatch, damage, fallback,
):
    class Clock(app.datetime):
        offset = app.timedelta()
        @classmethod
        def now(cls, tz=None):
            return super().now(tz) + cls.offset

    monkeypatch.setattr(app, "datetime", Clock)
    op = RecoveryOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    op.weather_current = not fallback
    original = op.prepare_upload
    def modified(destination, sha, snapshot):
        result = original(destination, sha, snapshot)
        if damage == "expired":
            Clock.offset = app.timedelta(minutes=31)
        else:
            path = {
                "release": tmp_path / "prepared/upload/dist-static/release.json",
                "feed": tmp_path / "prepared/feed-report.json",
                "plan": tmp_path / "plan.json",
            }[damage]
            path.write_bytes(path.read_bytes() + b" ")
        return result
    op.prepare_upload = modified
    with pytest.raises(app.Blocked, match="changed|differs|stale|verified build manifest"):
        auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert "upload" not in op.calls
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == OLD
    assert op.workflow_state == "active"


@pytest.mark.parametrize("status,expected", [("NO_NEW_RUN", None), ("NEW_RUN", "20261031090000")])
def test_prepared_candidate_uses_existing_run_discovery(tmp_path, monkeypatch, status, expected):
    candidate = tmp_path / "upload/dist-static/weather/msm/catalog.json"
    candidate.parent.mkdir(parents=True)
    candidate.write_bytes(b"catalog")
    checks = []
    def preflight(raw, now):
        checks.append(raw)
        return {"status": status, "upstream_run": "20261031090000"}
    monkeypatch.setattr(app, "preflight_catalog", preflight)
    assert app.Operator(tmp_path).newer_weather_run(tmp_path) == expected
    assert checks == [b"catalog"]


def test_prepared_candidate_cannot_be_reused_across_workflow_attempts(tmp_path, monkeypatch):
    monkeypatch.setenv("GITHUB_RUN_ID", "42")
    monkeypatch.setenv("GITHUB_RUN_ATTEMPT", "1")
    op = RecoveryOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    monkeypatch.setenv("GITHUB_RUN_ATTEMPT", "2")
    with pytest.raises(app.Blocked, match="another workflow attempt"):
        auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert "pause" not in op.calls
    assert "upload" not in op.calls


def test_asset_tampering_after_pause_is_not_a_rebuild_request(tmp_path):
    op = RecoveryOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    def corrupt(destination):
        (destination / "upload/dist-static/index.html").write_text("tampered")
        return None
    op.newer_weather_run = corrupt
    with pytest.raises(ValueError, match="inventory mismatch"):
        auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert "fresh-build" not in op.calls
    assert "upload" not in op.calls
    assert op.workflow_state == "active"


def replace_asset(dist, name, data):
    (dist / name).write_bytes(data)
    release = json.loads((dist / "release.json").read_bytes())
    release["files"][name] = app.freshness.inventory(data)
    app.write_json(dist / "release.json", release)
    return release


@pytest.mark.parametrize("damage", ["substitution", "missing", "malformed"])
def test_publish_requires_independent_prepare_digest(tmp_path, damage):
    op = RecoveryOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    if damage == "substitution":
        dist = tmp_path / "prepared/upload/dist-static"
        replace_asset(dist, "app.js", b"untested")
        plan = json.loads((tmp_path / "plan.json").read_bytes())
        plan["release_digest"] = app.digest((dist / "release.json").read_bytes())
        app.write_json(tmp_path / "plan.json", plan)
        app.gate.verify_context(dist.parent)
    else:
        reviewed = "" if damage == "missing" else "malformed"
    with pytest.raises(app.Blocked, match="SHA-256"):
        auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert "pause" not in op.calls and "upload" not in op.calls


@pytest.mark.parametrize("fallback", [False, True])
@pytest.mark.parametrize("when", ["after-validation", "with-inventory", "during-upload"])
def test_only_verified_static_bytes_reach_wrangler(tmp_path, monkeypatch, fallback, when):
    op = RecoveryOperator(tmp_path)
    op.weather_current = not fallback
    build, prepare, upload = op.build, op.prepare_upload, op.upload
    original = tmp_path / ("fresh" if fallback else "prepared") / "upload/dist-static"

    def build_js(sha, snapshot, destination):
        build(sha, snapshot, destination)
        return replace_asset(destination / "upload/dist-static", "app.js", b"tested")

    def prepare_js(*args):
        env = prepare(*args)
        if when == "after-validation":
            (original / "app.js").write_bytes(b"changed")
        if when == "with-inventory":
            replace_asset(original, "app.js", b"changed")
        return env

    def wrangler(args, *, cwd, **kwargs):
        assert args[1:4] == ["pages", "deploy", "dist-static"]
        assert Path(kwargs["env"]["WRANGLER_CACHE_DIR"]) == cwd.parent / "wrangler-cache"
        (original / "app.js").write_bytes(b"changed")
        scratch = cwd / ".wrangler/tmp"
        scratch.mkdir(parents=True)
        (scratch / "routes.json").write_bytes(b"{}")
        assert cwd.stat().st_mode & 0o777 == 0o700
        assert (cwd / "wrangler.json").stat().st_mode & 0o777 == 0o400
        dist = cwd / "dist-static"
        for path in (dist, *dist.rglob("*")):
            assert path.stat().st_mode & 0o777 == (0o500 if path.is_dir() else 0o400)
        if os.geteuid() != 0:
            with pytest.raises(PermissionError):
                (dist / "app.js").write_bytes(b"changed")
            with pytest.raises(PermissionError):
                (dist / "extra.js").touch()
        assert (dist / "app.js").read_bytes() == b"tested"
        app.gate.check_static(dist)

    def deploy(*args):
        app.Operator.upload(op, *args)
        upload(*args)

    op.build, op.prepare_upload, op.upload = build_js, prepare_js, deploy
    monkeypatch.setattr(app, "command", wrangler)
    if when == "during-upload":
        auto.execute(op, NEW, OLD, tmp_path)
        assert op.calls.count("verify") == 2
    else:
        with pytest.raises((ValueError, app.Blocked), match="inventory mismatch|build manifest"):
            auto.execute(op, NEW, OLD, tmp_path)
        assert "upload" not in op.calls
        assert op.workflow_state == "active"


@pytest.mark.parametrize("case", [
    "reused", "generated", "build-failed", "tampered", "regressed", "plan-expired",
    "fresh-expired", "fresh-tampered", "invalid-lifetime", "final-evidence",
])
def test_msm_deadline_during_copy_rebuilds_once_or_stops_before_upload(
    tmp_path, monkeypatch, case,
):
    class Clock(app.datetime):
        current = app.datetime.now(app.UTC)

        @classmethod
        def now(cls, tz=None):
            return cls.current

    monkeypatch.setattr(app, "datetime", Clock)
    op = RecoveryOperator(tmp_path)
    build = op.build
    copytree = app.shutil.copytree
    if case == "build-failed":
        op.fail = "fresh-build"

    def build_at_boundary(sha, snapshot, destination):
        build(sha, snapshot, destination)
        dist = destination / "upload/dist-static"
        catalog = json.loads((dist / "weather/msm/catalog.json").read_bytes())
        reused = case != "generated" and destination.name == "prepared"
        if destination.name == "fresh" and case == "regressed":
            catalog["assets"][0]["run"] = "20261031030000"
        age = app.timedelta(hours=4) if reused else app.timedelta(minutes=30)
        if destination.name == "fresh" and case == "plan-expired":
            age = app.timedelta()
        generated = Clock.current - age
        lifetime = app.timedelta(hours=5 if case == "invalid-lifetime" else 6)
        catalog.update(generated_at=generated.isoformat(),
                       expires_at=(generated + lifetime).isoformat())
        raw = json.dumps(catalog).encode()
        if reused:
            app.write_json(destination / "feed-report.json",
                           {"reused_catalog_sha256": app.digest(raw)})
        return replace_asset(dist, "weather/msm/catalog.json", raw)

    def copy(*args, **kwargs):
        result = copytree(*args, **kwargs)
        if args[0] == tmp_path / "prepared/upload":
            if case == "final-evidence":
                evidence = app.require_prepared_evidence

                def check(*args):
                    evidence(*args)
                    Clock.current += app.timedelta(seconds=1)
                    monkeypatch.setattr(app, "require_prepared_evidence", evidence)

                monkeypatch.setattr(app, "require_prepared_evidence", check)
            else:
                Clock.current += app.timedelta(seconds=1)
            if case == "tampered":
                (args[1] / "dist-static/index.html").write_text("tampered")
        if args[0] == tmp_path / "fresh/upload":
            if case == "plan-expired":
                Clock.current += app.timedelta(minutes=30)
            if case == "fresh-expired":
                Clock.current += app.timedelta(seconds=1)
            if case == "fresh-tampered":
                replace_asset(args[1] / "dist-static", "index.html", b"changed")
        return result

    op.build = build_at_boundary
    monkeypatch.setattr(app.shutil, "copytree", copy)
    if case in ("reused", "final-evidence"):
        auto.execute(op, NEW, OLD, tmp_path)
        assert op.calls.count("fresh-build") == op.calls.count("upload") == 1
        assert (op.uploaded / "upload/dist-static/index.html").read_bytes() == b"fresh"
        assert op.state["variables"]["STATIC_APPROVED_SHA"] == NEW
    else:
        reason = {
            "build-failed": "Simulated failure", "tampered": "inventory mismatch",
            "fresh-tampered": "verified build manifest", "regressed": "older than",
            "plan-expired": "stale",
        }.get(case, "freshness")
        with pytest.raises((ValueError, app.Blocked), match=reason):
            auto.execute(op, NEW, OLD, tmp_path)
        rebuild = case not in ("generated", "tampered", "invalid-lifetime")
        assert op.calls.count("fresh-build") == int(rebuild)
        assert "upload" not in op.calls and "approve" not in op.calls
        assert op.state["target"]["commit"] == OLD
        assert op.state["variables"]["STATIC_APPROVED_SHA"] == OLD
    assert op.workflow_state == "active"
    assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"


def test_regenerated_run_cannot_regress_after_discovery(tmp_path):
    op = RecoveryOperator(tmp_path)
    op.newer_weather_run = lambda destination: "20261031120000"
    with pytest.raises(app.Blocked, match="older than"):
        auto.execute(op, NEW, OLD, tmp_path)
    assert "fresh-build" in op.calls and "upload" not in op.calls
    assert op.workflow_state == "active"
    assert op.state["variables"]["STATIC_APPROVED_SHA"] == OLD


def test_pre_upload_recovery_refuses_to_overwrite_a_different_release(tmp_path):
    op = RecoveryOperator(tmp_path)
    def drift(operator, paused):
        if paused:
            operator.state["target"]["id"] = "different-deployment"
            raise app.Blocked("Production changed externally")
    op.snapshot_hook = drift
    with pytest.raises(app.Blocked):
        auto.execute(op, NEW, OLD, tmp_path)
    assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "false"
    assert op.workflow_state == "disabled_manually"
    assert "enable" not in op.calls and "resume" not in op.calls
    status = json.loads((tmp_path / "publish-status.json").read_text())
    assert status["pause_recovery"] == "RECONCILE"


@pytest.mark.parametrize("event", ["release", "workflow_run", "workflow_dispatch"])
def test_actions_lease_allows_queue_behind_self_but_requires_live_workflow(tmp_path, event):
    op = auto.ActionsOperator(RELEASE, tmp_path)
    op.run_id = "42"
    op.env.update(GITHUB_ACTIONS="true", GITHUB_REPOSITORY=app.REPO,
                  RUNNER_ENVIRONMENT="github-hosted")
    op.gh = lambda path: {"path": auto.DEPLOYER, "status": "in_progress", "event": event}
    op.idle()
    op.gh = lambda path: {"path": auto.PUBLISHER, "status": "in_progress", "event": event}
    with pytest.raises(app.Blocked, match="lease"):
        op.idle()


def test_manual_operator_blocks_active_auto_release(tmp_path):
    op = app.Operator(tmp_path)
    op.gh = lambda path: {"total_count": 1, "workflow_runs": [{"id": 42,
        "status": "in_progress" if app.APP_WORKFLOW in path else "completed"}]}
    with pytest.raises(app.Blocked, match="not idle"):
        op.idle()


@pytest.mark.parametrize("path", app.COMPATIBILITY)
def test_even_whitespace_only_contract_changes_stop_before_any_build(tmp_path, path):
    op = app.Operator(tmp_path)
    op.rules_source = lambda sha: "same\n" + (" " if sha == NEW and path.endswith(".rules") else "")
    op.git = lambda *args: ("e" if args[-1] == NEW + ":" + path else "f") * 40
    op.rules_get = lambda *args: pytest.fail("Must stop before remote Rules read")
    with pytest.raises(app.Blocked, match="migration required"):
        op.compatibility(NEW, OLD, {"VITE_FIREBASE_PROJECT_ID": "navmate-prod"})


def test_automation_workflow_contract():
    workflow = (auto.ROOT / ".github/workflows/static-app-release.yml").read_text()
    triggers = workflow.split("\non:\n")[1].split("\npermissions:")[0]
    assert all(event not in triggers for event in ("push:", "pull_request"))
    # Only the dedicated evidence cleanup job admits schedule (covered in lifecycle tests).
    assert "  schedule:" in triggers
    assert "types: [published]" in triggers
    assert "workflows: [publish-github-release]" in triggers
    assert "workflows: [publish-github-release, test]" not in triggers
    assert "needs: [source-ci]" in workflow
    assert "needs.source-ci.result == 'success'" in workflow
    assert "vars.STATIC_APP_RELEASE_ENABLED == 'true'" in workflow
    assert "environment: static-production" in workflow and "static-publication" not in workflow
    assert "ref: main" in workflow and "persist-credentials: false" in workflow
    assert "github.repository == 'Yuto-24/NavMate' &&" in workflow

    parts = re.split(r"^  ([a-z][a-z0-9-]*):\n", workflow.split("\njobs:\n", 1)[1], flags=re.M)
    jobs = dict(zip(parts[1::2], parts[2::2], strict=True))
    lock = "      group: static-production\n      cancel-in-progress: false\n      queue: max\n"
    assert {name for name, job in jobs.items() if "group: static-production" in job} == {
        "publish", "migration-prepare", "migration-publish",
    }
    assert "id: prepare\n" in jobs["publish"]
    assert "PREPARED_PLAN_SHA256: ${{ steps.prepare.outputs.plan_sha256 }}" in jobs["publish"]
    for name in ("publish", "migration-prepare", "migration-publish"):
        assert lock in jobs[name]

    # Check each remaining authentication path, not counts from retired fixed operations.
    credential_markers = (
        "create_credentials_file: false", "create_credentials_file: true",
        "https://www.googleapis.com/auth/firebase.readonly",
    )
    auth = {name: tuple(job.count(marker) for marker in credential_markers)
            for name, job in jobs.items() if any(marker in job for marker in credential_markers)}
    assert auth == {
        "publish": (2, 0, 2),
        "migration-evidence": (0, 1, 0),
        "migration-prepare": (0, 2, 0),
        "migration-publish": (0, 2, 0),
        "migration-revoke": (0, 1, 0),
        "migration-cleanup": (0, 1, 0),
        "migration-acceptance": (0, 1, 0),
    }

    source = (auto.ROOT / ".github/workflows/static-production.yml").read_text()
    assert "group: static-production\n  cancel-in-progress: false\n  queue: max" in source


@pytest.mark.parametrize("version,branch", [
    ("1.23.0", "release/1.x"), ("2.1.0", "main"), ("2.2.1", "release/2.x"),
])
def test_source_branch_contract(version, branch):
    assert Source(version, branch=branch).source_branch(NEW) == branch


@pytest.mark.parametrize("version,branch", [
    ("1.23.0", "release/2.x"), ("2.2.1", "release/1.x"), ("3.0.0", "main"),
])
def test_publisher_version_must_match_the_supported_branch(version, branch):
    op = Source(version, branch=branch)
    with pytest.raises(app.Blocked, match="version line"):
        auto.select_release(op, {"repository": REPO, "action": "completed",
                                 "workflow_run": {"id": 42}}, "workflow_run")


def test_maintenance_candidate_requires_fresh_approved_branch_ancestry():
    op = Source("2.2.1", branch="release/2.x")
    assert auto.candidate(op, op.selected) == NEW
    assert ("fetch", "origin", "+refs/heads/main:refs/remotes/origin/main") in op.calls
    assert (
        "fetch", "origin", "+refs/heads/release/2.x:refs/remotes/origin/release/2.x"
    ) in op.calls
    assert ("merge-base", "--is-ancestor", NEW, "origin/release/2.x") in op.calls
    op.ancestor = False
    with pytest.raises(app.Blocked, match="Not on release line"):
        auto.candidate(op, op.selected)


def test_failed_main_fetch_cannot_select_a_maintenance_branch():
    op = Source("2.2.1", branch="release/2.x")
    original = op.git

    def git(*args):
        if args == ("fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"):
            raise app.Blocked("source fetch failed")
        return original(*args)

    op.git = git
    with pytest.raises(app.Blocked, match="source fetch failed"):
        auto.candidate(op, op.selected)
    assert not any("release/2.x" in str(call) for call in op.calls)


@pytest.mark.parametrize("version,current,expected", [
    ("1.22.0", OLD, ["prepare", "publish"]),
    ("1.23.0", NEW, []),
    ("1.24.0", OLD, []),
    ("2.0.0", OLD, []),
])
def test_cli_phases_keep_selection_private_and_skip_duplicate_or_stale_events(
    tmp_path, monkeypatch, version, current, expected
):
    source = Source()
    source.variables = lambda: {"STATIC_AUTOMATION_ENABLED": "true", "STATIC_APPROVED_SHA": current}
    event_path = tmp_path / "event.json"
    event_path.write_text(json.dumps({"repository": REPO, "action": "published",
                                     "release": RELEASE}))
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(event_path))
    monkeypatch.setenv("GITHUB_EVENT_NAME", "release")
    monkeypatch.setenv("GITHUB_RUN_ID", "42")
    monkeypatch.setenv("GITHUB_RUN_ATTEMPT", "1")
    monkeypatch.setenv("RUNNER_TEMP", str(tmp_path))
    monkeypatch.setattr(auto.app, "Operator", lambda: source)
    monkeypatch.setattr(auto, "ActionsOperator", lambda *args: source)
    monkeypatch.setattr(auto.app, "release", lambda *args:
                        {"version": version, "commit": current, "dirty": False})
    calls = []
    output = tmp_path / "outputs"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))

    def execute(*args, phases, reviewed=""):
        calls.extend(phases)
        if phases == ("publish",):
            assert reviewed == "a" * 64
        return "a" * 64

    monkeypatch.setattr(auto, "execute", execute)
    for phase in ("prepare", "publish"):
        monkeypatch.setattr(sys, "argv", ["release_automation.py", phase])
        assert auto.main() == 0
        if phase == "prepare" and expected:
            assert output.read_text() == "plan_sha256=" + "a" * 64 + "\n"
            monkeypatch.setenv("PREPARED_PLAN_SHA256", output.read_text().strip().split("=")[1])
    assert calls == expected
    store = auto.release_store()
    assert store.stat().st_mode & 0o077 == 0
    assert (store / "selection.json").stat().st_mode & 0o077 == 0


def test_phase_separation_retains_plan_drift_gate(tmp_path):
    op = SimulatedOperator(tmp_path)
    reviewed = auto.execute(op, NEW, OLD, tmp_path, phases=("prepare",))
    op.state["rules_digest"] = "changed-after-prepare"
    with pytest.raises(app.Blocked, match="changed"):
        auto.execute(op, NEW, OLD, tmp_path, phases=("publish",), reviewed=reviewed)
    assert "pause" not in op.calls and "upload" not in op.calls


@pytest.mark.parametrize("url,accepted", [
    ("https://github.com/Yuto-24/NavMate", True),  # actions/checkout HTTPS origin
    ("https://github.com/Yuto-24/NavMate.git", True),
    ("git@github.com:Yuto-24/NavMate.git", True),
    ("https://github.com/other/NavMate", False),
    ("https://github.com/Yuto-24/AutoNavLog", False),
    ("https://github.com/Yuto-24/AutoNavLog.git", False),
    ("git@github.com:Yuto-24/AutoNavLog.git", False),
    ("https://github.com/Yuto-24/NavMate.evil", False),
    ("https://github.com.evil/Yuto-24/NavMate", False),
])
def test_checkout_origin_forms_reach_source_gate_without_remote_reconfiguration(
    tmp_path, url, accepted
):
    op = app.Operator(tmp_path)
    op.git = lambda *args: url if args[0] == "remote" else ""

    def source_gate(sha):
        raise LookupError("Reached source gate")

    op.source_branch = source_gate
    with pytest.raises(LookupError if accepted else app.Blocked,
                       match="source gate" if accepted else "repository remote"):
        op.snapshot(NEW, OLD)


@pytest.mark.parametrize("repository", [
    {"full_name": "Yuto-24/AutoNavLog", "private": False},
    {"full_name": "other/NavMate", "private": False},
    {"full_name": "Yuto-24/NavMate", "private": True},
    {"full_name": "Yuto-24/NavMate"},
    {},
])
def test_release_event_requires_current_public_repository(repository):
    op = Source()
    with pytest.raises(app.Blocked, match="repository"):
        auto.select_release(op, {"repository": repository, "action": "published",
                                 "release": RELEASE}, "release")
    assert op.calls == []


@pytest.mark.parametrize("repository,accepted", [
    ({"full_name": "Yuto-24/NavMate", "private": False}, True),
    ({"full_name": "Yuto-24/AutoNavLog", "private": False}, False),
    ({"full_name": "other/NavMate", "private": False}, False),
    ({"full_name": "Yuto-24/NavMate", "private": True}, False),
    ({"full_name": "Yuto-24/NavMate"}, False),
    ({}, False),
])
def test_snapshot_requires_current_public_repository_before_publication(
    tmp_path, repository, accepted
):
    op = app.Operator(tmp_path)
    op.git = lambda *args: (
        "https://github.com/Yuto-24/NavMate" if args[0] == "remote"
        else NEW if args[0] == "rev-parse" else ""
    )
    op.source_branch = lambda sha: "main"
    op.variables = lambda: {}  # The next gate requires the existing production configuration.
    op.gh = lambda endpoint: repository
    with pytest.raises(KeyError if accepted else app.Blocked,
                       match="STATIC_ORIGIN" if accepted else "Expected public repository"):
        op.snapshot(NEW, OLD)


@pytest.mark.parametrize("trigger", ["release", "workflow_dispatch", "workflow_run"])
@pytest.mark.parametrize("version", [2, 3])
def test_every_normal_entry_checks_selected_tag_database_version(monkeypatch, trigger, version):
    source = Source()
    event = {"repository": REPO,
             "action": "completed" if trigger == "workflow_run" else "published",
             "workflow_run": {"id": 42}, "release": source.selected,
             "inputs": {"release_id": "123"}}
    selected = auto.select_release(source, event, trigger)
    op = auto.ActionsOperator(selected)
    original_git = source.git

    def git(*args):
        if args[0] == "show" and args[1].endswith(":" + auto.release_preflight.WRITER):
            db = version if args[1].startswith(NEW) else 2
            from tests.unit.test_static_schema_transition import writer_source

            return writer_source(db)
        return original_git(*args)

    op.git = git
    op.gh = lambda path: ({"value": "true"} if path.startswith("actions/variables/")
                          else source.gh(path))
    def require_success(_, sha, *, main_only):
        assert sha == NEW
        assert main_only is False  # Source() is a release/1.x candidate.
        return {}

    monkeypatch.setattr(auto.source_ci, "require_success", require_success)
    reached = []

    def snapshot(*args, **kwargs):
        reached.append(True)
        return {"version": "1.23.0"}

    monkeypatch.setattr(app.Operator, "snapshot", snapshot)
    monkeypatch.setattr(app, "release", lambda *_: {
        "commit": OLD, "dirty": False, "version": "1.22.0",
    })
    if version == 3:
        with pytest.raises(app.Blocked, match="Database version changed"):
            op.snapshot(NEW, OLD)
        assert not reached
    else:
        assert op.snapshot(NEW, OLD)["github_release"] == selected
        assert reached == [True]


@pytest.mark.parametrize("kind", ["workflow", "variable"])
@pytest.mark.parametrize("converges", [True, False])
def test_control_write_is_not_replayed_while_waiting_for_readback(
    tmp_path, monkeypatch, kind, converges,
):
    op = auto.ActionsOperator(RELEASE, tmp_path)
    calls, delays = [], []
    expected = "disabled_manually" if kind == "workflow" else "false"
    old = "active" if kind == "workflow" else "true"

    def gh(path, method="GET", body=None, **_):
        calls.append(method)
        if method != "GET":
            return None
        state = expected if converges and calls.count("GET") >= 3 else old
        return {"state" if kind == "workflow" else "value": state}

    monkeypatch.setattr(op, "gh", gh)
    monkeypatch.setattr(app.time, "sleep", delays.append)
    action = (lambda: op.set_workflow(False)) if kind == "workflow" else (
        lambda: op.set_variable("STATIC_AUTOMATION_ENABLED", "false")
    )
    if converges:
        action()
        assert calls.count("GET") == 3
    else:
        with pytest.raises(app.Blocked, match="could not be confirmed"):
            action()
        assert 2 < calls.count("GET") <= 6
    assert len(delays) == calls.count("GET") - 1
    assert len(calls) - calls.count("GET") == 1


def test_control_read_can_recover_from_a_transient_read_error(tmp_path, monkeypatch):
    op = auto.ActionsOperator(RELEASE, tmp_path)
    delays, writes = [], []
    observations = iter([app.TransientObservation("Temporary read error"), {"state": "active"},
                         {"state": "disabled_manually"}])

    def gh(_path, method="GET", body=None, *, timeout=180):
        if method != "GET":
            writes.append(method)
            return None
        assert timeout == auto.CONTROL_READ_TIMEOUT
        value = next(observations)
        if isinstance(value, Exception):
            raise value
        return value

    monkeypatch.setattr(op, "gh", gh)
    monkeypatch.setattr(app.time, "sleep", delays.append)
    op.set_workflow(False)
    assert writes == ["PUT"]
    assert delays == [1, 2]


def test_interruption_while_recording_upload_stage_restores_scheduler(tmp_path, monkeypatch):
    original = app.Journal.stage
    def stage(self, name):
        if name == "upload":
            raise KeyboardInterrupt
        original(self, name)
    monkeypatch.setattr(app.Journal, "stage", stage)
    op = RecoveryOperator(tmp_path)
    with pytest.raises(KeyboardInterrupt):
        auto.execute(op, NEW, OLD, tmp_path)
    assert "upload" not in op.calls
    assert op.workflow_state == "active"
    assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"


@pytest.mark.parametrize("first_read", ["stale", "temporary-error", "drift", "invalid-inventory"])
def test_approved_sha_inventory_may_be_delayed_but_other_drift_stops(
    tmp_path, monkeypatch, first_read,
):
    class LaggedInventory(RecoveryOperator):
        stale = False
        def set_variable(self, name, value):
            super().set_variable(name, value)
            if name == "STATIC_APPROVED_SHA":
                self.stale = True

        def variables(self):
            live = super().variables()
            if self.stale:
                self.stale = False
                if first_read == "temporary-error":
                    raise app.TransientObservation("GitHub read timed out")
                if first_read == "invalid-inventory":
                    raise app.Blocked("Environment shadows publication variables")
                if first_read == "drift":
                    live["STATIC_ORIGIN"] = "other"
                return {**live, "STATIC_APPROVED_SHA": OLD}
            return live

    delays = []
    monkeypatch.setattr(app.time, "sleep", delays.append)
    op = LaggedInventory(tmp_path)
    if first_read in ("drift", "invalid-inventory"):
        with pytest.raises(app.Blocked, match="Approved/configuration update mismatch|shadows"):
            auto.execute(op, NEW, OLD, tmp_path)
        assert not delays
        assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "false"
    else:
        auto.execute(op, NEW, OLD, tmp_path)
        assert delays == [1]
        assert op.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"
    assert op.calls.count("approve") == op.calls.count("upload") == 1


@pytest.mark.parametrize("method,code,transient", [
    ("GET", 502, True), ("GET", 403, False), ("PATCH", 502, False),
])
def test_only_transient_github_reads_are_classified_for_retry(monkeypatch, method, code, transient):
    monkeypatch.setattr(
        app.subprocess, "run",
        lambda args, **kwargs: app.subprocess.CompletedProcess(args, 1, "", f"gh: (HTTP {code})"),
    )
    with pytest.raises(app.Blocked) as error:
        app.command(["gh", "api", "--hostname", "github.com", "--method", method, "test"])
    assert isinstance(error.value, app.TransientObservation) == transient


@pytest.mark.parametrize("when", ["before-restore", "after-upload", "before-approve"])
def test_safety_gate_retries_only_transient_observations(tmp_path, monkeypatch, when):
    class TemporaryInventoryFailure(RecoveryOperator):
        injected = False

        def variables(self):
            if not self.injected and (
                when == "after-upload" and self.uploaded is not None
                or when == "before-restore" and "fresh-build" in self.calls
            ):
                self.injected = True
                raise app.TransientObservation("Temporary control inventory error")
            return super().variables()

        def idle(self):
            if when == "before-approve" and self.uploaded is not None and not self.injected:
                self.injected = True
                raise app.TransientObservation("Temporary lease read error")
            return super().idle()

    delays = []
    monkeypatch.setattr(app.time, "sleep", delays.append)
    operator = TemporaryInventoryFailure(tmp_path)
    if when == "before-restore":
        operator.fail = "fresh-build"
        operator.weather_current = False
        with pytest.raises(app.Blocked, match="Simulated failure"):
            auto.execute(operator, NEW, OLD, tmp_path)
        assert operator.uploaded is None
        assert operator.state["variables"]["STATIC_APPROVED_SHA"] == OLD
    else:
        auto.execute(operator, NEW, OLD, tmp_path)
        assert operator.calls.count("upload") == 1
    assert operator.injected and delays == [1]
    assert operator.workflow_state == "active"
    assert operator.state["variables"]["STATIC_AUTOMATION_ENABLED"] == "true"
