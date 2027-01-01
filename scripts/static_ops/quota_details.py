"""Collect optional free-tier detail totals for local operator inspection."""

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


def firestore_quota(client, project, now, *, partial=None):
    start = now.astimezone(native.PACIFIC).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).astimezone(UTC)
    end = now.replace(second=0, microsecond=0) - timedelta(minutes=4)
    if end <= start:
        fail("quota_not_visible")
    results = {}
    rejected = set()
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

        def validate(row, labels, op, key, kind, metric, usage):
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

        for row in api.require_list(data.get("timeSeries", [])):
            labels = row["metric"]["labels"]
            op = operations.get(labels["quota_metric"])
            if not op:
                continue
            key = f"firestore_{op}s"
            try:
                validate(row, labels, op, key, kind, metric, usage)
            except (api.ProbeError, KeyError, ValueError, TypeError, AttributeError, OverflowError):
                if partial is None:
                    raise
                rejected.add(key)
    daily = {
        key: {"used": values["rate/net_usage"], "observed_at": end.isoformat()}
        for key, values in results.items() if key not in rejected and len(values) == 2
    }
    if rejected:
        partial["validated_daily"] = daily
        fail("invalid_quota_series")
    return daily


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
        rows = data["artifacts"]
        if not isinstance(rows, list):
            fail("invalid_shape")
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



def cloudflare_billing_history(client, account, now, *, monitor=False, diagnostics=None):
    """Account-wide billing events, not an estimate of current unbilled usage."""
    start = now.astimezone(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    path = f"/client/v4/accounts/{account}/billing/history"
    seen = set()
    total = None
    pagination = None
    currencies = {}
    invoices = {}
    invoice_ids = set()
    paid_invoice = False
    other = 0
    for page in range(1, api.MAX_REQUESTS + 1):
        service = "cloudflare" if monitor else "cloudflare_billing"
        data = client.get(service, path, {"page": page, "per_page": 50})
        if data.get("success") is not True or data.get("errors"):
            fail("provider_error")
        meta = data.get("result_info")
        rows = data.get("result")
        if not isinstance(meta, dict) or not isinstance(rows, list):
            fail("incomplete_inventory")
        if (native.integer(meta["page"]) != page or native.integer(meta["per_page"]) != 50
                or len(rows) > 50):
            fail("incomplete_inventory")
        mode = "count" if "total_count" in meta else "next_page"
        if pagination is None:
            pagination = mode
        if pagination != mode:
            fail("inventory_changed_during_pagination")
        if mode == "count":
            count = native.integer(meta["total_count"])
            if total is None:
                total = count
            if total != count or total < len(seen):
                fail("inventory_changed_during_pagination")
            if (native.integer(meta["count"]) != len(rows)
                    or len(rows) != min(50, total - len(seen))):
                fail("incomplete_inventory")
            more = len(seen) + len(rows) < total
            if "next_page" in meta and meta["next_page"] is not more:
                fail("incomplete_inventory")
        else:
            more = meta.get("next_page")
            if type(more) is not bool or (more and len(rows) != 50):
                fail("incomplete_inventory")
        for row in rows:
            identity = row["id"]
            if not isinstance(identity, str) or not identity.strip() or identity in seen:
                fail("invalid_billing_event")
            seen.add(identity)
            occurred = native.timestamp(row["occurred_at"])
            if occurred.tzinfo is None or occurred > now:
                fail("invalid_billing_event")
            if occurred < start:
                continue
            kind = row["type"]
            if not isinstance(kind, str) or not kind.strip():
                fail("invalid_billing_event")
            if kind not in {"charge", "invoice"}:
                other += 1
                continue
            currency = row["currency"]
            status = row["status"]
            if (not isinstance(currency, str) or len(currency) != 3
                    or not currency.isascii() or not currency.isalpha()
                    or not isinstance(status, str) or not status.strip()):
                fail("invalid_billing_event")
            currency = currency.upper()
            if kind == "invoice":
                invoice = row.get("invoice_id")
                if not isinstance(invoice, str) or not invoice.strip() or invoice in invoice_ids:
                    fail("invalid_billing_event")
                invoice_ids.add(invoice)
            amounts = []
            keys = ("amount", "amount_to_pay") if kind == "charge" else (
                "amount_to_pay", "amount_remaining"
            )
            for key in keys:
                value = row.get(key)
                if type(value) not in (int, float):
                    fail("invalid_billing_event")
                amount = Decimal(str(value))
                if not amount.is_finite() or amount < 0:
                    fail("invalid_billing_event")
                amounts.append(amount)
            if monitor:
                # Gross charges may be fully discounted; do not alert on nominal
                # amount when the provider reports zero due.
                positive_due = amounts[1] > 0 or (kind == "invoice" and amounts[0] > 0)
                if diagnostics is not None and positive_due:
                    diagnostics["positive_bill"] = True
                paid_invoice |= kind == "invoice" and status == "paid" and amounts[1] == 0
                continue
            if kind == "charge":
                result = currencies.setdefault(currency, {"events": 0, "amount": Decimal(0),
                                                          "amount_to_pay": Decimal(0)})
            else:
                result = invoices.setdefault(currency, {"events": 0, "amount_to_pay": Decimal(0),
                                                        "amount_remaining": Decimal(0)})
            result["events"] += 1
            for key, amount in zip(keys, amounts, strict=True):
                result[key] += amount
        if not more:
            if monitor:
                return paid_invoice
            return {"month": start.strftime("%Y-%m"), "currencies": currencies,
                    "invoices": invoices, "other_events": other, "history_count": len(seen)}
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
    projects = cf.paginated(client, path, cf.project, per_page=10, allow_empty=True)
    if len({item["name"] for item in projects}) != len(projects):
        fail("duplicate_project_name")
    counts = dict.fromkeys(("started", "skipped", "direct", "other"), 0)
    for project in projects:
        scoped = client_factory()
        base = f"{path}/{project['name']}"
        rows = cf.paginated(
            scoped, base + "/deployments",
            lambda row, target=project: deployment_activity(row, target, start, now),
            per_page=pages_target.DEPLOYMENTS_PER_PAGE, plan_requests=True, allow_empty=True,
        )
        if cf.project(pages_target.read_project(scoped, base)) != project:
            fail("inventory_changed_during_pagination")
        for row in rows:
            if row["kind"]:
                counts[row["kind"]] += 1
    after = cf.paginated(client_factory(), path, cf.project, per_page=10, allow_empty=True)
    if sorted(after, key=lambda p: p["id"]) != sorted(projects, key=lambda p: p["id"]):
        fail("inventory_changed_during_pagination")
    return counts


def collect(env, now, fragments, checks, partial):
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
    run("cloudflare_billing_history", lambda: cloudflare_billing_history(
        api.Client(env), api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}"), now
    ))
    run("pages_activity", lambda: pages_activity(
        lambda: api.Client(env), api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}"), now
    ))
