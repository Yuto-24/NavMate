import hashlib
from copy import deepcopy
from pathlib import Path

import pytest

from scripts.static_ops import msm_app_check as check
from scripts.static_ops import publication_gate as gate
from tests.unit.test_static_publication_gate import fixture_artifact


@pytest.fixture
def renewal(tmp_path, monkeypatch):
    app = tmp_path / "app"
    identity = {"commit": "a" * 40, "dirty": False, "configuration": {"project": "example"}}
    path = fixture_artifact(app, identity) / "release.json"
    current = gate.artifact(app, identity)
    current["msmAppCheck"] = {"run": 13, "attempt": 2}
    current["files"]["weather/msm/catalog.json"]["sha256"] = "b" * 64
    success = {"status": "completed", "conclusion": "success"}
    run = dict(success, id=13, run_attempt=2, path=".github/workflows/static-production.yml",
               head_repository={"full_name": "Yuto-24/NavMate"},
               head_branch="main", event="schedule")
    names = [
        "Build and test candidate in isolation without provider credentials",
        "Validate candidate using independent tooling after Production Browser E2E",
        "msm-aip-v1/" + check.app_digest(current),
        "Upload static files only (TAF Worker is independent)",
        "Verify canonical deployment and fresh catalog",
    ]
    workflow = (Path(__file__).parents[2] / check.WORKFLOW).read_text()
    assert all(f"name: {name}\n" in workflow for name in names if not name.startswith("msm-"))
    job = dict(success, name="msm-detected/20261227060000",
               steps=[dict(success, name=name) for name in names])
    responses = {"actions/runs/13": run, "actions/runs/13/attempts/2/jobs?per_page=100":
                 {"total_count": 1, "jobs": [job]}}
    monkeypatch.setattr(check, "GitHub", lambda token: responses.__getitem__)

    def prepare():
        out = tmp_path / "output"
        check.prepare(path, gate.artifact(app, current), current, {
            "GITHUB_RUN_ID": "22", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_OUTPUT": str(out),
        })
        result = dict(line.split("=") for line in out.read_text().splitlines())
        assert result["release"] == hashlib.sha256(path.read_bytes()).hexdigest()
        return result, gate.artifact(app, current)

    return current, run, job, responses, prepare


def test_same_app_with_new_weather_keeps_original_check(renewal):
    current, _, _, _, prepare = renewal
    result, candidate = prepare()
    assert result["verified"] == result["release"]
    assert result["check"] == "msm-aip-reused/" + check.app_digest(current)
    assert candidate["msmAppCheck"] == current["msmAppCheck"]


@pytest.mark.parametrize("failure", [
    "missing", "malformed", "expired", "attempt", "branch", "repo", "event", "workflow", "run",
    "job", "reused", "digest", "missing_step", "readback", "inventory", "gsm", "epoch",
])
def test_invalid_evidence_requires_new_full_check(renewal, failure, monkeypatch):
    current, run, job, responses, prepare = renewal
    match failure:
        case "missing":
            del current["msmAppCheck"]
        case "malformed":
            current["msmAppCheck"]["run"] = True
        case "expired":
            responses.clear()
        case "attempt":
            run["run_attempt"] += 1
        case "branch":
            run["head_branch"] = "other"
        case "repo":
            run["head_repository"]["full_name"] = "fork/NavMate"
        case "event":
            run["event"] = "pull_request"
        case "workflow":
            run["path"] = ".github/workflows/test.yml"
        case "run":
            run["conclusion"] = "cancelled"
        case "job":
            job["conclusion"] = "failure"
        case "reused":
            job["steps"][2]["name"] = "msm-aip-reused/" + check.app_digest(current)
        case "digest":
            job["steps"][2]["name"] += "0"
        case "missing_step":
            job["steps"].pop(0)
        case "readback":
            job["steps"][-1]["conclusion"] = "skipped"
        case "inventory":
            current["files"]["index.html"]["sha256"] = "f" * 64
        case "gsm":
            current["files"]["weather/gsm/catalog.json"] = {}
        case "epoch":
            monkeypatch.setattr(check, "CONTRACT", "msm-aip-v2")
    result, candidate = prepare()
    assert "verified" not in result
    assert candidate["msmAppCheck"] == {"run": 22, "attempt": 1}
    assert result["check"] == f"{check.CONTRACT}/{check.app_digest(candidate)}"


def test_digest_binds_all_release_metadata_and_non_msm_bytes(renewal):
    current, *_ = renewal
    for key in ("commit", "configuration", "dirty", "version", "pyodideVersion"):
        changed = deepcopy(current)
        del changed[key]
        assert check.app_digest(changed) != check.app_digest(current)
