"""Collect optional free-tier detail totals for local operator inspection."""

import math
import re
from datetime import UTC, timedelta
from decimal import Decimal

try:
    from . import cloudflare_inventory as cf
    from . import collect_providers as native
    from . import pages_target, verify_limits
except ImportError:
    import cloudflare_inventory as cf
    import collect_providers as native
    import pages_target
    import verify_limits

api = native.api
fail = native.fail


def firestore_quota(client, project, now):
    start = now.astimezone(native.PACIFIC).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).astimezone(UTC)
    end = now.replace(second=0, microsecond=0) - timedelta(minutes=4)
    if end <= start:
        fail("quota_not_visible")
    results = {}
    operations = {
        f"firestore.googleapis.com/{op}_operations_per_project": op
        for op in ("read", "write", "delete")
    }
    for kind in ("rate/net_usage", "limit"):
        metric = f"serviceruntime.googleapis.com/quota/{kind}"
        usage = kind != "limit"
        query = {
            "filter": f'project = "{project}" AND metric.type = "{metric}" '
                      'AND resource.type = "consumer_quota" '
                      'AND resource.labels.service = "firestore.googleapis.com"',
            "interval.startTime": start.isoformat(),
            "interval.endTime": end.isoformat(),
            "pageSize": 10000,
            "view": "FULL",
        }
        if usage:
            query["aggregation.alignmentPeriod"] = f"{int((end - start).total_seconds())}s"
            query["aggregation.perSeriesAligner"] = "ALIGN_SUM"
        data = client.get("monitoring", f"/v3/projects/{project}/timeSeries", query)
        if (data.get("executionErrors") or data.get("unreachable")
                or data.get("nextPageToken") or data.get("unit") != "1"):
            fail("incomplete_quota_response")
        for row in api.require_list(data.get("timeSeries", [])):
            labels = row["metric"]["labels"]
            op = operations.get(labels["quota_metric"])
            if not op:
                continue
            key = f"firestore_{op}s"
            expected = {"quota_metric": labels["quota_metric"]}
            if usage:
                expected["method"] = ""
            else:
                expected["limit_name"] = f"{op.title()}OperationsPerProjectPerDay"
            result = results.setdefault(key, {})
            if (
                labels != expected or row["metric"]["type"] != metric
                or row["resource"]["type"] != "consumer_quota"
                or row["resource"]["labels"] != {
                    "project_id": project, "location": "global",
                    "service": "firestore.googleapis.com",
                }
                or row["metricKind"] != ("DELTA" if usage else "GAUGE")
                or row["valueType"] != "INT64" or row.get("unit", "1") != "1"
                or kind in result
            ):
                fail("invalid_quota_scope")
            points = api.require_list(row["points"])
            if usage and len(points) != 1:
                fail("invalid_quota_interval")
            for point in points:
                interval = point["interval"]
                stop = native.storage_instant(interval["endTime"])
                if usage:
                    if native.storage_instant(interval["startTime"]) != (start, "000") or (
                        stop != (end, "000")
                    ):
                        fail("invalid_quota_interval")
                elif not start <= stop[0] <= end or (
                    "startTime" in interval
                    and native.storage_instant(interval["startTime"]) != stop
                ):
                    fail("invalid_quota_interval")
                if set(point["value"]) != {"int64Value"}:
                    fail("invalid_quota_value")
                value = native.integer(point["value"]["int64Value"], wire_string=True)
                if not usage and value != verify_limits.LIMITS[key]:
                    fail("quota_limit_mismatch")
                result[kind] = value
    return {
        key: {"used": values["rate/net_usage"], "observed_at": end.isoformat()}
        for key, values in results.items() if len(values) == 2
    }


def firestore_response_sizes(client, project, now):
    end = int(api.utc_observation_time(now).timestamp())
    query = (
        'sum by (project_id) (increase({'
        '"__name__"="serviceruntime.googleapis.com/api/response_sizes_sum",'
        '"monitored_resource"="consumed_api","service"="firestore.googleapis.com",'
        f'"project_id"="{project}"'
        '}[30d]))'
    )
    response = client.get(
        "monitoring", f"/v1/projects/{project}/location/global/prometheus/api/v1/query",
        {"query": query, "time": end},
    )
    if (response.get("status") != "success" or response.get("warnings") or response.get("infos")
            or response.get("nextPageToken") or response.get("executionErrors")):
        fail("incomplete_response_sizes")
    data = response["data"]
    samples = api.require_list(data["result"])
    if data["resultType"] != "vector" or len(samples) != 1:
        fail("incomplete_response_sizes")
    sample = samples[0]
    value = sample["value"]
    if (sample["metric"] != {"project_id": project} or not isinstance(value, list)
            or len(value) != 2 or type(value[0]) not in (float, int) or value[0] != end):
        fail("incomplete_response_sizes")
    raw = value[1]
    if (not isinstance(raw, str) or len(raw) > 64
            or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]{1,3})?", raw)):
        fail("invalid_response_size")
    size = Decimal(raw)
    if not math.isfinite(float(size)) or (size and not float(size)):
        fail("invalid_response_size")
    return int(size) if size == size.to_integral_value() else size


def artifacts(client, repository, now):
    path = f"/repos/{repository}/actions/artifacts"
    seen = set()
    total = None
    sizes = []
    for page in range(1, api.MAX_REQUESTS + 1):
        data = client.get("github", path, {"per_page": 100, "page": page})
        count = native.integer(data["total_count"])
        if total is None:
            total = count
        if count != total:
            fail("inventory_changed_during_pagination")
        rows = api.require_list(data["artifacts"])
        if len(rows) != min(100, total - len(seen)):
            fail("incomplete_inventory")
        for item in rows:
            identity = native.integer(item["id"])
            if identity in seen or type(item["expired"]) is not bool:
                fail("invalid_artifact")
            seen.add(identity)
            if not item["expired"]:
                if not native.timestamp(item["created_at"]) <= now < native.timestamp(
                    item["expires_at"]
                ):
                    fail("inventory_changed_during_pagination")
                sizes.append(native.integer(item["size_in_bytes"]))
        if len(seen) == total:
            return len(sizes), sum(sizes)
    fail("request_budget_exhausted")


def deployment_activity(row, project, start, now):
    item = cf.deployment(row, project)
    created = cf.timestamp(item["created_on"])
    if cf.timestamp(item["modified_on"]) < start:
        return {"id": item["id"], "kind": None}
    trigger = cf.text(row["deployment_trigger"]["type"])
    stages = [stage for stage in api.require_list(row["stages"]) if stage["name"] == "build"]
    if len(stages) > 1 or created > now:
        fail("invalid_build_history")
    stage = stages[0] if stages else {}
    started = stage.get("started_on")
    if started is not None:
        when = cf.timestamp(started)
        if trigger == "ad_hoc" or item["is_skipped"] or not created <= when <= now:
            fail("invalid_build_history")
        kind = "started" if when >= start else None
    elif created < start:
        kind = None
    elif stage and stage.get("status") not in ("idle", "skipped"):
        kind = "other"
    elif item["is_skipped"]:
        kind = "skipped"
    elif trigger == "ad_hoc":
        kind = "direct"
    else:
        kind = "other"
    return {"id": item["id"], "kind": kind}


def pages_activity(client_factory, account, now):
    path = f"/client/v4/accounts/{account}/pages/projects"
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    client = client_factory()
    projects = cf.paginated(client, path, cf.project, per_page=10)
    if len({item["name"] for item in projects}) != len(projects):
        fail("duplicate_project_name")
    counts = dict.fromkeys(("started", "skipped", "direct", "other"), 0)
    for project in projects:
        scoped = client_factory()
        base = f"{path}/{project['name']}"
        rows = cf.paginated(
            scoped, base + "/deployments",
            lambda row, target=project: deployment_activity(row, target, start, now),
            per_page=pages_target.DEPLOYMENTS_PER_PAGE, plan_requests=True,
        )
        if cf.project(pages_target.read_project(scoped, base)) != project:
            fail("inventory_changed_during_pagination")
        for row in rows:
            if row["kind"]:
                counts[row["kind"]] += 1
    after = cf.paginated(client, path, cf.project, per_page=10)
    if sorted(after, key=lambda p: p["id"]) != sorted(projects, key=lambda p: p["id"]):
        fail("inventory_changed_during_pagination")
    return counts


def collect(env, now, fragments, checks, partial, *, response_sizes=False):
    def run(name, action):
        try:
            fragments[name] = action()
        except api.ProbeError as error:
            checks.append({"check": name, "status": str(error)})
        except (KeyError, ValueError, AttributeError, TypeError, IndexError, OverflowError):
            checks.append({"check": name, "status": "invalid_shape"})

    identity = fragments.get("firebase_identity_and_spark")
    project = identity["project"] if identity else partial.get("verified_project")
    if project:
        run("daily_quota", lambda: firestore_quota(api.Client(env), project, now))
    if response_sizes:
        if project:
            run("response_sizes", lambda: firestore_response_sizes(api.Client(env), project, now))
        else:
            checks.append({"check": "response_sizes", "status": "missing_verified_database"})
    cache = fragments.get("github_cache_usage")
    if cache:
        run("artifacts", lambda: artifacts(api.Client(env), cache["scope"], now))
    run("pages_activity", lambda: pages_activity(
        lambda: api.Client(env), api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}"), now
    ))
