"""Collect verified native evidence fragments; unsupported evidence fails closed.

No report input, persistent cache, raw export, or publication authorization. The CLI
only exposes fixed status codes. Partial fragments remain in memory, never artifacts.
"""

from __future__ import annotations

import json
import math
import os
import re
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

try:
    from . import cloudflare_inventory as cloudflare
    from . import pages_build_ledger
    from . import probe_providers as api
except ImportError:  # Direct script execution in the workflow checkout.
    import cloudflare_inventory as cloudflare
    import pages_build_ledger
    import probe_providers as api

PACIFIC = ZoneInfo("America/Los_Angeles")
METRICS = {
    "firestore_reads": ("document/read_ops_count", 50_000, "type", {"LOOKUP", "QUERY"}),
    "firestore_writes": ("document/write_ops_count", 20_000, "op", {"CREATE", "UPDATE"}),
    "firestore_deletes": ("document/delete_ops_count", 20_000, None, {None}),
    "firestore_storage_bytes": ("storage/data_and_index_storage_bytes", 1024**3, None, {None}),
}


def fail(code):
    raise api.ProbeError(code)


def timestamp(value):
    if not isinstance(value, str):
        fail("invalid_timestamp")
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if result.tzinfo is not None:
            return result.astimezone(UTC)
    except (ValueError, OverflowError):
        pass
    fail("invalid_timestamp")


def storage_instant(value):
    instant = timestamp(value)
    match = re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
        r"(?:\.([0-9]{1,9}))?(?:Z|[+-][0-9]{2}:[0-5][0-9])", value,
    )
    if not match:
        fail("invalid_timestamp")
    return instant, (match[1] or "").ljust(9, "0")[6:]


def integer(value, *, wire_string=False):
    if wire_string and isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]{0,18}", value):
        value = int(value)
    if type(value) is not int or not 0 <= value <= 2**63 - 1:
        fail("invalid_integer")
    return value


def pages(client, service, path, field, query=None):
    """Consume native page tokens completely, preserving no-data and partial errors."""
    query = dict(query or {})
    result = []
    seen = set()
    for _ in range(api.MAX_REQUESTS):
        response = client.get(service, path, query)
        if response.get("executionErrors") or response.get("unreachable"):
            fail("partial_provider_error")
        rows = response.get(field, [])
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            fail("invalid_shape")
        result.extend(rows)
        token = response.get("nextPageToken", "")
        if not isinstance(token, str):
            fail("invalid_page_token")
        if not token:
            if not result:
                fail("no_data")
            return result
        if token in seen:
            fail("repeated_page_token")
        seen.add(token)
        query["pageToken"] = token
    fail("request_budget_exhausted")


def firebase_identity(client, project, now, *, local_database=None, diagnostics=None):
    if diagnostics is not None:
        diagnostics["stage"] = "firebase"
    identity = client.get("firebase", f"/v1beta1/projects/{project}")
    number = identity.get("projectNumber")
    if (
        identity.get("projectId") != project
        or identity.get("state") != "ACTIVE"
        or not isinstance(number, str)
        or not re.fullmatch(r"[1-9][0-9]+", number)
        or identity.get("name") not in {f"projects/{project}", f"projects/{number}"}
    ):
        fail("invalid_firebase_identity")
    billing_error = None
    if diagnostics is not None:
        diagnostics["stage"] = "billing"
    try:
        api.check_billing(client, project)
    except api.ProbeError as error:
        if local_database is None or not str(error).startswith("http_"):
            raise
        billing_error = error.summary_code
    if diagnostics is not None:
        diagnostics["billing"] = billing_error or "billing_disabled"
        diagnostics["stage"] = "database"
    databases = pages(client, "firestore", f"/v1/projects/{project}/databases", "databases")
    # Do not assume (default) is the eligible database or silently ignore another DB.
    if len(databases) != 1:
        fail("unsupported_database_scope")
    database = databases[0]
    name = database.get("name", "")
    match = re.fullmatch(r"projects/([^/]+)/databases/([A-Za-z0-9_().-]+)", name)
    if (
        not match
        or match[1] not in {project, number}
        or database.get("freeTier") is not True
        or database.get("type") != "FIRESTORE_NATIVE"
        or database.get("deleteTime")
        or not re.fullmatch(r"[a-z0-9-]+", database.get("locationId", ""))
    ):
        fail("invalid_free_database")
    verified = {
        "project": project,
        "number": number,
        "database": match[2],
        "location": database["locationId"],
    }
    if billing_error:
        local_database.update(verified)
        fail("billing_" + billing_error)
    return {**verified, "plan": "Spark", "observed_at": now.isoformat()}


def firestore_metric(client, identity, name, now, *, descriptors=None, partial=None):
    metric, limit, label, classes = METRICS[name]
    storage = name == "firestore_storage_bytes"
    project = identity["project"]
    start = now.astimezone(PACIFIC).replace(hour=0, minute=0, second=0, microsecond=0)
    # Storage is instantaneous, and can legitimately predate today's reset.
    query_start = now - timedelta(hours=36) if storage else start
    aliases = {project, identity["number"], f"projects/{project}", f"projects/{identity['number']}"}
    rows = pages(
        client,
        "monitoring",
        f"/v3/projects/{project}/timeSeries",
        "timeSeries",
        {
            "filter": f'metric.type = "firestore.googleapis.com/{metric}" '
            'AND resource.type = "firestore.googleapis.com/Database" '
            f'AND project = "{project}" '
            f'AND resource.labels.database_id = "{identity["database"]}" '
            f'AND resource.labels.location = "{identity["location"]}"',
            "interval.startTime": query_start.isoformat(),
            "interval.endTime": now.isoformat(),
            "view": "FULL",
            "pageSize": 1000,
        },
    )
    groups = {}
    unit = "By" if storage else "1"
    for row in rows:
        resource = row["resource"]
        labels = resource["labels"]
        scope = "project_id" if "project_id" in labels else "resource_container"
        if (
            resource["type"] != "firestore.googleapis.com/Database"
            or set(labels) != {scope, "database_id", "location"}
            or labels[scope] not in ({project} if scope == "project_id" else aliases)
            or labels["database_id"] != identity["database"]
            or labels["location"] != identity["location"]
            or row["metric"]["type"] != f"firestore.googleapis.com/{metric}"
            or row["metricKind"] != ("GAUGE" if storage else "DELTA")
            or row["valueType"] != "INT64"
            or ("unit" in row and row["unit"] != unit)
        ):
            fail("invalid_metric_scope_or_type")
        if "unit" not in row:
            if descriptors is None:
                fail("unverified_metric_unit")
            matches = [d for d in descriptors() if d["type"] == row["metric"]["type"]]
            if len(matches) != 1 or any(
                matches[0].get(key) != expected for key, expected in (
                    ("unit", unit), ("metricKind", row["metricKind"]), ("valueType", "INT64")
                )
            ):
                fail("unverified_metric_unit")
        labels = row["metric"].get("labels", {})
        if set(labels) != ({label} if label else set()):
            fail("unexpected_metric_labels")
        category = labels.get(label) if label else None
        if category not in classes and not (
            partial is not None and name == "firestore_reads" and category == "NOT_FOUND"
        ):
            fail("unexpected_metric_labels")
        points = api.require_list(row["points"])
        groups.setdefault(category, []).extend(points)
    # Missing operation classes cannot be assumed to have zero usage.
    incomplete = set(groups) != classes
    gaps = False
    totals = []
    observations = []
    for points in groups.values():
        parsed = []
        for point in points:
            interval = point["interval"]
            if storage:
                end_instant = storage_instant(interval["endTime"])
                if (
                    "startTime" in interval
                    and storage_instant(interval["startTime"]) != end_instant
                ):
                    fail("invalid_metric_interval")
                begin = end = end_instant[0]
            else:
                begin = timestamp(interval["startTime"])
                end = timestamp(interval["endTime"])
            if not query_start <= begin <= end <= now or (not storage and begin == end):
                fail("invalid_metric_interval")
            if set(point["value"]) != {"int64Value"}:
                fail("invalid_metric_value")
            parsed.append((begin, end, integer(point["value"]["int64Value"], wire_string=True)))
        parsed.sort()
        if len({(p[0], p[1]) for p in parsed}) != len(parsed):
            fail("duplicate_metric_point")
        if storage:
            # Never sum gauge samples across time or replace their native timestamp.
            totals.append(parsed[-1][2])
        else:
            cursor = start
            for begin, end, _ in parsed:
                if begin < cursor:
                    fail("overlapping_metric_interval")
                gaps |= begin != cursor
                cursor = end
            totals.append(sum(p[2] for p in parsed))
        observations.append(parsed[-1][1])
    if incomplete or gaps or len(set(observations)) != 1:
        if partial is not None and not storage:
            partial[name] = {"used": sum(totals), "observed_at": max(observations).isoformat()}
        if "NOT_FOUND" in groups:
            fail("unexpected_metric_labels")
        if incomplete:
            fail("incomplete_operation_classes")
        fail("incomplete_daily_coverage" if gaps else "inconsistent_observation_period")
    observed = observations[0]
    if not now - timedelta(hours=36) <= observed <= now:
        fail("stale_metric")
    return {
        "observation": "counter",
        "unit": "bytes" if storage else "count",
        "used": sum(totals),
        "limit": limit,
        "observed_at": observed.isoformat(),
        "scope": project,
        "source": f"Cloud Monitoring firestore.googleapis.com/{metric}",
        "window": "instant"
        if storage
        else {"start": start.isoformat(), "end": (start + timedelta(days=1)).isoformat()},
    }


def github_cache_usage(client, repository, now):
    usage = client.get("github", f"/repos/{repository}/actions/cache/usage")
    native_repository = usage.get("full_name")
    if (
        not isinstance(native_repository, str)
        or native_repository.casefold() != repository.casefold()
    ):
        fail("invalid_cache_repository")
    return {
        "observation": "counter",
        "unit": "bytes",
        "used": integer(usage["active_caches_size_in_bytes"]),
        "limit": 10 * 1024**3,
        "observed_at": now.isoformat(),
        "scope": repository,
        "window": "instant",
        "source": "GitHub repository cache usage API",
    }


def github_cache_configuration(client, usage):
    configuration = client.get("github", f"/repos/{usage['scope']}/actions/cache/storage-limit")
    configured = integer(configuration["max_cache_size_gb"]) * 1024**3
    if not 0 < configured <= usage["limit"]:
        fail("cache_configuration_exceeds_free")
    return {
        **usage,
        "configured_limit": configured,
        "configuration_source": "GitHub repository cache storage-limit API",
    }


def github_storage_summary(client, repository, sku, now):
    now = api.utc_observation_time(now)
    owner = repository.split("/")[0]
    period = {"year": now.year, "month": now.month}
    query = {**period, "sku": sku}
    if sku == "actions_cache_storage":
        query["repository"] = repository
    response = client.get("github", f"/users/{owner}/settings/billing/usage/summary", query)
    if response["user"].casefold() != owner.casefold():
        fail("invalid_billing_owner")
    window = response["timePeriod"]
    if window != period or any(type(value) is not int for value in window.values()):
        fail("invalid_billing_period")
    rows = api.require_list(response["usageItems"])
    if len(rows) != 1 or response.get("nextPageToken"):
        fail("incomplete_billing_summary")
    row = rows[0]
    if row["sku"] != sku or row["product"].casefold() != sku.split("_")[0]:
        fail("invalid_billing_product")
    unit = row["unitType"]
    if not isinstance(unit, str) or not unit.strip():
        fail("invalid_billing_unit")
    fields = ("grossQuantity", "grossAmount", "discountAmount", "netAmount")
    amounts = {key: row[key] for key in fields}
    if any(type(v) not in (float, int) or v < 0 or not math.isfinite(v) for v in amounts.values()):
        fail("invalid_billing_value")
    return {
        "scope": query.get("repository", owner), "period": period, "queried_at": now.isoformat(),
        "sku": sku, "unit": unit, **amounts,
    }


def collect_fragments(
    env, now, client=None, *, partial=None, daily_quota=None, diagnostics=None, before_pages=None,
    include_github=False,
):
    """Return native fragments in memory for the collection gate, never for export."""
    client = client or api.Client(env, public_cache=True)
    fragments = {}
    checks = []

    def run(name, action, success="fragment_collected_not_complete_report", *, target=fragments):
        try:
            target[name] = action()
            status = success
        except api.ProbeError as error:
            status = error.summary_code
        except (KeyError, TypeError, ValueError, AttributeError, IndexError, OverflowError):
            status = "invalid_shape"
        checks.append({"check": name, "status": status})

    if daily_quota is not None and partial is None:
        partial = {}
    local_database = {} if partial is not None else None

    def identity():
        project = api.identifier(env, "VITE_FIREBASE_PROJECT_ID", r"[a-z][a-z0-9-]{4,28}[a-z0-9]")
        try:
            return firebase_identity(client, project, now, local_database=local_database,
                                     diagnostics=diagnostics)
        except api.ProbeError as error:
            if (diagnostics is not None and diagnostics.get("stage") in {"firebase", "database"}
                    and re.fullmatch(r"http_[45][0-9]{2}", str(error))):
                diagnostics["project_only"] = True
            raise

    run("firebase_identity_and_spark", identity)
    database = fragments.get("firebase_identity_and_spark") or local_database
    project_only = daily_quota is not None and (diagnostics or {}).get("project_only")
    if local_database:
        partial["verified_project"] = local_database["project"]
    descriptor_rows = None
    descriptor_failure = None

    def descriptors():
        nonlocal descriptor_rows, descriptor_failure
        if descriptor_failure:
            fail(descriptor_failure)
        if descriptor_rows is None:
            try:
                descriptor_rows = api.firestore_descriptors(client, database["project"])
            except api.ProbeError as error:
                descriptor_failure = error.summary_code
                raise
        return descriptor_rows

    observed = partial if local_database or project_only else fragments
    metric_status = ("unverified_billing" if local_database
                     else "fragment_collected_not_complete_report")
    if (database or project_only) and daily_quota is not None:
        project = database["project"] if database else env["VITE_FIREBASE_PROJECT_ID"]
        run("daily_quota", lambda: daily_quota(client, project, now),
            success="summary_only" if project_only else (
                "unverified_billing" if local_database else "quota_response_validated"
            ),
            target=observed)

    def daily_metric(name, values):
        value = values.get(name)
        if value is None:
            fail("missing_daily_quota")
        start = now.astimezone(PACIFIC).replace(hour=0, minute=0, second=0, microsecond=0)
        return {
            **value, "observation": "counter", "unit": "count", "limit": METRICS[name][1],
            "scope": project,
            "source": "Cloud Monitoring serviceruntime.googleapis.com/quota/rate/net_usage",
            "window": {"start": start.isoformat(), "end": (start + timedelta(days=1)).isoformat()},
        }

    validated = partial.pop("validated_daily", {}) if daily_quota is not None else {}
    values = validated or observed.get("daily_quota", {})
    for name in METRICS:
        if project_only and name != "firestore_storage_bytes":
            run(name, lambda name=name: daily_metric(name, values), "summary_only", target=partial)
        elif not database:
            checks.append({"check": name, "status": "missing_verified_database"})
        elif name in validated:
            run(name, lambda name=name: daily_metric(name, validated),
                "summary_only", target=partial)
        elif daily_quota is not None and name != "firestore_storage_bytes" and (
            name != "firestore_deletes" or name in observed.get("daily_quota", {})
        ):
            run(name, lambda name=name: daily_metric(name, observed.get("daily_quota", {})),
                metric_status, target=observed)
        else:
            run(
                name,
                lambda name=name: firestore_metric(
                    client, database, name, now,
                    descriptors=descriptors, partial=partial,
                ),
                target=observed, success=metric_status,
            )

    def github_repository():
        repository = api.identifier(env, "GITHUB_REPOSITORY", r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+")
        owner = api.identifier(env, "GITHUB_REPOSITORY_OWNER", r"[A-Za-z0-9-]+")
        if repository.split("/")[0] != owner:
            fail("invalid_scope")
        return repository

    if include_github:
        run("github_cache_usage", lambda: github_cache_usage(client, github_repository(), now))
        if "github_cache_usage" in fragments:
            run(
                "github_cache_configuration",
                lambda: github_cache_configuration(client, fragments["github_cache_usage"]),
            )
        else:
            checks.append({
                "check": "github_cache_configuration", "status": "missing_verified_cache",
            })

    def account():
        return api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")

    # Inventory is private supporting material, never a plan or quota metric.
    # Reuse the same request/time budget; no pagination can retry without bound.
    def inventory(name, action):
        run(
            name,
            lambda: action(client, account()),
            success="inventory_validated_not_evidence",
        )

    inventory(
        "cloudflare_subscriptions_inventory",
        lambda client, account: cloudflare.subscriptions_inventory(
            client, account,
            monitor_diagnostics=diagnostics if before_pages is not None else None,
        ),
    )

    # The collection gate keeps its existing inventory-first priority. For the
    # public monitor, collect the bounded usage and billing checks first so
    # retained deployment pagination cannot consume their shared request budget.
    if before_pages is None:
        inventory("cloudflare_pages_inventory", cloudflare.pages_inventory)

    if include_github:
        for sku in ("actions_storage", "packages_storage", "actions_cache_storage"):
            run(
                f"github_{sku}_summary",
                lambda sku=sku: github_storage_summary(client, github_repository(), sku, now),
                success="summary_collected_not_quota_evidence",
            )
    run(
        "cloudflare_worker_invocations",
        lambda: api.worker_invocations(client, account(), now),
        success="analytics_collected_not_quota_evidence",
    )

    if before_pages is not None:
        before_pages()

        def observe_pages(client, account):
            # This public report uses the existing Pages listing, not a second query,
            # a persistent ledger, or evidence of quota-charged builds.
            scan = pages_build_ledger.collect(client, account, now, provider_budget=True)
            fragments["pages_observed_builds"] = scan.public_summary()
            if not scan.retained_scan_complete:
                fail(scan.status)
            return {"coverage": "retained_inventory_not_quota"}

        inventory("cloudflare_pages_inventory", observe_pages)

    for check in checks:
        if check["check"] not in fragments:
            check["observation"] = "UNKNOWN"
    return fragments, checks


def collect(env, now, client=None):
    _, checks = collect_fragments(env, now, client)
    return {
        "status": "BLOCKED",
        "quota_status": "UNKNOWN",
        "kind": "native_collection_incomplete",
        "attempted_at": now.isoformat(),
        "checks": checks,
        "unresolved_evidence": [
            "cloudflare_free_plans_and_complete_account_usage",
            "firestore_outbound_counter_or_current_three_surface_audit",
            "official_limits_verified_renewal",
        ],
    }


def main():
    print(json.dumps(collect(os.environ, datetime.now(UTC)), indent=2))
    raise SystemExit(1)


if __name__ == "__main__":
    main()
