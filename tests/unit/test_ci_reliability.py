import pytest

from scripts import ci_reliability as ci


def run(number, result, attempt=1):
    return {
        "id": number,
        "run_number": number,
        "html_url": f"https://example.org/{number}",
        "head_sha": "abc",
        "conclusion": result,
        "run_attempt": attempt,
    }


def test_first_attempt_and_recovery(monkeypatch):
    pages = [
        {"total_count": 6, "workflow_runs": [run(1, "success"), run(2, "success", 3)]},
        {
            "total_count": 6,
            "workflow_runs": [
                run(3, "success", 2),
                run(4, "failure", 2),
                run(5, None, 2),
                run(6, "success", 2),
            ],
        },
    ]

    def api(path, *options):
        if path.startswith("actions/workflows/"):
            assert options == ("--paginate", "--slurp")
            return pages
        number = int(path.split("/")[2])
        if path.endswith("/attempts/1"):
            return run(number, {3: "cancelled", 6: "success"}.get(number, "failure"))
        assert path.endswith("/jobs?per_page=100")
        assert number in (2, 3)
        return {
            "total_count": 3,
            "jobs": [
                {"name": "ci-required", "conclusion": "failure"},
                {"name": "local-browser", "conclusion": "failure"},
                {
                    "name": "local-browser-tests (local, 1)",
                    "html_url": "https://example.org/job",
                    "steps": [
                        {
                            "name": "Initialize containers",
                            "started_at": "2026-12-14T18:05:48Z",
                            "completed_at": "2026-12-14T18:22:43Z" if number == 3 else None,
                            "conclusion": "success",
                        },
                        {"name": "test", "conclusion": "failure" if number == 2 else "cancelled"},
                    ],
                    "conclusion": "failure" if number == 2 else "cancelled",
                },
            ],
        }

    monkeypatch.setattr(ci, "api", api)
    result = ci.report("2026-12-06", "2026-12-12")
    assert result["initial"] == {"success": 2, "failure": 3, "cancelled": 1}
    assert result["initial_success_rate"] == 2 / 5
    assert result["failure_to_success"] == result["cancelled_to_success"] == 1
    failure, cancelled = result["recoveries"]
    assert failure["first"].endswith("/2/attempts/1")
    assert failure["success"].endswith("/2/attempts/3")
    assert [i["attempt"] for i in failure["incidents"]] == [1, 2]
    assert failure["incidents"][0]["steps"] == ["test"]
    assert failure["incidents"][0]["job"] == "local-browser-tests (local, 1)"
    assert cancelled["initial"] == "cancelled"
    assert failure["incidents"][0]["container_setup_seconds"] is None
    assert cancelled["incidents"][0]["container_setup_seconds"] == 1015
    assert [i["result"] for i in cancelled["incidents"]] == ["cancelled"]


def test_missing_results(monkeypatch):
    page = {"total_count": 1, "workflow_runs": [run(1, "cancelled")]}
    monkeypatch.setattr(ci, "api", lambda *args: [page])
    assert ci.report("a", "b")["initial_success_rate"] is None
    page["total_count"] = 2
    with pytest.raises(ValueError):
        ci.report("a", "b")
