"""Observe Pages build starts without claiming a complete billed counter."""

from __future__ import annotations

import hashlib
import re
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

try:
    from . import cloudflare_inventory as cf
    from . import collect_providers as native
    from .pages_target import DEPLOYMENTS_PER_PAGE
except ImportError:
    import cloudflare_inventory as cf
    import collect_providers as native
    from pages_target import DEPLOYMENTS_PER_PAGE


INVALID = (cf.api.ProbeError, KeyError, ValueError, TypeError, AttributeError,
           IndexError, OverflowError)
DIGEST = re.compile(r"[0-9a-f]{64}")
STARTED_STATUSES = frozenset({"active", "success", "failure", "canceled"})
PRE_BUILD = frozenset({"queued", "initialize", "clone_repo"})
STAGE_NAMES = PRE_BUILD | {"build", "deploy"}
STAGE_STATUSES = STARTED_STATUSES | {"idle", "skipped"}
TRIGGERS = frozenset({"github:push", "deploy_hook", "ad_hoc"})


def _digest(domain: str, *values: str) -> str:
    return hashlib.sha256("\0".join((domain, *values)).encode("utf-8")).hexdigest()


def _scope(account: str) -> str:
    return _digest("navmate-pages-ledger-account-v1", cf.text(account, r"[a-f0-9]{32}"))


def _uuid(value: object) -> str:
    if not isinstance(value, str):
        cf.fail("invalid_build_history")
    try:
        result = UUID(value)
    except ValueError:
        cf.fail("invalid_build_history")
    if str(result) != value.lower() or result.version != 4:
        cf.fail("invalid_build_history")
    return str(result)


def _utc(now: datetime) -> datetime:
    if now.tzinfo is None:
        cf.fail("invalid_timestamp")
    return now.astimezone(UTC)


def _month(now: datetime) -> str:
    return _utc(now).strftime("%Y-%m")


@dataclass(frozen=True)
class Scan:
    month: str
    scope_digest: str
    observed_at: str
    starts: frozenset[str]
    retained_scan_complete: bool
    status: str
    failed_stage: str | None
    has_observations: bool

    def summary(self) -> dict:
        # Private reporting only: never export scope, event keys or provider response.
        return {
            "month": self.month,
            "observed_at": self.observed_at,
            "observed_starts": (len(self.starts)
                                if self.starts or self.retained_scan_complete else None),
            "retained_scan_complete": self.retained_scan_complete,
            "quota_status": "UNKNOWN",
        }

    def public_summary(self) -> dict:
        """Only the authorized, per-run account-wide monthly observation."""
        return {
            "month": self.month,
            "observed_starts": (len(self.starts)
                                if self.starts or self.retained_scan_complete else None),
            "retained_scan_complete": self.retained_scan_complete,
            "failed_stage": self.failed_stage,
            "has_observations": self.has_observations,
        }


def _classify(row: dict, project: dict, account: str, now: datetime) -> dict:
    item = cf.deployment(row, project)
    identity = _uuid(item["id"])
    created = native.storage_instant(row["created_on"])
    modified = native.storage_instant(row["modified_on"])
    if not created <= modified:
        cf.fail("invalid_build_history")
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if modified[0] < month_start:
        return {"id": identity, "start": None}
    trigger = row.get("deployment_trigger", {}).get("type")
    if trigger not in TRIGGERS and not item["is_skipped"]:
        cf.fail("invalid_build_history")
    stages = row.get("stages", [])
    if not isinstance(stages, list) or any(not isinstance(stage, dict) for stage in stages):
        cf.fail("invalid_build_history")
    latest = row.get("latest_stage")
    if latest is not None and (
        not isinstance(latest, dict) or latest.get("name") not in STAGE_NAMES
        or latest.get("status") not in STAGE_STATUSES
    ):
        cf.fail("invalid_build_history")
    if any(stage.get("name") not in STAGE_NAMES
           or stage.get("status") not in STAGE_STATUSES for stage in stages):
        cf.fail("invalid_build_history")
    builds = [stage for stage in stages if stage["name"] == "build"]
    if len(builds) > 1:
        cf.fail("invalid_build_history")
    if latest and latest["name"] == "build":
        builds.append(latest)
    if not builds:
        if (trigger == "ad_hoc" or item["is_skipped"]
                or (latest and latest["name"] in PRE_BUILD)):
            return {"id": identity, "start": None}
        cf.fail("invalid_build_history")
    instants = set()
    for stage in builds:
        status = stage["status"]
        started = stage["started_on"]
        if started is None:
            if status in {"idle", "skipped", "canceled"}:
                continue
            cf.fail("invalid_build_history")
        when = native.storage_instant(started)
        if (not created <= when <= modified or when > (now, "000")
                or trigger == "ad_hoc" or item["is_skipped"] or status not in STARTED_STATUSES):
            cf.fail("invalid_build_history")
        instants.add(when)
    if len(instants) > 1:
        # Current/past representations disagree. There is no reliable attempt ID.
        cf.fail("invalid_build_history")
    if not instants:
        return {"id": identity, "start": None}
    when = instants.pop()
    if (any(stage["status"] == "skipped" for stage in builds)
            or (latest and (latest["name"] in PRE_BUILD
                            or (latest["name"] == "build" and latest["status"] == "idle")))):
        cf.fail("invalid_build_history")
    if when[0] < month_start:
        return {"id": identity, "start": None}
    # The retry API does not establish a new attempt identity for an unchanged
    # deployment ID. A revised timestamp must not increment this lower bound.
    key = _digest("navmate-pages-build-deployment-v2", account, identity)
    return {"id": identity, "start": key}


def _page(client, path, per_page, cursor):
    """Return a single monitor page and only the metadata needed for the next read."""
    page, expected = cursor
    if getattr(client, "requests", 0) >= getattr(client, "request_limit", cf.api.MAX_REQUESTS):
        cf.fail("request_budget_exhausted")
    if hasattr(client, "deadline") and client.clock() >= client.deadline:
        raise cf.api.RequestDeadlineExceeded()
    response = client.get("cloudflare", path, {"page": page, "per_page": per_page})
    rows, info, counts = cf.envelope(response, page, allow_empty=True)
    total, pages = counts["total_count"], cf.integer(info.get("total_pages"))
    if (counts["per_page"] != per_page
            or (not rows and (page != 1 or total or pages))
            or (rows and not (page <= pages <= total <= pages * per_page))):
        cf.fail("inconsistent_page_metadata")
    if expected is not None and expected != (total, pages):
        cf.fail("inventory_changed_during_pagination")
    # The old 20-row plan stopped at page one above 800 deployments. A larger
    # first page must not authorize another request for those histories.
    if pages > cf.api.MAX_REQUESTS or total > cf.PAGE_SIZE * cf.api.MAX_REQUESTS:
        return rows, None, "inventory_oversized"
    if (pages != (total + per_page - 1) // per_page
            or len(rows) != min(per_page, total - (page - 1) * per_page)):
        return rows, None, "incomplete_inventory"
    following = (page + 1, (total, pages)) if page < pages else None
    return rows, following, None


def _failure(exc):
    if isinstance(exc, cf.api.RequestDeadlineExceeded):
        return "request_deadline_exceeded"
    return exc.summary_code if isinstance(exc, cf.api.ProbeError) else "invalid_shape"


def collect(client, account: str, now: datetime) -> Scan:
    """Read each project's first page before spending the shared budget on history."""
    now = _utc(now)
    scope = _scope(account)
    path = f"/client/v4/accounts/{account}/pages/projects"
    projects = {}
    cursor = (1, None)
    try:
        while cursor:
            rows, cursor, problem = _page(client, path, 10, cursor)
            if problem:
                cf.fail(problem)
            for row in rows:
                project = cf.project(row)
                if project["id"] in projects:
                    cf.fail("duplicate_inventory_id")
                projects[project["id"]] = project
        if len({project["name"] for project in projects.values()}) != len(projects):
            cf.fail("duplicate_project_name")
    except INVALID as exc:
        # An incomplete account inventory cannot establish unique project bindings.
        return Scan(_month(now), scope, now.isoformat(), frozenset(), False, _failure(exc),
                    "project_inventory", False)

    pending = deque((project, (1, None)) for project in projects.values())
    claimed_projects: dict[str, str] = {}
    seen: dict[str, str | None] = {}
    ambiguous: set[str] = set()
    failure = None
    while pending:
        project, cursor = pending.popleft()
        try:
            rows, following, page_failure = _page(
                client, f"{path}/{project['name']}/deployments", DEPLOYMENTS_PER_PAGE, cursor,
            )
        except INVALID as exc:
            code = _failure(exc)
            if code in {"request_budget_exhausted", "request_deadline_exceeded"}:
                failure = code
                break
            failure = failure or code
            continue
        for row in rows:
            identity = None
            try:
                # A conflicting project claim disqualifies even an otherwise malformed
                # copy. Inspect the whole received page so a bad row cannot hide it.
                if (row.get("project_id") == project["id"]
                        and row.get("project_name") == project["name"]):
                    identity = _uuid(row.get("id"))
                    if claimed_projects.setdefault(identity, project["id"]) != project["id"]:
                        ambiguous.add(identity)
                        page_failure = page_failure or "duplicate_inventory_id"
                item = _classify(row, project, account, now)
                identity, key = item["id"], item["start"]
                if identity in seen:
                    page_failure = page_failure or "duplicate_inventory_id"
                    if seen[identity] != key:
                        ambiguous.add(identity)
                seen[identity] = key
            except INVALID as exc:
                # An invalid history disqualifies every copy of this bound UUID.
                if identity is not None:
                    ambiguous.add(identity)
                page_failure = page_failure or _failure(exc)
        if page_failure:
            failure = failure or page_failure
        elif following:
            pending.append((project, following))

    starts = frozenset(key for identity, key in seen.items()
                       if key is not None and identity not in ambiguous)
    return Scan(_month(now), scope, now.isoformat(), starts, failure is None,
                failure or "retained_scan_complete", "deployment_inventory" if failure else None,
                bool(seen))


def merge(previous: dict | None, scan: Scan, finished: datetime) -> dict:
    """Return a minimal ledger to an explicitly chosen private storage adapter.

    Count distinct observed deployment IDs, not attempts. Timestamp corrections
    cannot increase this value. History completeness is always unknown: a retained
    deployment listing cannot
    establish deleted builds, retries never observed, or provider quota accounting.
    The caller may persist the result, but this module never reads or writes state.
    """
    finished = _utc(finished)
    observed = native.timestamp(scan.observed_at)
    if _month(observed) != scan.month or _month(finished) != scan.month or finished < observed:
        cf.fail("period_changed")
    if (not DIGEST.fullmatch(scan.scope_digest)
            or any(not DIGEST.fullmatch(key) for key in scan.starts)):
        cf.fail("invalid_pages_ledger")
    first = observed
    starts = set(scan.starts)
    incomplete = not scan.retained_scan_complete
    if previous is not None:
        expected = {"version", "month", "scope_digest", "first_observed_at", "last_observed_at",
                    "observed_builds", "incomplete_scan_seen"}
        try:
            if (set(previous) != expected or type(previous["version"]) is not int
                    or previous["version"] != 2 or previous["scope_digest"] != scan.scope_digest
                    or type(previous["incomplete_scan_seen"]) is not bool
                    or not isinstance(previous["observed_builds"], list)
                    or any(not isinstance(key, str) or not DIGEST.fullmatch(key)
                           for key in previous["observed_builds"])
                    or len(set(previous["observed_builds"])) != len(previous["observed_builds"])):
                cf.fail("invalid_pages_ledger")
            old_first = native.timestamp(previous["first_observed_at"])
            old_last = native.timestamp(previous["last_observed_at"])
            if (_month(old_first) != previous["month"] or _month(old_last) != previous["month"]
                    or not old_first <= old_last <= observed):
                cf.fail("invalid_pages_ledger")
        except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
            cf.fail("invalid_pages_ledger")
        if previous["month"] == scan.month:
            first = old_first
            starts.update(previous["observed_builds"])
            incomplete |= previous["incomplete_scan_seen"]
    return {
        "version": 2, "month": scan.month, "scope_digest": scan.scope_digest,
        "first_observed_at": first.isoformat(), "last_observed_at": observed.isoformat(),
        "observed_builds": sorted(starts), "incomplete_scan_seen": incomplete,
    }


def ledger_summary(ledger: dict) -> dict:
    return {
        "month": ledger["month"],
        "observed_starts": (len(ledger["observed_builds"]) if ledger["observed_builds"]
                            or not ledger["incomplete_scan_seen"] else None),
        "first_observed_at": ledger["first_observed_at"],
        "last_observed_at": ledger["last_observed_at"],
        "incomplete_scan_seen": ledger["incomplete_scan_seen"],
        "quota_status": "UNKNOWN",
    }
