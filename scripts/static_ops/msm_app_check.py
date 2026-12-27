from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

try:
    from .source_ci import REPO, GitHub, successful
except ImportError:
    from source_ci import REPO, GitHub, successful

CONTRACT = "msm-aip-v1"
WORKFLOW = ".github/workflows/static-production.yml"


def app_digest(release: dict) -> str:
    app = {**release, "files": {path: record for path, record in release["files"].items()
                                if not path.startswith("weather/msm/")}}
    app.pop("msmAppCheck", None)
    return hashlib.sha256(json.dumps(app, sort_keys=True, allow_nan=False).encode()).hexdigest()


def verified(get, reference: dict, digest: str) -> bool:
    try:
        run_id, attempt = reference["run"], reference["attempt"]
        if (set(reference) != {"run", "attempt"}
                or any(type(n) is not int or n < 1 for n in (run_id, attempt))):
            return False
        endpoint = f"actions/runs/{run_id}"
        run = get(endpoint)
        if (not successful(run) or run["id"] != run_id or run["run_attempt"] != attempt
                or run["path"] != WORKFLOW or run["head_branch"] != "main"
                or run["head_repository"]["full_name"] != REPO
                or run["event"] not in ("schedule", "workflow_dispatch")):
            return False
        page = get(f"{endpoint}/attempts/{attempt}/jobs?per_page=100")
        jobs = [job for job in page["jobs"] if re.fullmatch(r"msm-detected/\d{14}", job["name"])]
        if (page["total_count"] != len(page["jobs"]) or len(jobs) != 1
                or not successful(jobs[0])):
            return False
        steps = {step["name"] for step in jobs[0]["steps"] if successful(step)}
        return {
            "Build and test candidate in isolation without provider credentials",
            "Validate candidate using independent tooling after Production Browser E2E",
            f"{CONTRACT}/{digest}",
            "Upload static files only (TAF Worker is independent)",
            "Verify canonical deployment and fresh catalog",
        } <= steps
    except Exception:
        return False


def prepare(path: Path, candidate: dict, canonical: dict, env: dict) -> None:
    digest = app_digest(candidate)
    reference = canonical.get("msmAppCheck")
    reuse = (digest == app_digest(canonical)
             and verified(GitHub(env.get("GH_TOKEN", "")), reference, digest))
    candidate["msmAppCheck"] = reference if reuse else {
        "run": int(env["GITHUB_RUN_ID"]), "attempt": int(env["GITHUB_RUN_ATTEMPT"]),
    }
    raw = (json.dumps(candidate, indent=2) + "\n").encode()
    path.write_bytes(raw)
    checksum = hashlib.sha256(raw).hexdigest()
    label = "msm-aip-reused" if reuse else CONTRACT
    with Path(env["GITHUB_OUTPUT"]).open("a") as output:
        print(f"check={label}/{digest}", file=output)
        print(f"release={checksum}", file=output)
        if reuse:
            print(f"verified={checksum}", file=output)
