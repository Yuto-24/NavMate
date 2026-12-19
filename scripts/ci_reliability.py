import json
import os
import subprocess
from collections import Counter
from datetime import UTC, datetime, timedelta

GATE_STEPS = {
    "ci-required": "Require selected suites and report intentional skips",
    "account-sync": "Require every Account Sync suite",
    "local-browser": "Require every Local browser suite",
    "pytest": "Require every Python shard",
}
UNSUCCESSFUL = {"failure", "cancelled", "timed_out"}


def api(path, *options):
    endpoint = f"repos/{{owner}}/{{repo}}/{path}"
    return json.loads(subprocess.check_output(["gh", "api", *options, endpoint]))


def container_setup_seconds(steps):
    for step in steps:
        if (
            step["name"] == "Initialize containers"
            and step.get("started_at")
            and step.get("completed_at")
        ):
            start = datetime.fromisoformat(step["started_at"])
            return int((datetime.fromisoformat(step["completed_at"]) - start).total_seconds())
    return None


def report(start, end):
    path = f"actions/workflows/test.yml/runs?created={start}..{end}&per_page=100"
    pages = api(path, "--paginate", "--slurp")
    runs = {run["id"]: run for page in pages for run in page["workflow_runs"]}
    if len(runs) != pages[0]["total_count"]:
        raise ValueError((len(runs), pages[0]["total_count"]))
    initial = Counter()
    recovered = []
    for run_id, run in runs.items():
        result = run["conclusion"]
        attempt = run["run_attempt"]
        path = f"actions/runs/{run_id}/attempts"
        first_run = api(f"{path}/1") if attempt > 1 else run
        if (first_run["id"], first_run["head_sha"], first_run["run_attempt"]) != (
            run_id,
            run["head_sha"],
            1,
        ):
            raise ValueError(run_id)
        first = first_run["conclusion"]
        initial[first or "pending"] += 1
        if attempt == 1 or result != "success" or first not in {"failure", "cancelled"}:
            continue
        url = f"{run['html_url']}/attempts"
        incidents = []
        for index in range(1, attempt):
            jobs = api(f"{path}/{index}/jobs?per_page=100")
            if len(jobs["jobs"]) != jobs["total_count"]:
                raise ValueError(run_id)
            for job in jobs["jobs"]:
                if job["conclusion"] not in UNSUCCESSFUL:
                    continue
                steps = job.get("steps", [])
                failed_steps = [
                    step["name"] for step in steps if step["conclusion"] in UNSUCCESSFUL
                ]
                gate = GATE_STEPS.get(job["name"])
                if gate and failed_steps == [gate]:
                    continue
                incidents.append(
                    {
                        "attempt": index,
                        "job": job["name"],
                        "result": job["conclusion"],
                        "url": job["html_url"],
                        "container_setup_seconds": container_setup_seconds(steps),
                        "steps": failed_steps,
                    }
                )
        recovered.append(
            {
                "run": run["run_number"],
                "sha": run["head_sha"],
                "initial": first,
                "incidents": incidents,
                "first": f"{url}/1",
                "success": f"{url}/{attempt}",
            }
        )
    completed = initial["success"] + initial["failure"]
    return {
        "created_utc": [start, end],
        "runs": len(runs),
        "initial": initial,
        "initial_success_rate": initial["success"] / completed if completed else None,
        "failure_to_success": sum(r["initial"] == "failure" for r in recovered),
        "cancelled_to_success": sum(r["initial"] == "cancelled" for r in recovered),
        "recoveries": recovered,
    }


if __name__ == "__main__":
    today = datetime.now(UTC).date()
    sunday = today - timedelta(days=today.isoweekday() % 7)
    result = report(str(sunday - timedelta(days=7)), str(sunday - timedelta(days=1)))
    print(json.dumps(result, indent=2))
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(path, "a", encoding="utf-8") as out:
            items = result.pop("recoveries")
            print("```json", json.dumps(result, indent=2), "```", sep="\n", file=out)
            for item in items:
                print(
                    f"- {item['run']} [{item['initial']}]({item['first']})"
                    f" → [success]({item['success']})",
                    file=out,
                )
                for job in item["incidents"]:
                    seconds = job["container_setup_seconds"]
                    timing = f" (Initialize containers {seconds}s)" if seconds is not None else ""
                    print(
                        f"  - {job['attempt']} [{job['job']}]({job['url']})"
                        f" {job['result']}{timing}",
                        file=out,
                    )
