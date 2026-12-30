from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def command_runner(tmp_path):
    binary = tmp_path / "npm"
    binary.write_text(
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n[ "$*" != "${FAIL_COMMAND:-}" ]\n'
    )
    binary.chmod(0o755)
    calls = tmp_path / "calls"

    def run(suite, fail="", script="run_account_sync_suite.sh"):
        result = subprocess.run(
            ["sh", str(ROOT / "scripts" / script), *suite],
            env={
                **os.environ,
                "PATH": f"{tmp_path}:{os.environ['PATH']}",
                "CALLS": str(calls),
                "FAIL_COMMAND": fail,
            },
            capture_output=True,
            text=True,
            timeout=5,
        )
        return result, calls.read_text().splitlines() if calls.exists() else []

    return run


@pytest.mark.parametrize("project", ["chromium", "webkit"])
def test_sync_projects_keep_all_tests_and_worker_setting(command_runner, project):
    result, calls = command_runner([project])
    assert result.returncode == 0
    assert calls == [f"--prefix web run test:sync -- --project={project} --workers=2"]


def test_isolated_migration_generates_release_notes_without_storage_upgrade():
    scripts = json.loads((ROOT / "web/package.json").read_text())["scripts"]
    assert scripts["pretest:migration"] == "npm run generate:release-notes"


def test_contracts_keep_rules_storage_and_both_migration_projects(command_runner):
    result, calls = command_runner(["contracts"])
    assert result.returncode == 0
    assert calls == [
        f"--prefix web run test:{suite}" for suite in ["firestore", "storage-upgrade", "migration"]
    ]


@pytest.mark.parametrize(
    ("suite", "expected"),
    [
        (["contracts", "storage"], ["firestore", "storage-upgrade"]),
        (
            ["contracts", "ci"],
            [
                "firestore",
                "storage-upgrade -- --workers=2 --grep-invert "
                "^webkit .*schema4-transition[.]spec[.]ts",
            ],
        ),
        (["migration-chromium", "ci"], ["migration -- --project=chromium"]),
        (
            ["migration-ipad-webkit", "ci"],
            ["migration -- --project=ipad-webkit --grep-invert @migration-errors"],
        ),
        (
            ["webkit", "ci"],
            [
                "sync -- --project=webkit --workers=2",
                "migration -- --project=ipad-webkit --grep @migration-errors",
                "storage-upgrade -- --project=webkit --grep schema4-transition[.]spec[.]ts",
            ],
        ),
        (["migration-chromium"], ["migration -- --project=chromium"]),
        (["migration-ipad-webkit"], ["migration -- --project=ipad-webkit"]),
    ],
)
@pytest.mark.parametrize("fail", [False, True])
def test_contract_runners_are_disjoint_and_propagate_failure(command_runner, suite, expected, fail):
    result, calls = command_runner(suite, f"--prefix web run test:{expected[-1]}" if fail else "")
    assert (result.returncode != 0) is fail
    assert calls == [f"--prefix web run test:{name}" for name in expected]


@pytest.mark.parametrize("suite", [[], ["unknown"], ["chromium; true"]])
def test_unknown_suite_fails_without_running_a_test(command_runner, suite):
    result, calls = command_runner(suite)
    assert result.returncode == 2
    assert calls == []


def test_failed_rules_stop_remaining_contract_tests(command_runner):
    result, calls = command_runner(["contracts"], "--prefix web run test:firestore")
    assert result.returncode != 0
    assert calls == ["--prefix web run test:firestore"]


@pytest.mark.parametrize("failed_index", [0, 1])
def test_webkit_failure_stops_before_schema4(command_runner, failed_index):
    stages = [
        "--prefix web run test:sync -- --project=webkit --workers=2",
        "--prefix web run test:migration -- --project=ipad-webkit --grep @migration-errors",
    ]
    result, calls = command_runner(["webkit", "ci"], stages[failed_index])
    assert result.returncode != 0
    assert calls == stages[:failed_index + 1]


def test_workflow_requires_every_isolated_runner_and_complete_selection():
    source = (ROOT / ".github/workflows/test.yml").read_text()
    block = source.split("  account-sync-tests:\n")[1].split("  msm-trigger:\n")[0]
    assert "suite: [chromium]" in block
    assert "fail-fast: false" in block
    assert "needs: [release-sources, account-sync-tests]" in block
    assert "if: ${{ always() &&" in block
    assert 'run: test "$RESULT" = success' in block
    assert "emulators:exec --only firestore --project demo-autonavlog-sync" in block
    assert '"sh scripts/run_account_sync_suite.sh $SUITE $SHARD"' in block
    web = source.split("  web:\n")[1].split("  taf-proxy:\n")[0]
    assert "node web/scripts/check-account-sync-partition.mjs" in web
    assert "shard: [1, 2, 3, 4, 5]" in block
    assert "matrix.suite == 'chromium' && format('{0}/5', matrix.shard)" in block
    assert (
        "(matrix.suite == 'webkit' || matrix.suite == 'contracts' || "
        "startsWith(matrix.suite, 'migration-')) && 'ci' || ''" in block
    )
    assert "PWTEST_SHARD_WEIGHTS: ${{ matrix.suite == 'chromium' && '1:2:3:2:3' || '' }}" in block
    assert "- {suite: webkit, shard: 1}" in block
    for suite in ["contracts", "migration-chromium", "migration-ipad-webkit"]:
        assert block.count(f"- {{suite: {suite}, shard: 1}}") == 1
    assert "if: matrix.suite == 'contracts' && matrix.shard == 1" in block
    for shard in [1, 2]:
        assert block.count(f"- {{suite: dev-shared, shard: {shard}}}") == 1
    assert "if: matrix.suite == 'dev-shared'" in block
    assert block.count("npm --prefix web run test:dev-shared") == 1
    assert (
        "npm --prefix web run test:dev-shared -- "
        "${{ matrix.shard == 1 && '--grep-invert' || '--grep' }} @dev-account-switch" in block
    )
    assert "name: account-sync-${{ matrix.suite }}-${{ matrix.shard }}-failure" in block


@pytest.mark.parametrize(
    ("suite", "engines"),
    [
        ("chromium", "chromium"),
        ("webkit", "webkit"),
        ("contracts", "chromium webkit"),
        ("migration-chromium", "chromium"),
        ("migration-ipad-webkit", "webkit"),
    ],
)
def test_browser_install_matches_suite(command_runner, suite, engines):
    result, calls = command_runner([suite], script="install_account_sync_browsers.sh")
    assert result.returncode == 0
    assert calls == [f"--prefix web exec -- playwright install --with-deps {engines}"]


@pytest.mark.parametrize("suite", [[], ["unknown"], ["chromium; true"]])
def test_browser_install_rejects_unknown_suite(command_runner, suite):
    result, calls = command_runner(suite, script="install_account_sync_browsers.sh")
    assert result.returncode == 2
    assert calls == []


def test_browser_install_failure_is_not_ignored(command_runner):
    result, _ = command_runner(
        ["chromium"],
        "--prefix web exec -- playwright install --with-deps chromium",
        script="install_account_sync_browsers.sh",
    )
    assert result.returncode != 0


def test_browser_jobs_use_matching_preinstalled_image():
    source = (ROOT / ".github/workflows/test.yml").read_text()
    version = json.loads((ROOT / "web/package.json").read_text())["devDependencies"][
        "@playwright/test"
    ]
    lock = json.loads((ROOT / "web/package-lock.json").read_text())
    assert lock["packages"]["node_modules/@playwright/test"]["version"] == version
    for job, next_job in [
        ("local-browser-tests", "local-browser"),
        ("account-sync-tests", "account-sync"),
    ]:
        block = source.split(f"  {job}:\n")[1].split(f"  {next_job}:\n")[0]
        assert f"image: mcr.microsoft.com/playwright:v{version}-noble" in block
        assert "options: --ipc=host" in block
        assert "shell: bash" in block
        assert "playwright install" not in block
        assert "install_account_sync_browsers.sh" not in block
        assert "npm --prefix web ci" in block


@pytest.mark.parametrize(
    "shard", ["1/2", "2/2", "1/3", "2/3", "3/3", "1/5", "2/5", "3/5", "4/5", "5/5"],
)
def test_sync_shards_keep_project_and_one_worker(command_runner, shard):
    project = "chromium"
    result, calls = command_runner([project, shard])
    assert result.returncode == 0
    assert calls == [
        f"--prefix web run test:sync -- --project={project} "
        f"--fully-parallel --workers=1 --shard={shard}"
    ]


@pytest.mark.parametrize("shard", ["", "0/3", "4/3", "6/5", "3/2", "1/3; true"])
def test_invalid_sync_shard_never_runs_tests(command_runner, shard):
    result, calls = command_runner(["chromium", shard])
    assert result.returncode == 2
    assert calls == []


def test_local_shards_keep_auxiliary_tests_once_and_auth_separate():
    source = (ROOT / ".github/workflows/test.yml").read_text()
    block = source.split("  local-browser-tests:\n")[1].split("  local-browser:\n")[0]
    assert '["local","acceptance","clipboard","notification"]' in block
    assert "skip_local_auth: ${{ steps.changes.outputs.skip_local_auth }}" in source
    assert "shard: [1]" in block
    assert '["smoke"]' in block
    auth = '[{"suite":"auth","shard":1},{"suite":"auth","shard":2},{"suite":"auth","shard":3}'
    assert "&& '[]' || '" + auth + "]')" in block
    assert "|| '" + auth + ',{"suite":"local","shard":2}' in block
    assert "--grep '@local-smoke'" in block
    for shard in range(2, 12):
        assert f'{{"suite":"local","shard":{shard}}}' in block
    assert 'if [ "${{ matrix.suite }}" = local ]; then' in block
    for suite in ["clipboard", "acceptance"]:
        assert f'elif [ "${{{{ matrix.suite }}}}" = {suite} ]; then' in block
    assert 'exit "$local_status"' in block
    assert (
        "PWTEST_SHARD_WEIGHTS=13:12:12:10:6:9:8:10:5:10:10 "
        "npm --prefix web run test:local -- --grep-invert '@sea-detail|@map-detail' "
        '--workers=2 --fully-parallel --shard=${{ matrix.shard }}/11 || local_status=$?'
    ) in block
    terrain_step = (
        "      - run: npm --prefix web run test:terrain\n"
        "        if: matrix.suite == 'local' && matrix.shard == 1"
    )
    assert terrain_step in block
    assert block.count("npm --prefix web run test:terrain\n") == 1
    guard = "if: matrix.suite != 'auth' && matrix.suite != 'notification'"
    assert "npm --prefix web run build:local\n        " + guard in block
    assert (
        "if: matrix.suite == 'auth' || matrix.suite == 'notification'\n"
        "        id: prepare_vite"
    ) in block
    assert "npm --prefix web run prepare:local\n" in block
    assert "npm --prefix web run generate:release-notes\n" in block
    assert (
        "if: matrix.suite == 'auth'\n"
        "        run: PWTEST_SHARD_WEIGHTS=6:3:5 npm --prefix web run test:auth -- "
        "--fully-parallel --workers=1 "
        "--shard=${{ matrix.shard }}/3"
    ) in block
    assert (
        "if: matrix.suite == 'auth' && matrix.shard == 1\n"
        "        run: npm --prefix web run test:sync-component"
    ) in block
    assert (
        "if: matrix.suite == 'notification'\n"
        "        run: npm --prefix web run test:notification -- --fully-parallel --workers=2"
    ) in block
    assert (
        "if: >-\n"
        "          !cancelled() && steps.prepare_vite.outcome == 'success' &&\n"
        "          github.event_name != 'pull_request' && matrix.suite == 'auth' && "
        "matrix.shard == 3\n"
        "        run: npm --prefix web run test:unreleased"
    ) in block
    for suite in ["auth", "sync-component", "notification", "unreleased"]:
        assert block.count(f"npm --prefix web run test:{suite}") == 1
    for output in [
        "autonavlog-sync-component-browser",
        "navmate-416-443-test-results",
        "navmate-543-browser",
    ]:
        assert f"/tmp/{output}" in block
    server_step = block.split(
        "      - name: Verify Local persistence and session/calculation "
        "regression without FastAPI\n"
    )[1].split("      - name:")[0]
    assert guard in server_step
    assert "if [ '${{ matrix.shard }}' = 1 ]; then" in block
    assert "--grep '@local-static'" in block
    assert "name: local-browser-${{ matrix.suite }}-${{ matrix.shard }}-failure" in block


def test_migration_harness_is_only_started_for_migration():
    source = (ROOT / ".github/workflows/test.yml").read_text()
    step = source.split(
        "      - name: Verify real SDK, Rules and cross-device Local-first workflows\n"
    )[1].split("      - name:")[0]
    guarded = step.split('if [[ "$SUITE" == migration-* ]]; then\n')[1].split('          fi\n')[0]
    assert "python -m uvicorn migration_harness:app" in guarded
    assert "http://127.0.0.1:8186/healthz" in guarded
    assert step.count("python -m uvicorn migration_harness:app") == 1
    assert step.index("          fi\n") < step.index("npx --yes firebase-tools")


def test_java_archive_is_verified_before_extraction(tmp_path):
    source = (ROOT / ".github/workflows/test.yml").read_text()
    step = source.split("      - name: Install Java 21 for Firebase emulators\n")[1]
    script = step.split("        run: |\n")[1].split("      - run:")[0]
    assert "temurin21-binaries/releases/download/jdk-21." in script
    assert "java -version" in script
    stubs = """
        curl() { echo invalid > jre.tar.gz; }
        tar() { echo extracted; }
        ln() { return 1; }
    """
    result = subprocess.run(
        ["bash", "-eo", "pipefail", "-c", stubs + script],
        cwd=tmp_path,
        env={"TMPDIR": str(tmp_path), "LC_ALL": "C"},
        capture_output=True,
        text=True,
        timeout=5,
    )
    assert result.returncode != 0
    assert "jre.tar.gz: FAILED" in result.stdout
    assert "extracted" not in result.stdout
