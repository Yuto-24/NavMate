"""Prepare a pinned app release; publish only an explicitly reviewed plan.

No login or production rollback is performed. Only unattended releases may restore
their scheduler settings before the first upload attempt.
Provider command output is captured privately and never copied into reports.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]

from scripts.static_ops import (  # noqa: E402
    freshness,
    pages_target,
    probe_providers,
    release_review,
    release_timing,
)
from scripts.static_ops import publication_gate as gate  # noqa: E402
from scripts.static_ops.operations import (  # noqa: E402
    NoRedirect,
    instant,
    monitor,
    release,
    restore,
    static_request,
)
from scripts.static_ops.preflight_feed import ReuseWindowClosed, preflight_catalog  # noqa: E402
from scripts.static_ops.refresh_feed import PUBLICATION_GENERATION_HOURS  # noqa: E402
from scripts.static_ops.validate_feed import (  # noqa: E402
    try_reuse,
    validate_feed,
    validate_lifetime,
)

REPO = "Yuto-24/NavMate"
WORKFLOW = "static-production.yml"
APP_WORKFLOW = "static-app-release.yml"
VARIABLES = (
    *gate.CONFIGURATION,
    "CLOUDFLARE_ACCOUNT_ID",
    "STATIC_ORIGIN",
    "STATIC_APPROVED_SHA",
    "STATIC_AUTOMATION_ENABLED",
)
TAB_RECOVERY = "tab-recovery-writer-fence"
COMPATIBILITY = (
    "firebase/firestore.rules",
    "firebase/firestore.indexes.json",
    "data/schemas/project.schema.json",
)
# Owner-confirmed Analytics settings and saved payload: see the dated #266 evidence.
# Never learn this allowlist from a serving response. Any provider change needs review.
ROOT_ANALYTICS_INSERTIONS = (
    (
        b'<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/'
        b'v4bc70e2c01a94c73b74392e4234840661791215815920" '
        b'integrity="sha512-L0ha0OXavK/8okipN9F8BtP84dg9DUhPERbBXzwI6dgTA55d2+yweo3pn5CSFYs45/'
        b'r8md2+xvUPtTdvTNRfjA==" '
        b'data-cf-beacon=\'{"version":"2024.11.0","token":"95f71c67cb5a41d3ab040fe18f7bcaa4",'
        b'"r":1,"spa":2}\' crossorigin="anonymous"></script>\n'
    ),
    (
        b'<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/'
        b'vce701823e78c4301a35b7e07294d87301792088814092" '
        b'integrity="sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/'
        b'BikHawapSCaiD2XCmp+Bw==" '
        b'data-cf-beacon=\'{"version":"2024.11.0","token":"95f71c67cb5a41d3ab040fe18f7bcaa4",'
        b'"r":1,"spa":2}\' crossorigin="anonymous"></script>\n'
    ),
)
ROOT_HTML_END = b"</body>\n</html>\n"
SERVING_BYTE_LIMIT = 8 * 1024 * 1024
CONTROL_READ_DELAYS = (0, 1, 2, 4, 8)


class Blocked(Exception):
    """Fixed messages only; native API/command errors must not escape."""


class TransientObservation(Blocked):
    """A read failed without establishing a mismatch or a rejected write."""


def require(condition: object, message: str) -> None:
    if not condition:
        raise Blocked(message)


def public_configuration(variables: dict) -> dict:
    """Optional endpoints may be absent only when the canonical release agrees."""
    required = gate.REQUIRED_CONFIGURATION
    require(all(isinstance(variables.get(key), str) and variables[key].strip()
                for key in required), "Existing public configuration missing")
    for key in gate.OPTIONAL_CONFIGURATION:
        optional = variables.get(key, "")
        valid = (optional in ("", "1") if key in gate.NOTAM_CONFIGURATION
                 else isinstance(optional, str) and (not optional or optional.strip()))
        require(valid, "Invalid optional endpoint configuration")
    return {key: variables[key] for key in gate.CONFIGURATION if variables.get(key)}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fingerprint(value: object) -> str:
    return digest(json.dumps(value, sort_keys=True, separators=(",", ":")).encode())


def command(
    args: list[str],
    *,
    cwd: Path = ROOT,
    env: dict | None = None,
    input_text: str | None = None,
    timeout: int = 180,
) -> str:
    gh_read = args[:2] == ["gh", "api"] and args[4:6] == ["--method", "GET"]
    try:
        result = subprocess.run(
            args,
            cwd=cwd,
            env=env,
            input=input_text,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        if (gh_read and result.returncode
                and re.search(r"\(HTTP (?:429|5\d\d)\)", result.stderr)):
            raise TransientObservation("GitHub read temporarily unavailable")
        require(
            result.returncode == 0, "Command failed; inspect locally without exposing credentials"
        )
        return result.stdout
    except subprocess.TimeoutExpired:
        if gh_read:
            raise TransientObservation("GitHub read timed out") from None
        raise Blocked("Command unavailable or timed out") from None
    except OSError:
        raise Blocked("Command unavailable or timed out") from None


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, indent=2, sort_keys=True) + "\n").encode()


def write_json(path: Path, value: object) -> None:
    # Replace atomically; the release store must be private and outside the checkout.
    temporary = path.with_suffix(".tmp")
    with temporary.open("wb") as stream:
        os.chmod(temporary, 0o600)
        stream.write(json_bytes(value))
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def verify_root_response(response, expected: dict, destination: Path) -> None:
    """Retain raw HTML; admit only exact inventory or one pinned byte insertion."""
    raw = response.read(SERVING_BYTE_LIMIT + 1)
    with (destination / "serving-root.body").open("wb") as stream:
        os.chmod(stream.name, 0o600)
        stream.write(raw)
    raw_identity = {"bytes": len(raw), "sha256": digest(raw)}
    evidence = {
        "observed_at": datetime.now(UTC).isoformat(),
        "url": gate.ORIGIN + "/",
        "status": response.status,
        "content_type": response.headers.get("Content-Type"),
        "cache_control": response.headers.get("Cache-Control"),
        "etag_present": response.headers.get("ETag") is not None,
        "etag": response.headers.get("ETag"),
        "raw": raw_identity,
        "raw_complete": len(raw) <= SERVING_BYTE_LIMIT,
        "expected_inventory": expected,
        "match": None,
        "insertion_sha256": None,
        "compared": raw_identity,
        "result": "BLOCKED",
    }
    try:
        require(len(raw) <= SERVING_BYTE_LIMIT, "Canonical HTML exceeds byte budget")
        require(
            response.status == 200
            and "no-cache" in response.headers.get("Cache-Control", "")
            and response.headers.get_content_type() == "text/html",
            "Canonical serving/header verification failed",
        )
        compared = raw
        mode = "exact"
        if raw_identity != expected:
            # The two original spaces stay before the script; only script + LF is removed.
            matches = [
                insertion for insertion in ROOT_ANALYTICS_INSERTIONS
                if raw.endswith(b"  " + insertion + ROOT_HTML_END)
            ]
            require(
                len(matches) == 1
                and sum(raw.count(insertion) for insertion in ROOT_ANALYTICS_INSERTIONS) == 1,
                "Canonical HTML has no approved insertion at the pinned position",
            )
            insertion = matches[0]
            offset = len(raw) - len(ROOT_HTML_END) - len(insertion)
            compared = raw[:offset] + raw[offset + len(insertion):]
            mode = "approved-insertion"
            evidence["insertion_sha256"] = digest(insertion)
        evidence["compared"] = {"bytes": len(compared), "sha256": digest(compared)}
        require(
            evidence["compared"] == expected,
            "Canonical HTML/manifest content differs from fresh upload",
        )
        evidence["match"] = mode
        evidence["result"] = "OK"
    finally:
        write_json(destination / "serving-root.json", evidence)


class Journal:
    def __init__(self, path: Path, mode: str, sha: str):
        self.path = path
        self.value = {
            "mode": mode,
            "sha": sha,
            "status": "RUNNING",
            "stage": "preflight",
            "changes": {
                "automation": "UNCHANGED",
                "workflow": "UNCHANGED",
                "production": "UNCHANGED",
                "approved_sha": "UNCHANGED",
            },
            "events": [],
        }
        self.value["timings"] = []
        self._stage_started = time.monotonic()
        self.value["timings"].append({"phase": "preflight", "status": "RUNNING",
                                      "started_at": release_timing.stamp()})
        self._stage_row = self.value["timings"][-1]
        self.save()

    def save(self) -> None:
        write_json(self.path, self.value)

    def end_stage(self, success: bool, *, interrupted: bool = False) -> None:
        if self._stage_row["status"] != "RUNNING":
            return
        state = "INTERRUPTED" if interrupted else "OK" if success else "BLOCKED"
        self._stage_row.update(status=state,
                               finished_at=release_timing.stamp(),
                               seconds=round(time.monotonic() - self._stage_started, 3))

    def stage(self, name: str) -> None:
        require(name in release_timing.PHASES, "Unknown release stage")
        self.end_stage(True)
        self.value["stage"] = name
        self._stage_started = time.monotonic()
        self._stage_row = {"phase": name, "status": "RUNNING",
                           "started_at": release_timing.stamp()}
        self.value["timings"].append(self._stage_row)
        self.save()

    def measure(self, name: str):
        return release_timing.measure(self.value["timings"], self.save, name)

    def mutation(self, name: str, action) -> None:
        self.value["changes"][name] = "UNKNOWN"
        self.value["events"].append(
            {"action": name, "stage": self.value["stage"], "state": "ATTEMPTED"}
        )
        self.save()  # A timeout/interruption can occur after the remote mutation succeeded.
        action()
        self.value["changes"][name] = "CONFIRMED"
        self.value["events"][-1]["state"] = "CONFIRMED"
        self.save()

    def finish(self, success: bool, *, interrupted: bool = False) -> None:
        self.end_stage(success, interrupted=interrupted)
        self.value["status"] = "OK" if success else "BLOCKED"
        self.value["required_action"] = (
            ("Publish under stable-release policy" if self.value.get("authorization")
             else "Review plan; publication needs separate authorization")
            if success and self.value["mode"] == "prepare"
            else "None"
            if success
            else "Inspect recorded stage and remote state. Keep recurring publication paused after "
            "any pause/upload attempt where possible; a timed-out resume may already have "
            "taken effect. "
            "Verify canonical inventory and approved SHA before a "
            "separately authorized recovery/resume. No automatic rollback or unconditional "
            "restart after failure was attempted."
        )
        if not success and self.value.get("pause_recovery") == "RESTORED":
            self.value["required_action"] = (
                "Scheduler settings restored before any upload. "
                "Investigate the failure before replaying the release."
            )
        self.save()
        # Full journal (receipts, configuration, provider details) stays private.
        try:
            review = release_review.create(self.path.parent, self.value)
            review_path = self.path.parent / (self.value["mode"] + "-review.json")
            review_digest = release_review.save(review_path, review)
            require(not success or review["status"] == "OK", "Review evidence unavailable")
            print(json.dumps({"status": self.value["status"], "review_sha256": review_digest,
                              "plan_sha256": (review.get("evidence") or {}).get("plan_sha256")}))
        except Exception:
            self.value["status"] = "BLOCKED"
            self.save()
            raise Blocked("Review record could not be saved") from None


class Operator:
    def __init__(self, root: Path = ROOT, *, rules_transition: Path | None = None,
                 schema_transition: Path | None = None,
                 allow_notam_configuration_change: bool = False):
        self.root = root
        self.rules_transition = rules_transition
        self.schema_transition = schema_transition
        self.allow_notam_configuration_change = allow_notam_configuration_change
        self.schema_receipt: dict | None = None
        self.rules_receipt: dict | None = None
        self.env = dict(os.environ)
        self.wrangler = root / "services/taf-proxy/node_modules/.bin/wrangler"

    def measure(self, phase: str):
        journal = getattr(self, "journal", None)
        return journal.measure(phase) if journal is not None else nullcontext()

    def git(self, *args: str) -> str:
        return command(["git", *args], cwd=self.root).strip()

    def rules_source(self, sha: str) -> str:
        # Text-mode subprocess output normalizes CRLF; this transition pins exact UTF-8 bytes.
        try:
            result = subprocess.run(
                ["git", "show", f"{sha}:firebase/firestore.rules"],
                cwd=self.root,
                capture_output=True,
                timeout=180,
                check=False,
            )
            require(result.returncode == 0, "Pinned Rules source unavailable")
            return result.stdout.decode("utf-8")
        except (OSError, subprocess.TimeoutExpired, UnicodeDecodeError):
            raise Blocked("Pinned Rules source unavailable") from None

    def gh(self, endpoint: str, method: str = "GET", body: dict | None = None,
           *, timeout: int = 180):
        args = [
            "gh",
            "api",
            "--hostname",
            "github.com",
            "--method",
            method,
            ("repos/" + REPO + "/" + endpoint).rstrip("/"),
        ]
        if body is not None:
            args += ["--input", "-"]
        output = command(
            args,
            env={**self.env, "GH_PROMPT_DISABLED": "1"},
            input_text=json.dumps(body) if body is not None else None,
            timeout=timeout,
        )
        return json.loads(output) if output.strip() else None

    def variables(self) -> dict:
        # Only a complete inventory proves the optional migration setting is absent.
        # A failed individual GET (including 403/404) is not absence evidence.
        inventory, page, count = {}, 1, None
        while True:
            value = self.gh(f"actions/variables?per_page=100&page={page}")
            rows, total = value["variables"], value["total_count"]
            require(type(total) is int and total >= 0 and isinstance(rows, list)
                    and (count is None or count == total), "Repository inventory changed")
            count = total
            for row in rows:
                require(isinstance(row.get("name"), str) and isinstance(row.get("value"), str)
                        and row["name"] not in inventory, "Invalid repository variable")
                inventory[row["name"]] = row["value"]
            require(len(inventory) <= total, "Invalid repository inventory")
            if len(inventory) == total:
                break
            require(len(rows) == 100 and page < 40, "Incomplete repository inventory")
            page += 1
        require(all(name in inventory for name in VARIABLES
                    if name not in gate.OPTIONAL_CONFIGURATION), "Missing repository variable")
        result = {name: inventory.get(name, "") for name in VARIABLES}
        # Environment shadowing could make resumed feed builds use another SHA/config.
        for environment in ("static-production", "static-publication", "static-validation"):
            # Reject environment shadowing using a complete variable inventory.
            page, count, seen = 1, None, set()
            while True:
                value = self.gh(f"environments/{environment}/variables?per_page=100&page={page}")
                rows = value["variables"]
                total = value["total_count"]
                require(
                    type(total) is int
                    and total >= 0
                    and isinstance(rows, list)
                    and (count is None or count == total),
                    "Environment inventory changed",
                )
                count = total
                for row in rows:
                    require(row["name"] not in seen, "Duplicate environment variable")
                    seen.add(row["name"])
                    require(
                        row["name"] not in VARIABLES, "Environment shadows publication variables"
                    )
                require(len(seen) <= total, "Invalid environment inventory")
                if len(seen) == total:
                    break
                require(len(rows) == 100 and page < 40, "Incomplete environment inventory")
                page += 1
        return result

    def workflow(self) -> dict:
        return self.gh("actions/workflows/" + WORKFLOW)

    def idle(self) -> None:
        # Manual publication must also exclude the unattended app publisher.
        for workflow in (WORKFLOW, APP_WORKFLOW):
            self.workflow_idle(workflow)

    def workflow_idle(self, workflow: str) -> None:
        # A single unfiltered inventory cannot lose queued -> waiting transitions
        # between separate status queries. Scan every declared page without an
        # arbitrary historical ceiling; incomplete/changed history fails closed.
        page, count, seen = 1, None, set()
        while True:
            value = self.gh(f"actions/workflows/{workflow}/runs?per_page=100&page={page}")
            total, rows = value["total_count"], value["workflow_runs"]
            require(
                type(total) is int
                and total >= 0
                and isinstance(rows, list)
                and (count is None or count == total),
                "Workflow run inventory changed",
            )
            count = total
            for row in rows:
                require(row["id"] not in seen, "Duplicate workflow run")
                seen.add(row["id"])
                require(
                    row.get("status") == "completed", "Existing publication workflow is not idle"
                )
            require(len(seen) <= total, "Invalid workflow run inventory")
            if len(seen) == total:
                return
            require(len(rows) == 100, "Incomplete workflow run inventory")
            page += 1

    def observe_control(self, read):
        """Retry only transient reads; the caller still rejects mismatched state."""
        for delay in CONTROL_READ_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                return read()
            except (TransientObservation, json.JSONDecodeError):
                continue
        raise Blocked("Publication control state could not be read")

    def _read_control(self, endpoint: str, key: str):
        return self.workflow() if key == "state" else self.gh(endpoint)

    def _confirm_control(self, endpoint: str, key: str, expected: str, message: str) -> None:
        # Poll only the observation; do not repeat a write with an uncertain outcome.
        for delay in CONTROL_READ_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                observed = self._read_control(endpoint, key)
            except (TransientObservation, json.JSONDecodeError):
                continue
            if isinstance(observed, dict) and observed.get(key) == expected:
                return
        raise Blocked(message)

    def confirm_variables(self, expected: dict, previous: dict, message: str) -> None:
        # Only the complete known previous inventory can be delayed. An unrelated
        # configuration change must still stop publication at the first observation.
        for delay in CONTROL_READ_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                observed = self.variables()
            except (TransientObservation, json.JSONDecodeError):
                continue
            if observed == expected:
                return
            require(observed == previous, message)
        raise Blocked(message)

    def confirm_workflow(self, enabled: bool, message: str) -> None:
        self._confirm_control("actions/workflows/" + WORKFLOW, "state",
                              "active" if enabled else "disabled_manually", message)

    def set_variable(self, name: str, value: str) -> None:
        require(
            name in ("STATIC_AUTOMATION_ENABLED", "STATIC_APPROVED_SHA"),
            "Unapproved variable mutation",
        )
        endpoint = "actions/variables/" + name
        self.gh(endpoint, "PATCH", {"name": name, "value": value})
        self._confirm_control(
            endpoint, "value", value, "Repository variable update could not be confirmed",
        )

    def set_workflow(self, enabled: bool) -> None:
        endpoint = "actions/workflows/" + WORKFLOW
        self.gh(endpoint + ("/enable" if enabled else "/disable"), "PUT")
        self.confirm_workflow(enabled, "Workflow state change could not be confirmed")

    def target(self, variables: dict) -> dict:
        # A new client restarts the full observation; never reuse partial inventory.
        for attempt in range(2):
            try:
                return self._target(variables)
            except probe_providers.RequestDeadlineExceeded:
                if attempt:
                    raise Blocked("Pages inventory request budget exhausted") from None
                time.sleep(CONTROL_READ_DELAYS[1])
            except probe_providers.ProbeError as error:
                # Only this locally defined classification may reach Actions logs.
                # Never forward provider exceptions, paths, headers or response bodies.
                if str(error) == "request_budget_exhausted":
                    raise Blocked("Pages inventory request budget exhausted") from None
                raise Blocked("Pages target observation failed") from None
        raise AssertionError("unreachable Pages read retry")

    def _target(self, variables: dict) -> dict:
        env = {**self.env, "STATIC_CLOUDFLARE_READ_TOKEN": self.env["CLOUDFLARE_API_TOKEN"]}
        client = probe_providers.Client(env)
        path = f"/client/v4/accounts/{variables['CLOUDFLARE_ACCOUNT_ID']}/pages/projects/navmate"
        project = pages_target.read_project(client, path)
        gate.verify_project(project)
        # Wrangler uploads also support Git-linked projects with automatic deploys disabled.
        # Missing/unknown controls cannot establish that Git builds will stay paused.
        source = project.get("source")
        config = source.get("config") if isinstance(source, dict) else None
        require(
            "source" in project
            and (
                source is None
                or (
                    isinstance(source, dict)
                    and source.get("type") == "github"
                    and isinstance(config, dict)
                    and config.get("production_deployments_enabled") is False
                    and config.get("preview_deployment_setting") == "none"
                )
            ),
            "Pages automatic Git deployments are enabled or unknown",
        )
        observation = pages_target.inspect(
            client, variables["CLOUDFLARE_ACCOUNT_ID"], expected_project=project,
            plan_requests=True,
        )
        require(
            all(
                observation.get(name) is True
                for name in (
                    "project_matches",
                    "branch_matches",
                    "domain_matches",
                    "pagination_complete",
                    "project_unchanged",
                    "production_in_inventory",
                )
            ),
            "Pages target unknown or changed",
        )
        require(observation.get("in_flight_present") is False, "Pages deployment may be in flight")
        production = observation.get("production") or {}
        require(
            production.get("state") == "success"
            and production.get("stage") == "deploy"
            and production.get("branch_matches") is True
            and production.get("environment") == "production"
            and production.get("uses_functions") is False,
            "Canonical Pages deployment is unsafe",
        )
        return {
            "id": production["id"],
            "commit": production["commit"],
            "project_digest": fingerprint(
                {
                    key: project.get(key)
                    for key in (
                        "id",
                        "name",
                        "production_branch",
                        "domains",
                        "source",
                        "deployment_configs",
                    )
                }
            ),
        }

    def rules_get(self, path: str) -> dict:
        require(
            re.fullmatch(
                r"projects/[a-z][a-z0-9-]{4,62}/(?:releases/cloud\.firestore|"
                r"rulesets/[A-Za-z0-9-]{1,128})",
                path,
            ),
            "Invalid Rules resource scope",
        )
        token = self.env.get("STATIC_GOOGLE_ACCESS_TOKEN")
        require(token, "Existing Google Rules read authentication unavailable")
        headers = {"Authorization": "Bearer " + token, "Cache-Control": "no-cache"}
        quota_project = self.env.get("STATIC_GOOGLE_QUOTA_PROJECT")
        if quota_project:
            require(
                quota_project == path.split("/")[1],
                "Rules quota project must match the target project",
            )
            headers["x-goog-user-project"] = quota_project
        request = Request("https://firebaserules.googleapis.com/v1/" + path, headers=headers)
        with build_opener(NoRedirect).open(request, timeout=30) as response:
            raw = response.read(8 * 1024 * 1024 + 1)
        require(len(raw) <= 8 * 1024 * 1024, "Rules response too large")
        return json.loads(raw)

    def transition(self, sha: str, current: str, project: str) -> dict | None:
        """Read operator-reviewed compatibility evidence; hashes bind, not prove, it.

        Re-read on every gate so edits, replacement paths and withdrawn evidence
        invalidate the prepared snapshot. No version or historical SHA is privileged.
        """
        if self.rules_transition is None:
            return None
        path = self.rules_transition.resolve()
        try:
            raw = path.read_bytes()
            require(len(raw) <= 1024 * 1024, "Rules transition record too large")
            record = json.loads(raw)
        except (OSError, ValueError):
            raise Blocked("Rules transition record unavailable or invalid") from None
        require(isinstance(record, dict), "Invalid Rules transition record")
        require(
            type(record.get("schema_version")) is int and record["schema_version"] == 1
            and record.get("sha") == sha
            and record.get("current_sha") == current
            and record.get("project") == project,
            "Rules transition target/current SHA or project mismatch",
        )
        require(
            record.get("recovery") == "forward-fix; no automatic old Rules rollback",
            "Rules transition recovery must preserve forward-fix",
        )
        for key in ("before_sha256", "after_sha256"):
            require(
                isinstance(record.get(key), str)
                and re.fullmatch(r"[0-9a-f]{64}", record[key]),
                "Invalid Rules transition source hash",
            )
        require(
            record["before_sha256"] != record["after_sha256"],
            "Same Rules update needs no transition record",
        )
        # These entries are reviewed attestations, not an inference from Rules hashes.
        # The referenced files contain test results, reused evidence and delta review.
        checks = record.get("compatibility", {})
        require(isinstance(checks, dict), "Invalid application compatibility records")
        evidence = {}
        for role, commit in (("current", current), ("candidate", sha)):
            check = checks.get(role, {})
            require(isinstance(check, dict), "Invalid application compatibility record")
            require(
                check.get("sha") == commit
                and check.get("project") == project
                and check.get("rules_sha256") == record["after_sha256"]
                and check.get("result") == "PASS"
                and all(isinstance(check.get(key), str) and check[key].strip()
                        for key in ("reviewed_by", "summary")),
                "Reviewed current/candidate application compatibility required",
            )
            reference = check.get("record", {})
            require(isinstance(reference, dict), "Invalid compatibility evidence reference")
            require(
                isinstance(reference.get("path"), str) and reference["path"].strip()
                and isinstance(reference.get("sha256"), str)
                and re.fullmatch(r"[0-9a-f]{64}", reference["sha256"]),
                "Compatibility evidence file and SHA-256 required",
            )
            source = (path.parent / reference["path"]).resolve()
            try:
                content = source.read_bytes()
            except OSError:
                raise Blocked("Compatibility evidence unavailable") from None
            require(
                0 < len(content) <= 8 * 1024 * 1024
                and content.strip()
                and digest(content) == reference["sha256"],
                "Compatibility evidence missing or hash mismatch",
            )
            evidence[role] = {"path": str(source), "sha256": digest(content)}
        require(
            digest(self.rules_source(current).encode("utf-8")) == record["before_sha256"]
            and digest(self.rules_source(sha).encode("utf-8")) == record["after_sha256"],
            "Pinned before/after Rules source hash mismatch",
        )
        return {"path": str(path), "sha256": digest(raw), "record": record, "evidence": evidence}

    def schema_shape(self, sha: str, current: str, kind: str) -> None:
        """Recognize an existing migration contract; this is not evidence or approval."""
        require(kind in ("reference-snapshot-writer-fence", "forecast-model-selection",
                         "aip-reference-source-writer-fence", TAB_RECOVERY),
                "Unsupported schema contract")
        forecast = kind == "forecast-model-selection"
        aip = kind == "aip-reference-source-writer-fence"
        schema = "data/schemas/project.schema.json"
        writer = "web/src/localProjectRepository.ts"
        try:
            before = json.loads(self.git("show", f"{current}:{schema}"))
            after = json.loads(self.git("show", f"{sha}:{schema}"))
            if kind == TAB_RECOVERY:
                from scripts.static_ops import release_preflight

                require(self.rules_transition is None
                        and all(self.source_digest(current, name) == self.source_digest(sha, name)
                                for name in COMPATIBILITY[:2])
                        and release_preflight.database_version(self, current) == 3
                        and release_preflight.database_version(self, sha) == 4
                        and release_preflight.declared(self, sha, current),
                        "Tab recovery requires the declared DB3 to DB4 transition")
                addition = after["properties"].pop("eoc_one_minute")
                require(fingerprint(addition) == fingerprint({
                            "type": "boolean", "default": True, "title": "Eoc One Minute"})
                        and fingerprint(before) == fingerprint(after),
                        "Only the optional EOC setting is supported with tab recovery")
                return
            if forecast:
                version = {"const": 4, "default": 4, "title": "Schema Version", "type": "integer"}
                require(fingerprint(before["properties"]["schema_version"]) == fingerprint(version)
                        and fingerprint(after["properties"]["schema_version"])
                        == fingerprint({**version, "const": 5, "default": 5}),
                        "Only Project schema 4 to 5 is supported")
                after["properties"]["schema_version"] = version
                addition = after["properties"].pop("selected_forecast_model")
                require(fingerprint(addition) == fingerprint({
                            "anyOf": [{"enum": ["MSM", "GSM"], "type": "string"},
                                      {"type": "null"}], "default": None,
                            "title": "Selected Forecast Model"})
                        and fingerprint(before) == fingerprint(after),
                        "Only the reviewed optional forecast model is supported")
            elif aip:
                definitions = after["$defs"]
                addition = definitions.pop("AipReferencePointSource")
                expected = {
                    "additionalProperties": False,
                    "properties": {
                        "airport_designators": {"pattern": "^[A-Z]{4}( / [A-Z]{4})*$",
                                                "title": "Airport Designators", "type": "string"},
                        "dataset_id": {"maxLength": 100, "minLength": 1,
                                       "title": "Dataset Id", "type": "string"},
                        "effective_date": {"format": "date", "title": "Effective Date",
                                           "type": "string"},
                        "filename": {"maxLength": 100, "title": "Filename", "type": "string"},
                        "format": {"const": "AIP_SHAPEFILE", "title": "Format", "type": "string"},
                        "layer_id": {"const": "Visual_REP", "title": "Layer Id", "type": "string"},
                        "record_index": {"minimum": 0, "title": "Record Index", "type": "integer"},
                        "sha256": {"pattern": "^[0-9a-f]{64}$",
                                   "title": "Sha256", "type": "string"},
                        "url": {"maxLength": 500, "title": "Url", "type": "string"},
                    },
                    "required": ["format", "url", "filename", "sha256", "dataset_id", "layer_id",
                                 "record_index", "effective_date", "airport_designators"],
                    "title": "AipReferencePointSource", "type": "object",
                }
                snapshot = definitions["ReferencePointSnapshot"]
                old_description = (
                    "Selection-time reference data, never refreshed implicitly from a master.")
                require(before["$defs"]["ReferencePointSnapshot"]["description"] == old_description
                        and snapshot["description"] == (
                            "Selection-time evidence; legacy conversion occurs "
                            "only during explicit open."),
                        "Only the reviewed reference snapshot description is supported")
                snapshot["description"] = old_description
                source_property = snapshot["properties"]
                require(fingerprint(addition) == fingerprint(expected)
                        and source_property["source"] == {
                            "anyOf": [{"$ref": "#/$defs/ReferencePointSource"},
                                      {"$ref": "#/$defs/AipReferencePointSource"}],
                            "title": "Source"},
                        "Only the reviewed AIP reference source is supported")
                source_property["source"] = {"$ref": "#/$defs/ReferencePointSource"}
                require(fingerprint(before) == fingerprint(after),
                        "Only the reviewed AIP source union is supported")
            else:
                definitions = after["$defs"]
                require(isinstance(definitions.pop("ReferencePointSnapshot"), dict)
                        and isinstance(definitions.pop("ReferencePointSource"), dict),
                        "Reference snapshot definitions required")
                addition = definitions["RouteNode"]["properties"].pop("reference_snapshot")
                require(addition == {"anyOf": [{"$ref": "#/$defs/ReferencePointSnapshot"},
                                              {"type": "null"}], "default": None}
                        and before == after,
                        "Only the reviewed optional reference snapshot is supported")
        except (KeyError, TypeError, ValueError):
            raise Blocked("Unsupported Project schema transition") from None
        source = self.git("show", f"{sha}:{writer}")
        previous = self.git("show", f"{current}:{writer}")
        # Presence is a prerequisite, NOT proof of safety. Reviewed browser/SDK
        # evidence below must cover the complete pinned candidate, including races.
        if forecast:
            require(self.rules_transition is None
                    and all(self.source_digest(current, name) == self.source_digest(sha, name)
                            for name in COMPATIBILITY[:2]),
                    "Forecast transition requires reviewed Latest policy "
                    "and identical Rules/indexes")
            require(all("export const LOCAL_DATABASE_VERSION = 2;" in text
                        and ", LOCAL_DATABASE_VERSION)" in text for text in (previous, source)),
                    "Forecast transition requires existing database version 2 on both clients")
        elif aip:
            require(self.rules_transition is None
                    and all(self.source_digest(current, name) == self.source_digest(sha, name)
                            for name in COMPATIBILITY[:2]),
                    "AIP transition requires identical Rules/indexes")
            require("export const LOCAL_DATABASE_VERSION = 2;" in previous
                    and "export const LOCAL_DATABASE_VERSION = 3;" in source
                    and all(", LOCAL_DATABASE_VERSION)" in text for text in (previous, source)),
                    "Candidate must contain the version-2 to version-3 writer fence")
        else:
            require(
                ", 1)" in previous
                and "export const LOCAL_DATABASE_VERSION = 2;" in source
                and ", LOCAL_DATABASE_VERSION)" in source,
                "Candidate must contain the version-1 to version-2 writer fence",
            )

    def reviewed_schema(self, sha: str, current: str, variables: dict) -> dict | None:
        """Reviewed, narrowly defined manual transitions; never an automatic override."""
        if self.schema_transition is None:
            return None
        path = self.schema_transition.resolve()
        try:
            raw = path.read_bytes()
            require(0 < len(raw) <= 1024 * 1024, "Schema transition record too large")
            record = json.loads(raw)
        except (OSError, ValueError):
            raise Blocked("Schema transition record unavailable or invalid") from None
        require(isinstance(record, dict), "Invalid schema transition record")
        forecast = record.get("kind") == "forecast-model-selection"
        aip = record.get("kind") == "aip-reference-source-writer-fence"
        tabs = record.get("kind") == TAB_RECOVERY
        require(
            type(record.get("schema_version")) is int and record["schema_version"] == 1
            and record.get("kind") in (
                "reference-snapshot-writer-fence", "forecast-model-selection",
                "aip-reference-source-writer-fence", TAB_RECOVERY)
            and record.get("sha") == sha and record.get("current_sha") == current
            and record.get("tooling_sha") == self.git("rev-parse", "HEAD")
            and record.get("project") == variables["VITE_FIREBASE_PROJECT_ID"]
            and record.get("origin") == gate.ORIGIN
            and record.get("configuration_digest") == fingerprint(public_configuration(variables))
            and record.get("direction") == "old-to-new"
            and record.get("recovery") == "forward-fix; preserve Project data"
            and type(record.get("database_version")) is int
            and record["database_version"] == (4 if tabs else 3 if aip else 2),
            "Schema transition identity, configuration or one-way recovery mismatch",
        )
        schema = "data/schemas/project.schema.json"
        writer = "web/src/localProjectRepository.ts"
        require(
            record.get("before_blob") == self.source_digest(current, schema)
            and record.get("after_blob") == self.source_digest(sha, schema)
            and record["before_blob"] != record["after_blob"]
            and record.get("writer_blob") == self.source_digest(sha, writer),
            "Schema transition source identity mismatch",
        )
        if forecast:
            require(record.get("latest_policy") == "replace-own-device-latest-on-open",
                    "Forecast transition requires reviewed Latest policy")
        self.schema_shape(sha, current, record["kind"])
        checks = record.get("checks")
        require(isinstance(checks, dict), "Schema compatibility evidence required")
        evidence = {}
        roles = ("old_to_new", "old_writer_coexistence" if forecast else "old_writer_fenced",
                 "storage_sync_roundtrip")
        for role in roles:
            check = checks.get(role)
            require(isinstance(check, dict) and check.get("result") == "PASS"
                    and all(isinstance(check.get(key), str) and check[key].strip()
                            for key in ("reviewed_by", "summary")),
                    "Reviewed one-way read, writer and browser/SDK evidence required")
            reference = check.get("record")
            require(isinstance(reference, dict)
                    and isinstance(reference.get("path"), str) and reference["path"].strip()
                    and isinstance(reference.get("sha256"), str)
                    and re.fullmatch(r"[0-9a-f]{64}", reference["sha256"]),
                    "Schema evidence file and SHA-256 required")
            source_path = (path.parent / reference["path"]).resolve()
            try:
                content = source_path.read_bytes()
            except OSError:
                raise Blocked("Schema compatibility evidence unavailable") from None
            require(0 < len(content) <= 8 * 1024 * 1024 and content.strip()
                    and digest(content) == reference["sha256"],
                    "Schema compatibility evidence changed or missing")
            if forecast or aip or tabs:
                # A hash alone cannot prevent retargeting an old report to another
                # app/tooling/configuration. The reviewer pins these inside each report.
                try:
                    report = json.loads(content)
                except ValueError:
                    raise Blocked("Schema compatibility report must be JSON") from None
                identity = {key: value for key, value in record.items() if key != "checks"}
                require(isinstance(report, dict)
                        and fingerprint(report.get("identity")) == fingerprint(identity)
                        and report.get("check") == role
                        and all(report.get(key) == check[key]
                                for key in ("result", "reviewed_by", "summary")),
                        "Schema compatibility report identity or review mismatch")
            evidence[role] = {"path": str(source_path), "sha256": digest(content)}
        return {"path": str(path), "sha256": digest(raw), "record": record, "evidence": evidence}

    def compatibility(self, sha: str, current: str, variables: dict) -> str:
        from scripts.static_ops import release_preflight

        transition = self.transition(sha, current, variables["VITE_FIREBASE_PROJECT_ID"])
        schema_transition = self.reviewed_schema(sha, current, variables)

        schema = release_preflight.SCHEMA
        if (self.source_digest(sha, schema) != self.source_digest(current, schema)
                and not transition and release_preflight.declared(self, sha, current)):
            route = release_preflight.classify(self, sha, current)
            if schema_transition:
                require(schema_transition["record"]["kind"] == TAB_RECOVERY
                        and route["route"] == "MANUAL_LOCAL" and route["kind"] == TAB_RECOVERY,
                        "Conversion declaration conflicts with reviewed migration")
            else:
                require(route["route"] == "AUTOMATIC", route["reason"])
                schema_transition = {"kind": route["kind"], "current_sha": current}
            schema_transition["source_ci"] = route["evidence"]
        self.schema_receipt = schema_transition
        for path in COMPATIBILITY:
            if transition and path == "firebase/firestore.rules":
                continue  # Both exact sources were checked above; other contracts remain identical.
            if schema_transition and path == "data/schemas/project.schema.json":
                continue  # Exact sources and reviewed one-way evidence were checked above.
            require(
                self.source_digest(sha, path) == self.source_digest(current, path),
                "Rules/indexes/Project schema changed; separately reviewed migration required",
            )
        project = variables["VITE_FIREBASE_PROJECT_ID"]
        prefix = "projects/" + project
        live = self.rules_get(prefix + "/releases/cloud.firestore")
        name = live["rulesetName"]
        require(name.startswith(prefix + "/rulesets/"), "Ruleset belongs to another project")
        ruleset = self.rules_get(name)
        files = ruleset["source"]["files"]
        require(
            len(files) == 1
            and digest(files[0]["content"].encode("utf-8"))
            == self.source_digest(sha, "firebase/firestore.rules"),
            "Deployed Firestore Rules differ; no automatic Rules deploy",
        )
        if transition:
            require(
                files[0].get("name") == "firebase/firestore.rules"
                and digest(files[0]["content"].encode("utf-8"))
                == transition["record"]["after_sha256"],
                "Pinned candidate Rules must already be deployed; no automatic Rules deploy",
            )
        require(
            self.rules_get(prefix + "/releases/cloud.firestore") == live,
            "Deployed Rules changed during read",
        )
        self.rules_receipt = {
            "release": live,
            "source_sha256": digest(files[0]["content"].encode("utf-8")),
            "transition": transition,
            "deployment": "external; this script only reads Rules",
        }
        receipt = {"release": live, "content": files[0]["content"].strip()}
        if transition:
            receipt["transition"] = transition
        if schema_transition:
            receipt["schema_transition"] = schema_transition
        return fingerprint(receipt)

    def source_digest(self, sha: str, path: str) -> str:
        """Compare source bytes, including whitespace and line endings."""
        if path == "firebase/firestore.rules":
            return digest(self.rules_source(sha).encode("utf-8"))
        raw = self.git("rev-parse", f"{sha}:{path}")
        require(re.fullmatch(r"[0-9a-f]{40}", raw), "Compatibility source unavailable")
        return raw  # Git blob identity includes the exact bytes.

    def source_branch(self, sha: str) -> str:
        from scripts.release_content import version_tuple

        major = version_tuple(self.git("show", f"{sha}:VERSION"))[0]
        require(major in (1, 2), "Unsupported release line")
        if major == 1:
            return "release/1.x"
        # A maintenance release may exclude unreleased changes on main. Only
        # these two approved v2 branches are eligible; a feature branch is not.
        # Fetch failure propagates rather than being mistaken for non-ancestry.
        self.git("fetch", "origin", "+refs/heads/main:refs/remotes/origin/main")
        main = "refs/remotes/origin/main"
        contained = self.git("for-each-ref", "--format=%(refname)", f"--contains={sha}", main)
        require(contained in ("", main), "Unexpected source branch result")
        # Callers freshly fetch this exact branch and enforce ancestry again.
        return "main" if contained == main else "release/2.x"

    def snapshot(self, sha: str, current: str, *, paused: bool = False) -> dict:
        require(
            re.fullmatch(r"[0-9a-f]{40}", sha) and re.fullmatch(r"[0-9a-f]{40}", current),
            "Explicit full target and current SHAs required",
        )
        require(
            not self.git("status", "--porcelain", "--untracked-files=all"),
            "Tooling checkout must be clean",
        )
        require(
            self.git("remote", "get-url", "origin")
            in ("https://github.com/" + REPO, "https://github.com/" + REPO + ".git",
                "git@github.com:" + REPO + ".git"),
            "Unexpected repository remote",
        )
        branch = self.source_branch(sha)
        self.git("fetch", "origin", f"+refs/heads/{branch}:refs/remotes/origin/{branch}")
        require(
            self.git("rev-parse", sha + "^{commit}") == sha, "Target is not the requested commit"
        )
        self.git("merge-base", "--is-ancestor", sha, "origin/" + branch)
        variables = self.variables()
        repo = self.gh("")
        require(
            repo.get("private") is False and repo.get("full_name") == REPO,
            "Expected public repository",
        )
        require(
            variables["STATIC_ORIGIN"] == gate.ORIGIN
            and re.fullmatch(r"[0-9a-f]{32}", variables["CLOUDFLARE_ACCOUNT_ID"])
            and variables["STATIC_APPROVED_SHA"] == current,
            "Origin/account/current approved SHA mismatch",
        )
        require(
            variables["STATIC_AUTOMATION_ENABLED"] in ("true", "false"), "Unknown automation state"
        )
        if (self.rules_transition is not None or self.schema_transition is not None
                or self.allow_notam_configuration_change):
            require(
                variables["STATIC_AUTOMATION_ENABLED"] == "false",
                "Pause recurring publication before the reviewed contract transition",
            )
        require(
            self.env.get("CLOUDFLARE_API_TOKEN"), "Existing Pages upload authentication unavailable"
        )
        config = public_configuration(variables)
        canonical = release(gate.ORIGIN, current)
        before = canonical.get("configuration")
        notam_transition = None
        if self.allow_notam_configuration_change:
            keys = gate.NOTAM_CONFIGURATION
            require(isinstance(before, dict)
                    and {k: v for k, v in before.items() if k not in keys}
                    == {k: v for k, v in config.items() if k not in keys},
                    "Only NOTAM public configuration may change")
            notam_transition = {
                "before": {k: before[k] for k in keys if k in before},
                "after": {k: config[k] for k in keys if k in config},
            }
            require(release_review.valid_notam_transition(notam_transition),
                    "Expected an actual change between valid NOTAM configurations")
        else:
            require(before == config, "Canonical public configuration changed")
        workflow = self.workflow()
        require(
            workflow.get("state") == ("disabled_manually" if paused else "active"),
            "Unexpected workflow state",
        )
        if paused:
            require(
                variables["STATIC_AUTOMATION_ENABLED"] == "false",
                "Recurring publication not paused",
            )
        self.idle()
        target = self.target(variables)
        require(target["commit"] == current, "Pages/canonical approved source mismatch")
        rules = self.compatibility(sha, current, variables)
        return {
            "variables": variables,
            "target": target,
            "rules_digest": rules,
            "rules_receipt": self.rules_receipt,
            "schema_receipt": self.schema_receipt,
            "tooling_sha": self.git("rev-parse", "HEAD"),
            "version": self.git("show", f"{sha}:VERSION"),
            **({"notam_configuration_transition": notam_transition} if notam_transition else {}),
        }

    def build(self, sha: str, snapshot: dict, destination: Path) -> dict:
        destination.mkdir(mode=0o700)
        app, feed = destination / "app", destination / "feed"
        command(["git", "clone", "--no-hardlinks", "--no-checkout", str(self.root), str(app)])
        command(["git", "checkout", "--detach", sha], cwd=app)
        gate.static_sources(app)
        with self.measure("msm-restore"):
            restore(gate.ORIGIN, feed, datetime.now(UTC), include_wx=True)
            report = try_reuse(feed, app, datetime.now(UTC))
        if report is None:
            with self.measure("msm-acquisition"):
                report = json.loads(
                    command(
                        [
                            sys.executable,
                            str(self.root / "scripts/prepare_msm_feed.py"),
                            "--output",
                            str(feed),
                            "--cache",
                            str(destination / "cache"),
                            "--hours",
                            str(PUBLICATION_GENERATION_HOURS),
                            "--full-run",
                            *([] if (app / "src/autonavlog/weather/msm_regions.py").is_file()
                              else ["--legacy-msm"]),
                        ],
                        timeout=1800,
                    )
                )
            validate_feed(feed, report, datetime.now(UTC))
        write_json(destination / "feed-report.json", report)
        image = "autonavlog-static-release:" + snapshot["tooling_sha"]
        with self.measure("container-image"):
            command(
                ["docker", "build", "-f", "scripts/static_ops/Dockerfile.build", "-t", image, "."],
                cwd=self.root,
                timeout=1800,
            )
        config = public_configuration(snapshot["variables"])
        metrics = destination / "metrics"
        metrics.mkdir(mode=0o700)
        evidence = self.source_evidence(snapshot)
        write_json(destination / "source-ci-web.json", evidence)
        args = [
            "docker",
            "run",
            "--rm",
            "-i",
            "--mount",
            f"type=bind,source={app},target=/app",
            "--mount",
            f"type=bind,source={feed},target=/feed,readonly",
            "--mount",
            f"type=bind,source={metrics},target=/release-metrics",
            "--mount",
            f"type=bind,source={self.root / 'scripts/static_ops/release_timing.py'},"
            "target=/release_timing.py,readonly",
            "--mount",
            f"type=bind,source={self.root / 'web/scripts/source-ci-inventory.mjs'},"
            "target=/source-ci-inventory.mjs,readonly",
            "--mount",
            f"type=bind,source={destination / 'source-ci-web.json'},"
            "target=/source-ci-web.json,readonly",
        ]
        for name in gate.CONFIGURATION:
            args += ["--env", f"{name}={config.get(name, '')}"]
        args += [
            "--env",
            "AUTONAVLOG_MSM_FEED=/feed",
            "--env",
            "AUTONAVLOG_REFERENCE_PYTHON=python3",
            "--env",
            f"ARTIFACT_UID={os.getuid()}",
            "--env",
            f"ARTIFACT_GID={os.getgid()}",
            image,
            "sh",
            "-eu",
            "-s",
        ]
        # Allowlist the host environment passed to Docker; credentials are never inherited.
        build_env = {
            key: self.env[key] for key in ("PATH", "HOME", "DOCKER_HOST") if key in self.env
        }
        try:
            command(
                args,
                env=build_env,
                input_text=(self.root / "scripts/static_ops/build_app_release.sh").read_text(),
                timeout=2700,
            )
        finally:
            # Metrics are advisory container input, never a public raw-file upload.
            path = metrics / "build.json"
            journal = getattr(self, "journal", None)
            if journal is not None and path.is_file():
                require(not path.is_symlink() and path.stat().st_size <= 65536,
                        "Invalid build timing file")
                journal.value["timings"].extend(release_timing.bounded(json.loads(path.read_text())))
                journal.save()
        expected = {"commit": sha, "configuration": config}
        candidate = self.seal_build(app, expected)
        require(candidate["version"] == snapshot["version"], "Candidate version mismatch")
        gate.upload_context(app, destination / "upload", expected)
        self.validate_build(destination, sha, snapshot)
        return candidate

    def source_evidence(self, snapshot: dict) -> dict | None:
        # Explicitly approved manual publication keeps its existing local checks.
        return None

    def seal_build(self, app: Path, expected: dict) -> dict:
        # Validate the untrusted tree before any host-side write (including symlinks).
        gate.artifact(app, expected)
        freshness.write(app / "web/dist-static")
        return gate.artifact(app, expected)

    def validate_build(self, destination: Path, sha: str, snapshot: dict) -> dict:
        stage = destination / "upload"
        gate.verify_context(stage)
        candidate = json.loads((stage / "dist-static/release.json").read_text())
        require(
            candidate["commit"] == sha
            and candidate["version"] == snapshot["version"]
            and candidate["configuration"]
            == public_configuration(snapshot["variables"]),
            "Reviewed candidate SHA/version/configuration changed",
        )
        report = json.loads((destination / "feed-report.json").read_text())
        validate_feed(stage / "dist-static/weather/msm", report, datetime.now(UTC),
                      reused="reused_catalog_sha256" in report)
        command(
            ["node", str(self.root / "web/scripts/check-static.mjs"), str(stage / "dist-static")]
        )
        return candidate

    def newer_weather_run(self, destination: Path) -> str | None:
        # The same upstream discovery gate used by the original fresh build.
        # An incomplete/unavailable newer Run is not proof of a reusable feed.
        raw = (destination / "upload/dist-static/weather/msm/catalog.json").read_bytes()
        result = preflight_catalog(raw, datetime.now(UTC))
        require(result["status"] in ("NO_NEW_RUN", "NEW_RUN"), "Unexpected MSM discovery result")
        return result["upstream_run"] if result["status"] == "NEW_RUN" else None

    def prepare_upload(self, destination: Path, sha: str, snapshot: dict) -> dict:
        self.validate_build(destination, sha, snapshot)
        # Locked trusted CLI installation; never candidate node_modules or Wrangler config.
        with self.measure("upload-dependencies"):
            command(["npm", "--prefix", "services/taf-proxy", "ci", "--ignore-scripts"],
                    cwd=self.root)
        env = {
            key: self.env[key]
            for key in ("PATH", "HOME", "CLOUDFLARE_API_TOKEN")
            if key in self.env
        }
        env.update(CI="true", WRANGLER_WRITE_LOGS="false", WRANGLER_SEND_METRICS="false")
        env["CLOUDFLARE_ACCOUNT_ID"] = snapshot["variables"]["CLOUDFLARE_ACCOUNT_ID"]
        unchanged(
            snapshot,
            self.snapshot(sha, snapshot["variables"]["STATIC_APPROVED_SHA"], paused=True),
            deployment=True,
        )
        self.validate_build(destination, sha, snapshot)
        return env

    def upload(self, destination: Path, sha: str, env: dict) -> None:
        # Only this command can change remote production; all prechecks are complete.
        command(
            [
                str(self.wrangler),
                "pages",
                "deploy",
                "dist-static",
                "--project-name",
                "navmate",
                "--branch",
                "main",
                "--commit-hash",
                sha,
            ],
            cwd=destination / "upload",
            env=env,
            timeout=600,
        )

    def verify(self, destination: Path, sha: str, snapshot: dict) -> None:
        env = {**self.env, "STATIC_ORIGIN": gate.ORIGIN, "EXPECTED_SOURCE": sha}
        command(
            [
                sys.executable,
                str(self.root / "scripts/static_ops/wait_for_candidate.py"),
                str(destination / "upload/dist-static/release.json"),
            ],
            env=env,
            timeout=330,
        )
        monitor(gate.ORIGIN, datetime.now(UTC))
        self.verify_serving(destination)
        target = self.target(snapshot["variables"])
        require(
            target["commit"] == sha
            and target["project_digest"] == snapshot["target"]["project_digest"],
            "Published Pages identity/configuration mismatch",
        )

    def verify_serving(self, destination: Path) -> None:
        candidate = json.loads((destination / "upload/dist-static/release.json").read_text())
        opener = build_opener(NoRedirect)
        for name, kind in (
            ("index.html", "text/html"),
            ("local/manifest.json", "application/json"),
        ):
            request = static_request(
                gate.ORIGIN + ("/" if name == "index.html" else "/" + name)
            )
            try:
                response = opener.open(request, timeout=30)
            except HTTPError as error:
                if name != "index.html":
                    raise
                response = error  # Retain the bounded error body; the status gate still rejects it.
            with response:
                if name == "index.html":
                    verify_root_response(response, candidate["files"][name], destination)
                    continue
                require(
                    response.status == 200
                    and response.headers.get("ETag")
                    and "no-cache" in response.headers.get("Cache-Control", "")
                    and response.headers.get_content_type() == kind,
                    "Canonical serving/header verification failed",
                )
                raw = response.read(8 * 1024 * 1024 + 1)
            require(
                candidate["files"][name] == {"bytes": len(raw), "sha256": digest(raw)},
                "Canonical HTML/manifest content differs from fresh upload",
            )
        missing = gate.ORIGIN + "/local/" + candidate["commit"] + ".missing.whl"
        try:
            with opener.open(static_request(missing), timeout=30):
                raise Blocked("Missing canonical asset did not return 404")
        except HTTPError as error:
            require(error.code == 404, "Missing canonical asset did not return 404")


def unchanged(before: dict, after: dict, *, paused: bool = False, deployment: bool = False) -> None:
    expected = json.loads(json.dumps(before))
    if paused:
        expected["variables"]["STATIC_AUTOMATION_ENABLED"] = "false"
    if not deployment:
        expected["target"]["id"] = after["target"][
            "id"
        ]  # Same-source scheduled feed may have advanced.
    require(expected == after, "Reviewed target, configuration, Rules or tooling changed")


def prepare(operator: Operator, sha: str, current: str, store: Path, journal: Journal) -> dict:
    operator.journal = journal
    snapshot = operator.snapshot(sha, current)
    journal.value["rules_receipt"] = snapshot.get("rules_receipt")
    journal.value["schema_receipt"] = snapshot.get("schema_receipt")
    journal.save()
    journal.stage("build-test")
    operator.build(sha, snapshot, store / "prepared")
    unchanged(snapshot, operator.snapshot(sha, current))
    plan = {
        "schema_version": 1,
        "sha": sha,
        "current_sha": current,
        "prepared_at": datetime.now(UTC).isoformat(),
        "origin": release_review.identity(os.environ),
        "snapshot": snapshot,
        "release_digest": digest((store / "prepared/upload/dist-static/release.json").read_bytes()),
        "feed_report_digest": digest((store / "prepared/feed-report.json").read_bytes()),
    }
    write_json(store / "plan.json", plan)
    return plan


def restore_scheduler(operator: Operator, snapshot: dict, journal: Journal) -> None:
    """Compensate only for this run's scheduler writes, before production upload."""
    changes = journal.value["changes"]
    journal.value["pause_recovery"] = "RECONCILE"
    journal.save()
    try:
        require(changes["production"] == changes["approved_sha"] == "UNCHANGED",
                "Production publication may have been attempted")
        operator.observe_control(operator.idle)
        before = snapshot["variables"]
        paused = {**before, "STATIC_AUTOMATION_ENABLED": "false"}
        variables = operator.observe_control(operator.variables)
        require(variables in (before, paused),
                "Publication configuration changed during pause")
        require(operator.target(variables) == snapshot["target"],
                "Production target changed during pause")
        changed_workflow = changes["workflow"] != "UNCHANGED"
        state = operator.observe_control(operator.workflow).get("state")
        require(state == "active" or (changed_workflow and state == "disabled_manually"),
                "Unexpected workflow state during pause recovery")
        if changed_workflow:
            # Restore even if an early read still shows active; disable may have been in flight.
            operator.set_workflow(True)
        operator.set_variable("STATIC_AUTOMATION_ENABLED", before["STATIC_AUTOMATION_ENABLED"])
        operator.confirm_variables(before, paused, "Scheduler restoration could not be confirmed")
        operator.confirm_workflow(True, "Scheduler restoration could not be confirmed")
        journal.value["pause_recovery"] = "RESTORED"
    except Exception:
        # Do not hide the triggering failure; the journal will report reconciliation needed.
        pass
    finally:
        journal.save()


def require_current_plan(plan: dict) -> None:
    now = datetime.now(UTC)
    require(
        now - timedelta(minutes=30) <= instant(plan["prepared_at"]) <= now,
        "Prepare is stale or in the future; prepare again",
    )


def require_prepared_evidence(store: Path, plan: dict) -> None:
    require(
        digest((store / "prepared/upload/dist-static/release.json").read_bytes())
        == plan["release_digest"]
        and digest((store / "prepared/feed-report.json").read_bytes())
        == plan["feed_report_digest"],
        "Reviewed prepared evidence changed",
    )


def verified_upload(destination: Path, release_digest: str, report_digest: str,
                    expected_run: str | None) -> tuple[Path, dict, bool]:
    isolated = Path(tempfile.mkdtemp(dir=destination.parent))
    stage = isolated / "upload"
    shutil.copytree(destination / "upload", stage, symlinks=True)
    for path in stage.rglob("*"):
        if path.is_symlink():
            raise ValueError("Symlink in static artifact")
        path.chmod(0o500 if path.is_dir() else 0o400)
    stage.chmod(0o500)
    gate.verify_context(stage)
    dist = stage / "dist-static"
    require(digest((dist / "release.json").read_bytes()) == release_digest,
            "Publish copy does not match the verified build manifest.")
    report = (destination / "feed-report.json").read_bytes()
    require(digest(report) == report_digest, "Reviewed prepared evidence changed")
    catalog = json.loads((dist / "weather/msm/catalog.json").read_bytes())
    if expected_run is not None:
        require(max(asset["run"] for asset in catalog["assets"]) >= expected_run,
                "Regenerated output is older than the detected complete weather run.")
    return isolated, catalog, "reused_catalog_sha256" in json.loads(report)


def publish(
    operator: Operator, sha: str, current: str, store: Path, reviewed: str, journal: Journal,
    *, restore_before_upload: bool = False, reuse_prepared: bool = False,
) -> None:
    require(re.fullmatch(r"[0-9a-f]{64}", reviewed), "Explicit reviewed plan SHA-256 required")
    raw = (store / "plan.json").read_bytes()
    require(digest(raw) == reviewed, "Plan differs from explicitly reviewed SHA-256")
    plan = json.loads(raw)
    require(
        plan["schema_version"] == 1 and plan["sha"] == sha and plan["current_sha"] == current,
        "Requested SHA differs from reviewed plan",
    )
    require_current_plan(plan)
    if reuse_prepared:
        require(plan["origin"] == release_review.identity(os.environ),
                "Prepared candidate belongs to another workflow attempt")
    operator.journal = journal
    snapshot = operator.snapshot(sha, current)
    journal.value["rules_receipt"] = snapshot.get("rules_receipt")
    journal.value["schema_receipt"] = snapshot.get("schema_receipt")
    journal.save()
    unchanged(plan["snapshot"], snapshot)
    require_prepared_evidence(store, plan)
    prepared = store / "prepared"
    reuse_window_closed = False
    try:
        operator.validate_build(prepared, sha, snapshot)
    except ReuseWindowClosed:
        if not reuse_prepared:
            raise
        reuse_window_closed = True
    try:
        journal.stage("pause")
        journal.mutation(
            "automation", lambda: operator.set_variable("STATIC_AUTOMATION_ENABLED", "false")
        )
        # Also block new dispatches. Existing queued/running jobs are not canceled.
        journal.mutation("workflow", lambda: operator.set_workflow(False))
        journal.stage("quiescence")
        if restore_before_upload:
            before = snapshot["variables"]
            operator.confirm_variables({**before, "STATIC_AUTOMATION_ENABLED": "false"}, before,
                                       "Recurring publication not paused")
        paused = operator.snapshot(sha, current, paused=True)
        unchanged(snapshot, paused, paused=True)
        journal.value["previous_deployment"] = paused["target"]["id"]
        journal.save()
        expected_run = None

        def check_plan() -> None:
            require(digest((store / "plan.json").read_bytes()) == reviewed,
                    "Plan differs from explicitly reviewed SHA-256")
            require_prepared_evidence(store, plan)
            require_current_plan(plan)

        def stage_upload(destination: Path, candidate: dict | None = None) -> tuple[Path, dict]:
            release_digest = plan["release_digest"]
            report_digest = plan["feed_report_digest"]
            if reuse_prepared and destination != prepared:
                raw_release = (destination / "upload/dist-static/release.json").read_bytes()
                require(json.loads(raw_release) == candidate,
                        "Publish copy does not match the verified build manifest.")
                release_digest = digest(raw_release)
                report_digest = digest((destination / "feed-report.json").read_bytes())
            unchanged(paused, operator.snapshot(sha, current, paused=True), deployment=True)
            journal.stage("pre-upload")
            env = operator.prepare_upload(destination, sha, paused)
            if reuse_prepared:
                require_current_plan(plan)
                destination, catalog, reused = verified_upload(
                    destination, release_digest, report_digest, expected_run)
                env["WRANGLER_CACHE_DIR"] = str(destination / "wrangler-cache")
                check_plan()
                validate_lifetime(instant(catalog["generated_at"]), instant(catalog["expires_at"]),
                                  datetime.now(UTC), reused=reused)
            return destination, env

        ready = None
        if reuse_prepared and plan["snapshot"]["target"] == paused["target"]:
            journal.stage("prepared-feed-preflight")
            try:
                expected_run = operator.newer_weather_run(prepared)
                if expected_run is None and not reuse_window_closed:
                    check_plan()
                    journal.stage("reuse-prepared")
                    ready = stage_upload(prepared)
            except ReuseWindowClosed:
                reuse_window_closed = True
            if reuse_window_closed:
                check_plan()
                gate.verify_context(prepared / "upload")
                path = prepared / "upload/dist-static/weather/msm/catalog.json"
                catalog = json.loads(path.read_bytes())
                expected_run = expected_run or max(asset["run"] for asset in catalog["assets"])
        if ready is None:
            journal.stage("fresh-build-test")
            fresh = store / "fresh"
            candidate = operator.build(sha, paused, fresh)
            ready = stage_upload(fresh, candidate)
        destination, upload_env = ready
        journal.stage("upload")
        journal.mutation("production", lambda: operator.upload(destination, sha, upload_env))
    except BaseException:
        changes = journal.value["changes"]
        if (restore_before_upload and changes["automation"] != "UNCHANGED"
                and changes["production"] == "UNCHANGED"):
            restore_scheduler(operator, snapshot, journal)
        raise
    journal.stage("canonical-verification")
    operator.verify(destination, sha, paused)
    # Check config/state again before changing the approved source or resuming.
    expected = {**paused["variables"]}
    require(operator.observe_control(operator.variables) == expected,
            "Variables changed after publication")
    require(operator.observe_control(operator.workflow)["state"] == "disabled_manually",
            "Workflow resumed unexpectedly")
    require(
        operator.compatibility(sha, current, expected) == paused["rules_digest"],
        "Rules changed after publication",
    )
    operator.observe_control(operator.idle)
    journal.stage("approved-sha")
    journal.mutation("approved_sha", lambda: operator.set_variable("STATIC_APPROVED_SHA", sha))
    journal.stage("resume")
    operator.confirm_variables(
        {**expected, "STATIC_APPROVED_SHA": sha}, expected,
        "Approved/configuration update mismatch",
    )
    with journal.measure("canonical-after-approval"):
        operator.verify(destination, sha, paused)
    journal.mutation("workflow", lambda: operator.set_workflow(True))
    if snapshot["variables"]["STATIC_AUTOMATION_ENABLED"] == "true":
        journal.mutation(
            "automation", lambda: operator.set_variable("STATIC_AUTOMATION_ENABLED", "true")
        )
    journal.value["final_automation"] = snapshot["variables"]["STATIC_AUTOMATION_ENABLED"]
    journal.value["final_approved_sha"] = sha
    journal.save()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "publish"))
    parser.add_argument(
        "--sha",
        required=True,
        help="Full explicitly selected application commit; no latest default",
    )
    parser.add_argument(
        "--current-sha", required=True, help="Expected currently approved production commit"
    )
    parser.add_argument(
        "--store",
        type=Path,
        required=True,
        help="New private local release directory outside checkout",
    )
    parser.add_argument(
        "--reviewed-plan-sha256", help="Publish authorization must cover this exact prepare plan"
    )
    parser.add_argument(
        "--rules-transition",
        type=Path,
        help="Reviewed candidate-specific compatibility record; live Rules must already match",
    )
    parser.add_argument(
        "--schema-transition", type=Path,
        help="Reviewed one-way Project schema transition record; manual publication only",
    )
    parser.add_argument(
        "--allow-notam-configuration-change", action="store_true",
        help="Review and publish a NOTAM-only configuration change while automation is paused",
    )
    args = parser.parse_args()
    store = args.store.resolve()
    require(
        not store.is_relative_to(ROOT) and not ROOT.is_relative_to(store),
        "Release store must be outside the tooling checkout",
    )
    if args.mode == "prepare":
        store.mkdir(mode=0o700, parents=False, exist_ok=False)
    require(
        store.is_dir() and not args.store.is_symlink() and store.stat().st_mode & 0o077 == 0,
        "Release store must be a private regular directory",
    )
    # Serialize local invocations; cross-host exclusivity needs the operator publication window.
    lock_path = Path(command(["git", "rev-parse", "--git-common-dir"], cwd=ROOT).strip())
    if not lock_path.is_absolute():
        lock_path = ROOT / lock_path
    with (lock_path / "static-app-release.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        report = store / (args.mode + "-status.json")
        require(
            not report.exists(),
            "Stage already attempted; inspect status and use a new prepare store",
        )
        journal = Journal(report, args.mode, args.sha)
        success = False
        interrupted = False
        try:
            operator = Operator(rules_transition=args.rules_transition,
                                schema_transition=args.schema_transition,
                                allow_notam_configuration_change=args.allow_notam_configuration_change)
            if args.mode == "prepare":
                prepare(operator, args.sha, args.current_sha, store, journal)
                journal.value["plan_sha256"] = digest((store / "plan.json").read_bytes())
            else:
                publish(
                    operator,
                    args.sha,
                    args.current_sha,
                    store,
                    args.reviewed_plan_sha256 or "",
                    journal,
                )
            success = True
        except Blocked as error:
            journal.value["reason"] = str(error)
        except (Exception, KeyboardInterrupt) as error:
            interrupted = isinstance(error, KeyboardInterrupt)
            # Native failures may contain credentials; emit only a fixed diagnostic.
            journal.value["reason"] = (
                "Provider/validation failure or interruption; native details withheld"
            )
        finally:
            journal.finish(success, interrupted=interrupted)
        return 0 if success else 1


if __name__ == "__main__":
    try:
        from scripts.static_ops.app_release import main as run_release

        raise SystemExit(run_release())
    except (Exception, KeyboardInterrupt):
        raise SystemExit(
            "App release blocked before execution; check inputs/store/lock locally"
        ) from None
