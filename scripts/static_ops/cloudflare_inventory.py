"""Private, bounded Cloudflare inventories, never plan or quota evidence.

Pagination consistency covers only the returned inventory. These APIs do not prove
deleted-build retention, quota accounting, or account-wide billing controls.
"""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime

try:
    from . import probe_providers as api
except ImportError:
    import probe_providers as api

PAGE_SIZE = 20


def fail(code):
    raise api.ProbeError(code)


def text(value, pattern=r"[^\x00-\x1f\x7f]{1,256}"):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        fail("invalid_inventory_field")
    return value


def integer(value):
    if type(value) is not int or not 0 <= value <= 2**63 - 1:
        fail("invalid_page_metadata")
    return value


def timestamp(value):
    """Keep native timestamps; never replace a missing observation with now."""
    if not isinstance(value, str):
        fail("invalid_inventory_timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            fail("invalid_inventory_timestamp")
        return parsed.astimezone(UTC)
    except (ValueError, OverflowError):
        fail("invalid_inventory_timestamp")


def envelope(response, page, *, allow_empty=False):
    """Require explicit counts instead of treating omitted metadata as complete."""
    if not isinstance(response, dict) or response.get("success") is not True:
        fail("invalid_inventory_response")
    if response.get("errors") or response.get("error"):
        fail("provider_error")
    rows = response.get("result")
    info = response.get("result_info")
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        fail("invalid_inventory_response")
    if not isinstance(info, dict):
        fail("missing_page_metadata")
    counts = {key: integer(info.get(key)) for key in ("page", "per_page", "count", "total_count")}
    if (
        counts["page"] != page or counts["per_page"] < 1
        or counts["count"] != len(rows) or len(rows) > counts["per_page"]
        or len(rows) > counts["total_count"]
    ):
        fail("inconsistent_page_metadata")
    if not rows and not allow_empty:
        fail("no_data")
    return rows, info, counts


def paginated(
    client, path, normalize, *, per_page=PAGE_SIZE, plan_requests=False, allow_empty=False,
    observe_oversized_page=False,
):
    """Read every declared Pages page; reject gaps, repeats and observed drift.

    A lower-bound observer may opt into validating rows of the already-returned
    oversized first page before the same budget failure. Never fetch another
    page or return an incomplete inventory as complete.
    """
    result = []
    ids = set()
    expected = None
    page = 1
    while True:
        response = client.get("cloudflare", path, {"page": page, "per_page": per_page})
        rows, info, counts = envelope(response, page, allow_empty=allow_empty)
        total_pages = integer(info.get("total_pages"))
        if not rows:
            if (page != 1 or counts["per_page"] != per_page
                    or counts["total_count"] != 0 or total_pages != 0):
                fail("inconsistent_page_metadata")
            if plan_requests:
                client.plan_inventory(1)  # Final Project reread only.
            return []
        if (
            not page <= total_pages
            or counts["per_page"] != per_page
            or not total_pages <= counts["total_count"] <= total_pages * per_page
        ):
            fail("inconsistent_page_metadata")
        oversized = not plan_requests and total_pages > api.MAX_REQUESTS
        if oversized and not observe_oversized_page:
            fail("request_budget_exhausted")
        snapshot = (counts["total_count"], total_pages, counts["per_page"])
        if expected is not None and snapshot != expected:
            fail("inventory_changed_during_pagination")
        if plan_requests:
            # Before trusting a larger request plan, require exact, full pages.
            if total_pages != (counts["total_count"] + per_page - 1) // per_page:
                fail("inconsistent_page_metadata")
            if len(rows) != min(per_page, counts["total_count"] - (page - 1) * per_page):
                fail("incomplete_inventory")
            if expected is None:
                # N - 1 unread pages plus the final Project reread. Never replan.
                client.plan_inventory(total_pages)
        expected = snapshot
        for row in rows:
            item = normalize(row)
            if item["id"] in ids:
                fail("duplicate_inventory_id")
            ids.add(item["id"])
            result.append(item)
        if len(result) > counts["total_count"]:
            fail("inconsistent_page_metadata")
        if oversized:
            # The observer has seen validated rows from the response we already
            # received. The original request plan is unchanged.
            fail("request_budget_exhausted")
        if page == total_pages:
            if len(result) != counts["total_count"]:
                fail("incomplete_inventory")
            return result
        page += 1


def project(row):
    """Discard build config, environment variables, source metadata and tokens."""
    return {"id": text(row.get("id")), "name": text(row.get("name"), r"[a-z0-9][a-z0-9-]{0,255}")}


def deployment(row, identity):
    if row.get("project_id") != identity["id"] or row.get("project_name") != identity["name"]:
        fail("invalid_deployment_scope")
    created = timestamp(row.get("created_on"))
    modified = timestamp(row.get("modified_on"))
    if modified < created:
        fail("invalid_inventory_timestamp")
    if (
        row.get("environment") not in ("production", "preview")
        or type(row.get("is_skipped")) is not bool
    ):
        fail("invalid_deployment_shape")
    return {
        "id": text(row.get("id")), "project_id": identity["id"],
        "created_on": created.isoformat(), "modified_on": modified.isoformat(),
        "environment": row["environment"], "is_skipped": row["is_skipped"],
    }


def pages_inventory(client, account):
    """Return retained deployments, including preview/skipped, without counting builds."""
    account = text(account, r"[a-f0-9]{32}")
    path = f"/client/v4/accounts/{account}/pages/projects"
    projects = paginated(client, path, project, per_page=10)
    if len({item["name"] for item in projects}) != len(projects):
        fail("duplicate_project_name")
    for item in projects:
        item["deployments"] = paginated(
            client, f"{path}/{item['name']}/deployments",
            lambda row, identity=item: deployment(row, identity),
        )
    return {"account": account, "coverage": "retained_inventory_not_quota", "projects": projects}


def subscription(row):
    """Validate an explicit contract record without inferring product or Free status."""
    rate = row.get("rate_plan")
    if not isinstance(rate, dict):
        fail("invalid_subscription_shape")
    price = row.get("price")
    if (
        type(price) not in (int, float) or price < 0
        or (type(price) is float and not math.isfinite(price))
    ):
        fail("invalid_subscription_price")
    start = timestamp(row.get("current_period_start"))
    end = timestamp(row.get("current_period_end"))
    if end <= start:
        fail("invalid_inventory_timestamp")
    if row.get("frequency") not in ("weekly", "monthly", "quarterly", "yearly"):
        fail("invalid_subscription_shape")
    if row.get("state") not in (
        "Trial", "Provisioned", "Paid", "AwaitingPayment", "Cancelled", "Failed", "Expired",
    ):
        fail("invalid_subscription_shape")
    if rate.get("id") not in (
        "free", "lite", "pro", "pro_plus", "business", "enterprise", "partners_free",
        "partners_pro", "partners_business", "partners_enterprise",
    ):
        fail("unsupported_rate_plan")
    if any(type(rate.get(key)) is not bool for key in ("externally_managed", "is_contract")):
        fail("invalid_subscription_shape")
    sets = rate.get("sets")
    if not isinstance(sets, list):
        fail("invalid_subscription_shape")
    return {
        "id": text(row.get("id"), r"[^\x00-\x1f\x7f]{1,32}"),
        "currency": text(row.get("currency")), "price": price,
        "current_period_start": start.isoformat(), "current_period_end": end.isoformat(),
        "frequency": row["frequency"], "state": row["state"],
        "rate_plan": {
            "id": rate["id"], "currency": text(rate.get("currency")),
            "scope": text(rate.get("scope")), "public_name": text(rate.get("public_name")),
            "externally_managed": rate["externally_managed"], "is_contract": rate["is_contract"],
            "sets": [text(value) for value in sets],
        },
    }


SUBSCRIPTION_STATES = {
    "Trial", "Provisioned", "Paid", "AwaitingPayment", "Cancelled", "Failed", "Expired",
}
SUBSCRIPTION_RATE_IDS = {
    "free", "lite", "pro", "pro_plus", "business", "enterprise", "partners_free",
    "partners_pro", "partners_business", "partners_enterprise",
}


def observe_subscription_metadata(response, diagnostics):
    """Distinguish absent optional contract evidence from malformed responses."""
    if (not isinstance(response, dict) or response.get("success") is not True
            or not isinstance(response.get("result"), list)):
        fail("invalid_inventory_response")
    if "errors" in response and not isinstance(response["errors"], list):
        fail("invalid_inventory_response")
    if "messages" in response and not isinstance(response["messages"], list):
        fail("invalid_inventory_response")
    if response.get("errors") or response.get("error"):
        fail("provider_error")
    rows = response["result"]
    missing_fields = False
    unsupported_rate = False
    unsupported_frequency = False
    auxiliary_issues = set()
    ids = set()

    def unknown_aux(field):
        auxiliary_issues.add(field)
        # Only fixed, non-sensitive field names are retained.
        diagnostics["subscription_auxiliary_fields"] = sorted(auxiliary_issues)

    def auxiliary_text(field, value):
        try:
            return text(value)
        except api.ProbeError:
            unknown_aux(field)
            return None

    for row in rows:
        if not isinstance(row, dict):
            fail("invalid_subscription_record_type")
        # All official subscription fields are optional. An empty object has
        # no usable contract evidence, but does not make the envelope malformed.
        complete_keys = {
            "id", "currency", "price", "current_period_start", "current_period_end",
            "frequency", "state", "rate_plan",
        }
        missing_fields |= not complete_keys <= row.keys()
        if "id" in row:
            identity = text(row["id"], r"[^\x00-\x1f\x7f]{1,32}")
            if identity in ids:
                fail("duplicate_inventory_id")
            ids.add(identity)
        if "currency" in row:
            auxiliary_text("currency", row["currency"])
        if "price" in row:
            price = row["price"]
            if (type(price) not in (int, float) or price < 0
                    or (type(price) is float and not math.isfinite(price))):
                fail("invalid_subscription_price")
        start = timestamp(row["current_period_start"]) if "current_period_start" in row else None
        end = timestamp(row["current_period_end"]) if "current_period_end" in row else None
        if start is not None and end is not None and end <= start:
            fail("invalid_inventory_timestamp")
        if "state" in row:
            if not isinstance(row["state"], str):
                fail("invalid_subscription_state_type")
            if row["state"] not in SUBSCRIPTION_STATES:
                fail("invalid_subscription_state_enum")
        if "price" in row and row["price"] > 0:
            if "state" not in row:
                diagnostics["positive_subscription_state_unknown"] = True
            elif row["state"] in {"Provisioned", "Paid", "AwaitingPayment"}:
                diagnostics["positive_subscription"] = True

        # Renewal and rate-plan descriptors are not inputs to the positive
        # price/active-state monitor. Preserve their uncertainty without
        # preventing inspection of later records or altering the strict gate.
        if "frequency" in row:
            if not isinstance(row["frequency"], str):
                unknown_aux("frequency")
            elif row["frequency"] not in ("weekly", "monthly", "quarterly", "yearly"):
                unsupported_frequency = True
        if "rate_plan" in row:
            rate = row["rate_plan"]
            if not isinstance(rate, dict):
                unknown_aux("rate_plan")
                continue
            missing_fields |= not {
                "id", "currency", "scope", "public_name",
                "externally_managed", "is_contract", "sets",
            } <= rate.keys()
            if "id" in rate:
                rate_id = auxiliary_text("rate_plan.id", rate["id"])
                if rate_id is not None:
                    unsupported_rate |= rate_id not in SUBSCRIPTION_RATE_IDS
            for key in ("currency", "scope", "public_name"):
                if key in rate:
                    auxiliary_text("rate_plan." + key, rate[key])
            for key in ("externally_managed", "is_contract"):
                if key in rate and type(rate[key]) is not bool:
                    unknown_aux("rate_plan." + key)
            if "sets" in rate:
                if not isinstance(rate["sets"], list):
                    unknown_aux("rate_plan.sets")
                else:
                    for value in rate["sets"]:
                        auxiliary_text("rate_plan.sets", value)

    info = response.get("result_info")
    if "result_info" in response and not isinstance(info, dict):
        fail("invalid_page_metadata")
    counts = {}
    if info is not None:
        counts = {key: integer(info[key]) for key in (
            "page", "per_page", "count", "total_count", "total_pages",
        ) if key in info}
        if (counts.get("page", 1) != 1
                or counts.get("per_page", max(1, len(rows))) < max(1, len(rows))
                or counts.get("count", len(rows)) != len(rows)
                or counts.get("total_count", len(rows)) < len(rows)
                or counts.get("total_pages", 1) < int(bool(rows))):
            fail("inconsistent_page_metadata")
        if "total_count" in counts and "total_pages" in counts:
            if (counts["total_pages"] > 1) != (counts["total_count"] > len(rows)):
                fail("inconsistent_page_metadata")
        if {"total_count", "per_page"} <= counts.keys():
            if len(rows) != min(counts["total_count"], counts["per_page"]):
                fail("inconsistent_page_metadata")
        if {"total_count", "total_pages", "per_page"} <= counts.keys():
            expected = (counts["total_count"] + counts["per_page"] - 1) // counts["per_page"]
            if counts["total_pages"] not in ({0, 1} if expected == 0 else {expected}):
                fail("inconsistent_page_metadata")
        if not rows and (
            counts.get("total_count", 0) > 0 or counts.get("total_pages", 1) > 1
        ):
            fail("incomplete_inventory")
    if counts.get("total_count", len(rows)) > len(rows) or counts.get("total_pages", 1) > 1:
        fail("unsupported_subscription_pagination")
    if not {"page", "per_page", "count", "total_count"} <= counts.keys():
        fail("subscription_metadata_unavailable")
    if not rows:
        fail("no_data")
    if missing_fields:
        fail("subscription_fields_unavailable")
    if auxiliary_issues:
        fail("subscription_auxiliary_unavailable")
    if unsupported_rate:
        fail("unsupported_rate_plan")
    if unsupported_frequency:
        fail("subscription_frequency_unavailable")


def subscriptions_inventory(client, account, *, monitor_diagnostics=None):
    """Accept only explicit single-page coverage without extra requests."""
    account = text(account, r"[a-f0-9]{32}")
    response = client.get("cloudflare", f"/client/v4/accounts/{account}/subscriptions")
    if monitor_diagnostics is not None:
        observe_subscription_metadata(response, monitor_diagnostics)
    rows, info, counts = envelope(response, 1)
    if counts["total_count"] != len(rows):
        fail("unsupported_subscription_pagination")
    if "total_pages" in info and integer(info["total_pages"]) != 1:
        fail("inconsistent_page_metadata")
    records = [subscription(row) for row in rows]
    if len({row["id"] for row in records}) != len(records):
        fail("duplicate_inventory_id")
    return {
        "account": account, "coverage": "subscription_inventory_not_plan", "subscriptions": records,
    }
