"""Exercise CI routing against real Git history, without application dependencies."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import ci_changes  # noqa: E402
from check_ci_results import check_results  # noqa: E402


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def commit(root, changes):
    for name, content in changes.items():
        path = root / name
        if content is None:
            path.unlink()
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
    git(root, "add", "--all")
    git(root, "commit", "--quiet", "-m", "fixture")
    return git(root, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path):
    git(tmp_path, "init", "--quiet", "--initial-branch=main")
    git(tmp_path, "config", "user.name", "CI fixture")
    git(tmp_path, "config", "user.email", "ci@example.invalid")
    git(tmp_path, "config", "commit.gpgsign", "false")
    base = commit(
        tmp_path,
        {
            "README.md": "Readme\n",
            "AGENTS.md": "Guide\n",
            "docs/guide.md": "Docs\n",
            "src/app.py": "print('app')\n",
        },
    )
    return tmp_path, base


FUEL_DISPLAY = "web/src/fuelPlanDisplay.ts"
FUEL_SPEC = "web/e2e/fuel-plan-display.spec.ts"


def pr(base, head):
    return {"pull_request": {"base": {"sha": base}, "head": {"sha": head}}}


@pytest.mark.parametrize(
    "changes,run_full",
    [
        ({"README.md": "Updated readme\n"}, False),
        ({"AGENTS.md": "Updated instructions\n"}, False),
        ({".github/pull_request_template.md": "Template\n"}, False),
        ({".github/other.md": "Other input\n"}, True),
        ({"docs/nested/guide.md": "New docs\n", "docs/guide.md": None}, False),
        ({"docs/guide.md": "Docs\n", "src/app.py": "print('changed')\n"}, True),
        ({"KNOWN_ISSUES.md": "Issue text for the UI\n"}, True),
        ({"web/public/help.md": "Public artifact\n"}, True),
        ({"docs/static_quota.example.json": "{}"}, False),
        ({"docs/reference/data.xlsx": "fixture"}, False),
        ({"docs/evidence/ui-copy/release/run.json": "{}"}, False),
        ({"docs/evidence/chart.png": "image"}, False),
        ({"docs/tool.py": "print(1)"}, True),
        ({"docs/evidence/airport-vor-departure.json": "{}"}, True),
        ({"docs/reference/vrep-169-confirmed-source.md": "data"}, True),
        ({"docs/release-2-3-2-copy-request.json": "{}"}, True),
        ({".github/workflows/test.yml": "jobs: {}\n"}, True),
        ({"scripts/ci_changes.py": "# Updated classifier\n"}, True),
        ({"tests/integration/check_ci_changes.py": "# Updated tests\n"}, True),
        ({"unexpected-file": "unknown scope\n"}, True),
        ({"README.md": None}, True),
        ({"src/app.py": None}, True),
    ],
)
def test_scope_allowlist_and_runtime_inputs(repo, changes, run_full):
    root, base = repo
    head = commit(root, changes)
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == (
        ci_changes.JOBS if run_full else frozenset()
    )


def test_pr_uses_merge_base_and_all_commits_on_the_pr(repo):
    root, base = repo
    git(root, "checkout", "--quiet", "-b", "docs")
    head = commit(root, {"docs/guide.md": "Updated docs\n"})
    git(root, "checkout", "--quiet", "main")
    advanced_base = commit(root, {"src/app.py": "print('base moved')\n"})
    assert ci_changes.ci_scope(root, "pull_request", pr(advanced_base, head))[0] == frozenset()

    git(root, "checkout", "--quiet", "docs")
    commit(root, {"src/app.py": "print('PR code')\n"})
    head = commit(root, {"AGENTS.md": "Latest commit is documentation\n"})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.JOBS


@pytest.mark.parametrize(
    "changes",
    [
        {"docs/guide.md": "Updated docs\n"},
        {FUEL_DISPLAY: "source", FUEL_SPEC: "test"},
        {"VERSION": "1.0.0\n"},
        {"CHANGELOG.md": "Release notes\n"},
        {"VERSION": "1.0.0\n", "CHANGELOG.md": "Release notes\n"},
    ],
)
def test_push_always_runs_full_including_documentation_and_release(repo, changes):
    root, base = repo
    head = commit(root, changes)
    event = {"before": base, "after": head}
    assert ci_changes.ci_scope(root, "push", event)[0] == ci_changes.JOBS
    commit(root, {"src/app.py": "print('changed')\n"})
    event["after"] = commit(root, {"AGENTS.md": "Latest commit is documentation\n"})
    assert ci_changes.ci_scope(root, "push", event)[0] == ci_changes.JOBS


def test_moving_code_to_docs_does_not_hide_the_deleted_source(repo):
    root, base = repo
    head = commit(root, {"src/app.py": None, "docs/example.md": "print('app')\n"})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.JOBS


@pytest.mark.parametrize("kind", ["symlink", "executable"])
def test_non_regular_documentation_changes_require_full_ci(repo, kind):
    root, base = repo
    if kind == "symlink":
        (root / "README.md").unlink()
        (root / "README.md").symlink_to("docs/guide.md")
    else:
        (root / "docs/guide.md").chmod(0o755)
    head = commit(root, {})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.JOBS


def test_diff_has_no_file_limit_and_preserves_unusual_paths(repo):
    root, base = repo
    changes = {f"docs/{index:04d}.md": "Documentation\n" for index in range(350)}
    changes["docs/space and\nnewline 日本語.md"] = "More docs\n"
    docs_head = commit(root, changes)
    assert len(ci_changes.changed_files(root, "pull_request", pr(base, docs_head))) == 351
    assert ci_changes.ci_scope(root, "pull_request", pr(base, docs_head))[0] == frozenset()
    head = commit(root, {"src/app.py": "print('changed after many docs')\n"})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.JOBS


@pytest.mark.parametrize(
    "event_name,event",
    [
        ("pull_request", {}),
        ("push", {"before": "0" * 40, "after": "1" * 40}),
        ("push", {"before": "1" * 40, "after": "2" * 40}),
        ("push", {"before": "--output=/tmp/unwanted", "after": "2" * 40}),
        ("push", {"before": None, "after": "2" * 40}),
        ("workflow_dispatch", {}),
    ],
)
def test_unknown_scope_runs_full_ci(repo, event_name, event):
    assert ci_changes.ci_scope(repo[0], event_name, event)[0] == ci_changes.JOBS


def test_empty_diff_runs_full_ci(repo):
    root, base = repo
    assert ci_changes.ci_scope(root, "pull_request", pr(base, base))[0] == ci_changes.JOBS


@pytest.mark.parametrize(
    "changes,selected,reason",
    [
        ({"docs/guide.md": "Updated docs"}, set(), "Documentation → source checks only"),
        (
            {"web/src/seaDisplay.ts": "source", "web/e2e/sea-display.spec.ts": "test"},
            {"web", "local-browser"},
            "Local browser auth suite skipped",
        ),
        (
            {FUEL_DISPLAY: "source", FUEL_SPEC: "test"},
            {"web", "local-browser"},
            "Fuel Plan display only → local-browser, web",
        ),
    ],
)
def test_github_outputs_and_summary(repo, monkeypatch, changes, selected, reason):
    root, base = repo
    head = commit(root, changes)
    event_path = root / "event.json"
    output_path = root / "output.txt"
    summary_path = root / "summary.md"
    event_path.write_text(json.dumps(pr(base, head)))
    monkeypatch.setenv("GITHUB_EVENT_PATH", os.fspath(event_path))
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("GITHUB_OUTPUT", os.fspath(output_path))
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", os.fspath(summary_path))
    ci_changes.main(root)
    assert set(output_path.read_text().splitlines()) == {
        f"skip_local_auth={str('local-browser' in selected).lower()}"
    } | {
        f"run_{job.replace('-', '_')}={str(job in selected).lower()}" for job in ci_changes.JOBS
    }
    assert reason in summary_path.read_text()

    outputs = dict(line.split("=") for line in output_path.read_text().splitlines())
    needs = {
        job: {"result": "success" if job in selected else "skipped"} for job in ci_changes.JOBS
    }
    needs["release-sources"] = {"result": "success", "outputs": outputs}
    assert check_results(needs) == []
    for job in selected:
        assert check_results({**needs, job: {"result": "skipped"}})
    assert "Always required: release-sources and ci-required" in summary_path.read_text()

    event_path.write_text("invalid JSON")
    ci_changes.main(root)
    assert "Event payload could not be read" in summary_path.read_text()
    latest = dict(line.split("=") for line in output_path.read_text().splitlines())
    assert latest.pop("skip_local_auth") == "false"
    assert set(latest.values()) == {"true"}


@pytest.mark.parametrize(
    "paths,expected",
    [
        (["VERSION"], {"release-build"}),
        (["CHANGELOG.md"], {"release-build"}),
        (["VERSION", "CHANGELOG.md"], {"release-build"}),
        (["VERSION", "CHANGELOG.md", "docs/guide.md"], {"release-build"}),
        (
            ["VERSION", "CHANGELOG.md", "docs/evidence/ui-copy/release/request.json"],
            {"release-build"},
        ),
        (["VERSION", "web/src/App.tsx"], ci_changes.WEB_JOBS | {"release-build"}),
        (
            ["CHANGELOG.md", "src/autonavlog/domain/calculation.py"],
            ci_changes.PYTHON_JOBS | {"release-build"},
        ),
        (["VERSION", "services/msm-trigger/worker.ts"], {"release-build", "msm-trigger"}),
        (["VERSION", "unknown-input"], ci_changes.JOBS),
        (["CHANGELOG.md", ".github/workflows/test.yml"], ci_changes.JOBS),
        (["VERSION", "web/package-lock.json"], ci_changes.JOBS),
        (["web/src/components/NavLogTable.tsx"], ci_changes.WEB_JOBS),
        ([FUEL_DISPLAY], {"web", "local-browser"}),
        ([FUEL_SPEC], {"web", "local-browser"}),
        ([FUEL_DISPLAY, FUEL_SPEC], {"web", "local-browser"}),
        ([FUEL_DISPLAY, FUEL_SPEC, "web/src/localProjectRepository.ts"], ci_changes.WEB_JOBS),
        ([FUEL_DISPLAY, "web/src/auth.ts"], ci_changes.WEB_JOBS),
        ([FUEL_SPEC, "web/src/accountSync.ts"], ci_changes.WEB_JOBS),
        ([FUEL_DISPLAY, "web/vite.config.ts"], ci_changes.JOBS),
        ([FUEL_SPEC, "web/e2e/other-display.spec.ts"], ci_changes.JOBS),
        (["web/src/styles.css"], ci_changes.WEB_JOBS),
        (["web/src/accountSync.ts", "web/src/auth.ts"], ci_changes.WEB_JOBS),
        (["web/src/localProjectRepository.ts"], ci_changes.WEB_JOBS),
        (["src/autonavlog/domain/calculation.py"], ci_changes.PYTHON_JOBS),
        (["src/autonavlog/web/cloudflare_access.py"], ci_changes.PYTHON_JOBS),
        (["services/taf-proxy/worker.mjs"], {"taf-proxy", "web", "local-browser"}),
        (["services/notam-s2019/airport-worker.mjs"], ci_changes.JOBS),
        (["services/notam-s2019/test_airport_worker.cjs"], ci_changes.JOBS),
        (["services/msm-trigger/worker.ts"], {"msm-trigger"}),
        (["services/msm-trigger/new-case.test.mjs"], {"msm-trigger"}),
        (["services/taf-proxy/new-case.test.mjs"], {"taf-proxy"}),
        (
            ["services/msm-trigger/worker.ts", "services/msm-trigger/worker.test.mjs"],
            {"msm-trigger"},
        ),
        (
            ["services/taf-proxy/worker.mjs", "services/taf-proxy/runtime.test.mjs"],
            {"taf-proxy", "web", "local-browser"},
        ),
        (
            ["services/msm-trigger/ops.test.mjs", "services/taf-proxy/crowd.test.mjs"],
            {"msm-trigger", "taf-proxy"},
        ),
        (
            ["services/msm-trigger/fixtures.mjs", "services/msm-trigger/worker.test.mjs"],
            ci_changes.JOBS,
        ),
        (["services/taf-proxy/nested/new.test.mjs"], ci_changes.JOBS),
        (["services/taf-proxy/.hidden.test.mjs"], ci_changes.JOBS),
        (
            ["web/src/App.tsx", "services/msm-trigger/entrypoint.ts"],
            ci_changes.WEB_JOBS | {"msm-trigger"},
        ),
        (["web/src/App.tsx", "docs/guide.md"], ci_changes.WEB_JOBS),
        (["web/src/App.tsx", "new-tool.py"], ci_changes.JOBS),
        (["web/src/new.wasm"], ci_changes.JOBS),
        (["web/e2e/auth.spec.ts"], {"web", "local-browser"}),
        (["web/e2e/dev-shared.spec.ts"], {"web", "account-sync"}),
        (["web/e2e/dev-shared-firestore.spec.ts"], {"web", "account-sync"}),
        (["web/e2e/sync.spec.ts", "web/e2e/storage-upgrade.spec.ts"], {"web", "account-sync"}),
        (["web/package-lock.json"], ci_changes.JOBS),
        (["services/msm-trigger/package.json"], ci_changes.JOBS),
        (["firestore.rules"], ci_changes.JOBS),
        (["data/performance/sr22.csv"], ci_changes.JOBS),
        (["pyproject.toml"], ci_changes.JOBS),
        (["web/vite.config.ts"], ci_changes.JOBS),
    ],
)
def test_pr_impact_selects_complete_suites(repo, paths, expected):
    root, base = repo
    head = commit(root, dict.fromkeys(paths, "changed\n"))
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == expected


def test_deleted_and_moved_inputs_retain_both_scopes(repo):
    root, _ = repo
    base = commit(root, {"web/src/App.tsx": "web", "services/msm-trigger/worker.ts": "worker"})
    head = commit(root, {"web/src/App.tsx": None, "services/msm-trigger/worker.ts": "web"})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.WEB_JOBS | {
        "msm-trigger"
    }


@pytest.mark.parametrize("mode", ["100755", "120000", "160000"])
@pytest.mark.parametrize(
    "path",
    [
        "web/src/App.tsx", "VERSION", "CHANGELOG.md", "docs/evidence/review.json",
        ".github/pull_request_template.md",
    ],
)
def test_non_regular_source_falls_back_to_full(mode, path):
    assert (
        ci_changes.classify(ci_changes.Change(path, "100644", mode))[0]
        == ci_changes.JOBS
    )


@pytest.mark.parametrize("path", ["VERSION", "CHANGELOG.md"])
def test_deleted_release_source_runs_full_ci(repo, path):
    root, _ = repo
    base = commit(root, {path: "release input\n"})
    head = commit(root, {path: None})
    assert ci_changes.ci_scope(root, "pull_request", pr(base, head))[0] == ci_changes.JOBS


@pytest.mark.parametrize(
    "paths,reasons",
    [
        (["services/msm-trigger/worker.test.mjs"], ["msm-trigger dedicated tests → msm-trigger"]),
        (
            ["services/taf-proxy/worker.mjs", "services/taf-proxy/runtime.test.mjs"],
            [
                "taf-proxy Worker source → local-browser, taf-proxy, web",
                "taf-proxy dedicated tests → taf-proxy",
            ],
        ),
        (["unrecognized"], ["Shared or unclassified input → full CI"]),
    ],
)
def test_scope_explains_matching_rules(repo, paths, reasons):
    root, base = repo
    head = commit(root, dict.fromkeys(paths, "changed\n"))
    _, summary, skip_auth = ci_changes.ci_scope(root, "pull_request", pr(base, head))
    expected = {f"- {reason}" for reason in reasons}
    if "services/taf-proxy/worker.mjs" in paths:
        assert skip_auth
        expected.add(
            "- Local browser auth suite skipped: "
            "selected inputs do not affect authentication or sync."
        )
    assert set(summary.splitlines()) == expected


@pytest.mark.parametrize(
    "paths,expected,skip_auth",
    [
        (["web/src/components/MapBackground.tsx", "web/e2e/map-background.spec.ts",
          "web/src/seaDisplay.ts", "web/e2e/sea-display.spec.ts"], {"web", "local-browser"}, True),
        (["web/src/terrain.ts", "web/src/sea.ts", "web/e2e/route-planning.spec.ts",
          "web/e2e/terrain-unit.spec.ts"], ci_changes.WEB_JOBS, False),
        (["web/e2e/persistence.spec.ts", "web/e2e/sync.spec.ts"],
         ci_changes.WEB_JOBS, False),
        (["web/src/seaDisplay.ts", "web/e2e/auth.spec.ts"], {"web", "local-browser"}, False),
        (["web/src/seaDisplay.ts", "web/e2e/helpers/mapCandidates.ts"], ci_changes.JOBS, False),
    ],
)
def test_map_display_and_cross_feature_changes(repo, paths, expected, skip_auth):
    root, base = repo
    head = commit(root, dict.fromkeys(paths, "changed"))
    jobs, summary, skipped = ci_changes.ci_scope(root, "pull_request", pr(base, head))
    assert jobs == expected
    assert skipped is skip_auth
    assert ("auth suite skipped" in summary) is skip_auth


def test_executable_map_source_keeps_auth_in_full_ci(repo):
    root, base = repo
    source = "web/src/seaDisplay.ts"
    commit(root, {source: "source"})
    (root / source).chmod(0o755)
    head = commit(root, {})
    jobs, _, skip_auth = ci_changes.ci_scope(root, "pull_request", pr(base, head))
    assert jobs == ci_changes.JOBS
    assert not skip_auth
