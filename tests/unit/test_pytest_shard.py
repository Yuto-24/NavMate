from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("pytest_shard", ROOT / "scripts/pytest_shard.py")
assert spec and spec.loader
shard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shard)


def test_partition_keeps_every_file_once_and_balances_measured_work():
    durations = {"a": 10, "b": 8, "c": 3, "d": 1}
    bins = shard.partition(["a", "b", "a", "c", "d"], durations, 2)
    assert bins == [["a", "d"], ["b", "c"]]
    assert sorted(file for group in bins for file in group) == sorted(durations)


def test_partition_accounts_for_shared_checks_on_first_shard():
    durations = {"slow": 40, "medium": 25, "fast": 5}
    bins = shard.partition(list(durations), durations, 2, shared_seconds=20)
    assert bins == [["medium"], ["slow", "fast"]]


def test_partition_includes_new_files_and_is_order_independent():
    files = ["old", "new", "another"]
    bins = shard.partition(files, {"old": 10}, 2)
    assert bins == shard.partition(list(reversed(files)), {"old": 10}, 2)
    assert sorted(file for group in bins for file in group) == sorted(files)


def test_partition_rejects_invalid_count():
    with pytest.raises(ValueError):
        shard.partition(["a"], {}, 0)


@pytest.mark.parametrize("mode", ["valid", "missing", "duplicate", "different", "coverage"])
def test_manifest_gate(tmp_path, mode):
    validator_spec = importlib.util.spec_from_file_location(
        "check_pytest_shards", ROOT / "scripts/check_pytest_shards.py"
    )
    assert validator_spec and validator_spec.loader
    validator = importlib.util.module_from_spec(validator_spec)
    validator_spec.loader.exec_module(validator)
    collected = ["a", "b", "c", "d"]
    for index in (1, 2, 3, 4):
        folder = tmp_path / str(index)
        folder.mkdir()
        manifest = {"shard": index, "count": 4, "collected": collected,
                    "selected": [collected[index - 1]]}
        if mode == "missing" and index == 4:
            continue
        if mode == "duplicate" and index == 4:
            manifest["selected"] = ["a"]
        if mode == "different" and index == 4:
            manifest["collected"] = ["b"]
        (folder / "collection.json").write_text(json.dumps(manifest))
        if mode != "coverage" or index != 4:
            (folder / ".coverage").touch()
    if mode == "valid":
        validator.check(tmp_path, 4)
    else:
        with pytest.raises(ValueError):
            validator.check(tmp_path, 4)


@pytest.mark.parametrize("value", ["0/2", "3/2", "1/0", "one/two", "1", "1/2/3"])
def test_plugin_rejects_invalid_shard(monkeypatch, value):
    monkeypatch.setenv("CI_PYTEST_SHARD", value)
    with pytest.raises(pytest.UsageError):
        shard.pytest_collection_modifyitems(None, [])


def test_workflow_preserves_aggregate_gates_and_all_browser_suites():
    workflow = (ROOT / ".github/workflows/test.yml").read_text()
    assert "needs: [release-sources, pytest-tests]" in workflow
    assert "needs: [release-sources, local-browser-tests]" in workflow
    for job, following in (("pytest", "runtime"), ("local-browser", "account-sync-tests")):
        block = workflow.split(f"  {job}:\n", 1)[1].split(f"  {following}:\n", 1)[0]
        assert 'run: test "$RESULT" = success' in block
        assert "if: ${{ always() && (needs.release-sources.result" in block
    assert "fail-fast: false" in workflow
    for command in (
        "npm --prefix web run test:auth",
        "npm --prefix web run test:local -- --grep-invert '@sea-detail|@map-detail' --workers=2",
        "playwright.browser-acceptance.config.ts --workers=2",
        "npm --prefix web run test:taf",
    ):
        assert workflow.count(command) == 1
    package = (ROOT / "web/package.json").read_text()
    assert "@local-main" in package
    assert '["local","acceptance","clipboard","notification"]' in workflow
    assert '"web/playwright.${{ matrix.suite }}.config.ts" --workers=2' in workflow
    assert "python scripts/check_pytest_shards.py coverage-shards 5" in workflow
    assert "python -m coverage combine coverage-shards/*/.coverage" in workflow


def test_new_file_does_not_inherit_the_outlier_weight():
    durations = {"heavy": 400, "a": 1, "b": 1, "c": 1}
    bins = shard.partition([*durations, "new"], durations, 2)
    assert bins[0] == ["heavy"]
    assert sorted(bins[1]) == ["a", "b", "c", "new"]


@pytest.fixture
def timing():
    timing_spec = importlib.util.spec_from_file_location(
        "pytest_timing_weights", ROOT / "scripts/pytest_timing_weights.py"
    )
    assert timing_spec and timing_spec.loader
    timing = importlib.util.module_from_spec(timing_spec)
    timing_spec.loader.exec_module(timing)
    return timing


def test_junit_weights_resolve_unittest_class_to_its_source(tmp_path, timing):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests/test_example.py").touch()
    report = tmp_path / "report.xml"
    report.write_text('<testsuite><testcase classname="tests.test_example.First" time="1.5"/>'
                      '<testcase classname="tests.test_example.Second" time="2"/></testsuite>')
    assert timing.weights(report, tmp_path) == {"tests/test_example.py": 3.5}
    report.write_text('<testsuite><testcase classname="tests.missing.Class" time="1"/></testsuite>')
    with pytest.raises(ValueError, match="No source file"):
        timing.weights(report, tmp_path)


def test_split_solver_cases_preserving_file_fixtures_and_new_tests(tmp_path, monkeypatch, timing):
    solver = "tests/unit/test_rjfm_inbound_guidance.py"
    report = tmp_path / "report.xml"
    names = ["test_one", "test_two", "test_boundary[250.0]", "test_boundary[290.0]"]
    report.write_text("<testsuite>" + "".join(
        f'<testcase classname="tests.unit.test_rjfm_inbound_guidance" name="{name}" time="60"/>'
        for name in names
    ) + "</testsuite>")
    weights = timing.weights(report, ROOT)
    cases = [f"{solver}::{name}" for name in names]
    assert weights == dict.fromkeys(cases, 60.0)
    weights["ordinary.py"] = 1
    path = tmp_path / "weights.json"
    path.write_text(json.dumps(weights))
    monkeypatch.setattr(shard, "TIMINGS", path)
    monkeypatch.delenv("CI_PYTEST_MANIFEST", raising=False)
    ordinary = ["ordinary.py::test_a", "ordinary.py::test_b"]
    collected = [*cases, *ordinary, f"{solver}::test_new", "new.py::test_a"]
    config = SimpleNamespace(hook=SimpleNamespace(pytest_deselected=lambda items: None))
    seen = []
    for index in range(1, 5):
        monkeypatch.setenv("CI_PYTEST_SHARD", f"{index}/4")
        items = [SimpleNamespace(nodeid=nodeid) for nodeid in collected]
        shard.pytest_collection_modifyitems(config, items)
        selected = [item.nodeid for item in items]
        assert len(set(selected) & set(cases)) == 1
        assert [key for key in selected if key in ordinary] in [[], ordinary]
        seen.extend(selected)
    assert sorted(seen) == sorted(collected)
