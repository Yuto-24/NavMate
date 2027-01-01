"""Fresh native collection -> mode-specific evidence validation -> redacted verdict.

This entrypoint never accepts a report, a report path, or an operator-report fallback.
Provider fragments and normalized billing quantities stay in process memory. Native
adapters that cannot yet establish a required fact keep the gate BLOCKED.
"""

from __future__ import annotations

import argparse
import json
import os
import re
from datetime import UTC, datetime

try:
    from . import collect_providers as native
    from . import operations, quota_details, quota_summary, verify_limits
except ImportError:
    import collect_providers as native
    import operations
    import quota_details
    import quota_summary
    import verify_limits


PUBLICATION_METRICS = frozenset({
    "pages_builds", "workers_requests", "firestore_reads", "firestore_writes",
    "firestore_deletes", "firestore_storage_bytes", "firestore_outbound_bytes",
    "actions_storage_gb_hours", "actions_cache_storage_bytes",
})
PUBLICATION_PLAN_FIELDS = frozenset({
    "cloudflare", "workers", "firebase", "github_runner", "automatic_billing",
})


METRICS = PUBLICATION_METRICS - {"actions_storage_gb_hours", "actions_cache_storage_bytes"}
PLAN_FIELDS = PUBLICATION_PLAN_FIELDS - {"github_runner"}

def assemble(plans, plan_observations, metrics, scopes, limits, now, *, publication=False):
    """Validate a complete in-memory collection; never renew native timestamps.

    Only native adapters call this boundary in production. Arguments are also useful
    for offline tests of composition; the CLI has no JSON/file/report input surface.
    """
    plan_fields = PUBLICATION_PLAN_FIELDS if publication else PLAN_FIELDS
    metric_fields = PUBLICATION_METRICS if publication else METRICS
    sources = verify_limits.SOURCES if publication else verify_limits.MONITOR_SOURCES
    verified_limits = verify_limits.LIMITS if publication else verify_limits.MONITOR_LIMITS
    if set(plans) != plan_fields or set(plan_observations) != plan_fields:
        raise ValueError("incomplete_plan_collection")
    if set(metrics) != metric_fields:
        raise ValueError("incomplete_metric_collection")
    if limits.get("status") != "OK" or limits.get("limits") != verified_limits:
        raise ValueError("unverified_official_limits")
    checks = limits.get("checks", [])
    if (
        len(checks) != len(sources)
        or {check.get("source") for check in checks} != set(sources)
        or any(
            check.get("status") != "verified"
            or check.get("url") != sources.get(check.get("source"))
            or not re.fullmatch(r"[0-9a-f]{64}", check.get("sha256", ""))
            for check in checks
        )
    ):
        raise ValueError("incomplete_official_limits")
    for name, limit in limits["limits"].items():
        if metrics[name].get("limit") != limit:
            raise ValueError("metric_limit_differs_from_verified_source")
    observed = [operations.instant(value) for value in plan_observations.values()]
    # Checking every source prevents a fresh source from hiding a future timestamp.
    if any(value > now for value in observed):
        raise ValueError("future_plan_observation")
    report = {
        "schema_version": 2 if publication else 3,
        "plans": dict(plans),
        "plans_observed_at": min(observed).isoformat(),
        "limits_checked_at": limits["limits_checked_at"],
        "scopes": dict(scopes),
        "metrics": metrics,
    }
    return operations.quota(report, now, scopes, publication=publication, collected=True)


def evaluate(env, now, *, client=None, limits_client=None, publication=False, clock=None,
             summary=False):
    """Attempt independent sources and expose fixed statuses only, even on failure."""
    partial = {} if summary else None
    diagnostics = {} if summary else None
    if summary and client is None:
        env = {key: env.get(key, "") for key in (
            "CLOUDFLARE_ACCOUNT_ID", "VITE_FIREBASE_PROJECT_ID",
            "STATIC_CLOUDFLARE_READ_TOKEN",
            "STATIC_GOOGLE_ACCESS_TOKEN", "STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT",
        )}
        client = native.api.Client(env, google_diagnostics=True)
        client.request_limit -= 1  # The workflow masks the Cloudflare account first.

    def daily(client, project, now):
        return quota_details.firestore_quota(client, project, now, partial=partial)

    invoice = False

    def collect_invoice():
        nonlocal invoice
        invoice = quota_summary.invoice_record(client, env, now, diagnostics)

    fragments, checks = native.collect_fragments(
        env, now, client, partial=partial, diagnostics=diagnostics,
        daily_quota=None if publication else daily,
        before_pages=collect_invoice if summary else None,
        include_github=publication,
    )
    limits = verify_limits.audit(now, limits_client, include_github=publication)
    plans = {}
    plan_observations = {}
    identity = fragments.get("firebase_identity_and_spark")
    if identity is not None:
        plans["firebase"] = identity["plan"]
        plan_observations["firebase"] = identity["observed_at"]
    names = PUBLICATION_METRICS if publication else METRICS
    metrics = {name: fragments[name] for name in names if name in fragments}
    cache = fragments.get("github_cache_configuration")
    if publication and cache is not None:
        metrics["actions_cache_storage_bytes"] = cache
    scopes = {
        "cloudflare_account": env.get("CLOUDFLARE_ACCOUNT_ID", ""),
        "firebase_project": env.get("VITE_FIREBASE_PROJECT_ID", ""),
    }
    if publication:
        scopes.update(github_owner=env.get("GITHUB_REPOSITORY_OWNER", ""),
                      github_repository=env.get("GITHUB_REPOSITORY", ""))
    # Reachability, missing counters and net-zero billing are not replacements for
    # these still-unverified native evidence mappings. No fabricated plan/zero is
    # supplied to assemble(), including in publication mode.
    missing = [
        "cloudflare_plans_and_account_coverage",
        "workers_quota_coverage",
        "firestore_outbound_current_audit",
    ]
    if publication:
        missing.extend(["github_public_standard_runner",
                        "github_owner_shared_allowance_and_billing_control",
                        "github_cache_accrued_billing"])
    # Requests can cross a provider reset or freshness boundary. Validate at the
    # end of collection without relabeling earlier observations as fresh evidence.
    evaluated_at = (clock or (lambda: datetime.now(UTC)))()
    if summary:
        errors = quota_summary.monitor_errors(
            now, evaluated_at, scopes, fragments, partial, checks, limits, diagnostics,
        )
        status = "BLOCKED" if errors else "OK"
        return status, quota_summary.render(
            status, now, evaluated_at, scopes, fragments, partial, checks, limits, invoice,
            diagnostics, errors,
        )
    try:
        if evaluated_at < now:
            raise ValueError("evaluation_clock_moved_backwards")
        assemble(
            plans, plan_observations, metrics, scopes, limits, evaluated_at,
            publication=publication,
        )
        status = "OK"
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        status = "BLOCKED"
    return {
        "status": status,
        "quota_status": "OK" if status == "OK" else "UNKNOWN",
        "gate": "publication" if publication else "monitor",
        "attempted_at": now.isoformat(),
        "evaluated_at": evaluated_at.isoformat(),
        "collection": checks,
        "official_limits": [
            {"source": check["source"], "status": check["status"]}
            for check in limits["checks"]
        ],
        "unresolved_evidence": missing,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--publication", action="store_true")
    mode.add_argument("--summary", action="store_true")
    args = parser.parse_args()
    if args.summary:
        try:
            status, markdown = evaluate(os.environ, datetime.now(UTC), summary=True)
        except Exception:
            status, markdown = "BLOCKED", "BLOCKED / UNKNOWN"
        print(markdown)
        raise SystemExit(0 if status == "OK" else 1)
    result = evaluate(os.environ, datetime.now(UTC), publication=args.publication)
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result["status"] == "OK" else 1)


if __name__ == "__main__":
    main()
