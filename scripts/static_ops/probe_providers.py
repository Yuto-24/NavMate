"""Read-only API capability probes, NOT a quota report or publication authorization.

Only fixed check names/statuses and the selected Pages target's safe identity leave this process.
Raw provider responses,
including owner-wide billing, stay in memory. Successful transport does not prove
quota completeness, included allowance, zero billing, or a Free/Spark plan.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import time
from datetime import UTC, datetime
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo

MAX_BYTES = 8 * 1024 * 1024
MAX_REQUESTS = 40
# Cloudflare's shared REST limit is 1,200 requests per 300-second window.
# Reserve one ordinary 40-request monitor run for concurrent account use.
PAGES_PROVIDER_WINDOW = 300
PAGES_PROVIDER_REQUESTS = 1200
PAGES_PROVIDER_RESERVE = MAX_REQUESTS
PAGES_MONITOR_REQUESTS = PAGES_PROVIDER_REQUESTS - 1 - PAGES_PROVIDER_RESERVE
PAGES_MIN_INTERVAL = PAGES_PROVIDER_WINDOW / PAGES_PROVIDER_REQUESTS
# Without verified provider headers, use at most one quarter of the published rate.
PAGES_UNVERIFIED_INTERVAL = 1.0
# static-monitor has a 600-second job timeout. Its official-limit audit can
# take 90 seconds; leave a further minute for checkout/auth and cleanup.
PAGES_COLLECTION_WINDOW = 600 - 90 - 60
HOSTS = {
    "cloudflare": "api.cloudflare.com",
    "cloudflare_billing": "api.cloudflare.com",
    "github": "api.github.com",
    "billing": "cloudbilling.googleapis.com",
    "firestore": "firestore.googleapis.com",
    "monitoring": "monitoring.googleapis.com",
    "firebase": "firebase.googleapis.com",
}
TOKEN_ENV = {
    "cloudflare": "STATIC_CLOUDFLARE_READ_TOKEN",
    "cloudflare_billing": "STATIC_CLOUDFLARE_BILLING_READ_TOKEN",
    "github": "STATIC_GITHUB_READ_TOKEN",
    "billing": "STATIC_GOOGLE_ACCESS_TOKEN",
    "firestore": "STATIC_GOOGLE_ACCESS_TOKEN",
    "monitoring": "STATIC_GOOGLE_ACCESS_TOKEN",
    "firebase": "STATIC_GOOGLE_ACCESS_TOKEN",
}
# These are unresolved evidence contracts, not exceptions that permit publication.
BLOCKERS = [
    "cloudflare_free_plan_and_account_build_coverage",
    "workers_all_requests_including_cached_and_rejected_coverage",
    "firestore_free_database_storage_and_complete_daily_usage",
    "firestore_outbound_counter_or_current_three_surface_audit",
    "github_storage_sku_and_shared_included_allowance",
    "github_automatic_billing_disabled",
    "official_limits_verified_renewal",
]
CHECKS = (
    "cloudflare_subscriptions",
    "cloudflare_billable_usage",
    "cloudflare_billing_history",
    "cloudflare_pages_projects",
    "cloudflare_worker_invocations",
    "cloudflare_worker_settings",
    "cloudflare_pages_target",
    "firebase_billing",
    "firestore_reads",
    "firestore_writes",
    "firestore_deletes",
    "firestore_storage",
    "firestore_metric_descriptors",
    "github_cache_usage",
    "github_cache_configuration",
    "github_billing_usage",
)


class ProbeError(Exception):
    """Only locally selected, non-secret codes may be emitted."""

    def __init__(self, code, *, summary_code=None):
        super().__init__(code)
        self.summary_code = summary_code or code


class RequestDeadlineExceeded(ProbeError):
    def __init__(self):
        super().__init__("request_budget_exhausted")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ProbeError("redirect_rejected")


def strict_json(raw: bytes) -> dict:
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ProbeError("duplicate_json_key")
            result[key] = value
        return result

    def constant(_):
        raise ProbeError("nonfinite_json")

    def decimal(value):
        result = float(value)
        if not math.isfinite(result):
            raise ProbeError("nonfinite_json")
        return result

    try:
        value = json.loads(
            raw, object_pairs_hook=pairs, parse_constant=constant, parse_float=decimal
        )
    except (ValueError, UnicodeError, RecursionError):
        raise ProbeError("invalid_json") from None
    if not isinstance(value, dict):
        raise ProbeError("invalid_shape")
    return value


GOOGLE_DENIALS = {
    ("googleapis.com", "SERVICE_DISABLED"): "google_service",
    ("googleapis.com", "USER_PROJECT_DENIED"): "google_permission",
    ("googleapis.com", "IAM_PERMISSION_DENIED"): "google_permission",
    ("iam.googleapis.com", "IAM_PERMISSION_DENIED"): "google_permission",
    ("googleapis.com", "BILLING_DISABLED"): "google_billing",
    ("googleapis.com", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"): "google_scope",
}
MAX_DENIAL_BYTES = 16 * 1024


def monitoring_message_code(path, message):
    target = re.fullmatch(
        r"/v3/projects/([a-z][a-z0-9-]{4,28}[a-z0-9])/(?:timeSeries|metricDescriptors)", path,
    )
    if target:
        if message in ("Billing account disabled", f"Billing check failed for project {target[1]}"):
            return "google_billing"
        if message == "Request had insufficient authentication scopes.":
            return "google_scope"
    return "google_denied"


def google_denial(response, clock, deadline, *, monitoring_path):
    unknown = "http_403"
    try:
        with response:
            raw = bytearray()
            while clock() < deadline and len(raw) <= MAX_DENIAL_BYTES:
                chunk = response.read1(MAX_DENIAL_BYTES + 1 - len(raw))
                if not chunk:
                    break
                raw.extend(chunk)
            if clock() >= deadline or len(raw) > MAX_DENIAL_BYTES:
                return unknown
        error = strict_json(raw)["error"]
        details = error.get("details", [])
        if (type(error["code"]) is not int or error["code"] != 403
                or error.get("status", "PERMISSION_DENIED") != "PERMISSION_DENIED"
                or not isinstance(details, list)):
            return unknown
        if monitoring_path and not details and error.get("status") == "PERMISSION_DENIED":
            return monitoring_message_code(monitoring_path, error.get("message"))
        info, = (item for item in details
                 if item["@type"] == "type.googleapis.com/google.rpc.ErrorInfo")
        if (monitoring_path and info["domain"] == "googleapis.com"
                and info["reason"] in ("CONSUMER_INVALID", "CONSUMER_SUSPENDED")):
            return "google_consumer"
        return GOOGLE_DENIALS.get((info["domain"], info["reason"]), unknown)
    except (ProbeError, HTTPException, OSError, ValueError, TypeError, KeyError, AttributeError):
        return unknown


def _rate_fields(value, keys):
    # Parse only documented numeric policy fields; never retain names outside
    # process memory or serialize raw response headers.
    if not isinstance(value, str) or not value or len(value) > 4096:
        return {}
    result = {}
    for item in value.split(","):
        parts = item.strip().split(";")
        name = parts[0].strip()
        if not re.fullmatch(r'"[A-Za-z0-9_.:-]{1,96}"', name) or name in result:
            return {}
        fields = {}
        for part in parts[1:]:
            match = re.fullmatch(r"\s*([a-z])\s*=\s*([0-9]{1,10})\s*", part)
            if not match or match[1] in fields:
                return {}
            fields[match[1]] = int(match[2])
        if set(fields) != set(keys):
            return {}
        result[name] = tuple(fields[k] for k in keys)
    return result


class PagesRateBudget:
    """In-memory pacing for a single provider-limited Pages scan."""

    def __init__(
        self, clock, sleep, deadline, rates, policies, observed_at, last_start, invalid=False,
    ):
        self.clock = clock
        self.sleep = sleep
        self.deadline = deadline
        self.rates = rates
        self.policies = policies
        self.observed_at = observed_at
        self.last_start = last_start
        self.invalid = invalid

    def observe(self, headers):
        getter = getattr(headers, "get", lambda *_: None)
        raw_rates = getter("Ratelimit")
        raw_policies = getter("Ratelimit-Policy")
        rates = _rate_fields(raw_rates, ("r", "t"))
        policies = _rate_fields(raw_policies, ("q", "w"))
        if (raw_rates is not None and not rates) or (raw_policies is not None and not policies):
            self.invalid = True
        if rates:
            now = self.clock()
            # Missing policies cannot erase their existing limits. Keep their
            # decremented capacity and original absolute reset times.
            self.rates = {
                **{name: (remaining, max(0, self.observed_at + reset - now))
                   for name, (remaining, reset) in self.rates.items()},
                **rates,
            }
            self.observed_at = now
        if policies:
            self.policies = {**self.policies, **policies}

    def consume(self):
        # Every attempted request may consume capacity, even without a response.
        self.rates = {name: (max(0, remaining - 1), reset)
                      for name, (remaining, reset) in self.rates.items()}

    def before(self):
        now = self.clock()
        if self.invalid:
            raise ProbeError("provider_rate_limit_unverified")
        interval = PAGES_MIN_INTERVAL if self.rates else PAGES_UNVERIFIED_INTERVAL
        for quota, window in self.policies.values():
            if quota < 1 or window < 1:
                raise ProbeError("provider_rate_limit_unverified")
            interval = max(interval, window / quota)
        for name, (remaining, reset) in self.rates.items():
            quota, window = self.policies.get(name, (
                PAGES_PROVIDER_REQUESTS, PAGES_PROVIDER_WINDOW,
            ))
            if quota < 1 or window < 1 or remaining > quota:
                raise ProbeError("provider_rate_limit_unverified")
            # Protect another ordinary monitor's room in the shared quota. For
            # smaller provider-specific limits, reserve at least one, up to 10%.
            reserve = min(PAGES_PROVIDER_RESERVE, max(1, quota // 10))
            if remaining <= reserve:
                raise ProbeError("provider_rate_limit_remaining")
            seconds = max(0, self.observed_at + reset - now)
            interval = max(interval, window / quota, seconds / (remaining - reserve))
        delay = max(0, self.last_start + interval - now) if self.last_start is not None else 0
        if now + delay >= self.deadline:
            raise RequestDeadlineExceeded()
        if delay:
            self.sleep(delay)
        if self.clock() >= self.deadline:
            raise RequestDeadlineExceeded()
        self.last_start = self.clock()
        self.consume()


class Client:
    def __init__(
        self, env, *, opener=None, clock=time.monotonic, sleep=time.sleep, public_cache=False,
        google_diagnostics=False,
    ):
        self.google_diagnostics = google_diagnostics
        self.public_cache = public_cache
        self.env = env
        self.opener = opener or build_opener(NoRedirect)
        self.clock = clock
        self.sleep = sleep
        self.started_at = clock()
        self.deadline = self.started_at + 180
        self.requests = 0
        self.request_limit = MAX_REQUESTS
        self.inventory_planned = False
        self.next_request_at = None
        self.pages_monitor = None
        self.cloudflare_throttled = False
        self.cloudflare_rates = {}
        self.cloudflare_policies = {}
        self.cloudflare_observed_at = self.clock()
        self.cloudflare_last_start = None
        self.cloudflare_rate_invalid = False

    def begin_pages_monitor(self):
        """Extend only the final read-only Pages scan; leave earlier probes unchanged."""
        if self.inventory_planned or self.pages_monitor is not None:
            raise ProbeError("invalid_inventory_budget")
        if self.cloudflare_throttled:
            raise ProbeError("http_429")
        self.deadline = min(self.clock() + PAGES_PROVIDER_WINDOW,
                            self.started_at + PAGES_COLLECTION_WINDOW)
        # Earlier attempts, including non-Cloudflare calls, count conservatively.
        # The separate account-masking call and a shared reserve are already deducted.
        self.request_limit = PAGES_MONITOR_REQUESTS
        self.pages_monitor = PagesRateBudget(
            self.clock, self.sleep, self.deadline, self.cloudflare_rates,
            self.cloudflare_policies, self.cloudflare_observed_at, self.cloudflare_last_start,
            self.cloudflare_rate_invalid,
        )

    def _observe_cloudflare_headers(self, headers):
        if self.pages_monitor is not None:
            self.pages_monitor.observe(headers)
            return
        # Record shared quota headers without delaying earlier probes.
        tracker = PagesRateBudget(
            self.clock, self.sleep, self.deadline, self.cloudflare_rates,
            self.cloudflare_policies, self.cloudflare_observed_at,
            self.cloudflare_last_start, self.cloudflare_rate_invalid,
        )
        tracker.observe(headers)
        self.cloudflare_rates = tracker.rates
        self.cloudflare_policies = tracker.policies
        self.cloudflare_observed_at = tracker.observed_at
        self.cloudflare_rate_invalid = tracker.invalid

    def plan_inventory(self, remaining_requests):
        """Reserve one validated inventory's remaining pages and final project read."""
        if (self.inventory_planned or self.pages_monitor is not None
                or type(remaining_requests) is not int
                or not 1 <= remaining_requests <= 2**63 - 1
                or self.requests > self.request_limit or self.clock() >= self.deadline):
            raise ProbeError("invalid_inventory_budget")
        self.inventory_planned = True
        self.request_limit = self.requests + remaining_requests
        # No fixed history ceiling: one 15-second response plus pacing per GET.
        # The first page fixes this finite plan; later metadata cannot extend it.
        self.deadline = self.clock() + remaining_requests * 15.5
        self.next_request_at = self.clock() + 0.5

    def get(self, service, path, query=None, *, graphql=None):
        if service == "cloudflare_billing":
            account = identifier(self.env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")
            if path != f"/client/v4/accounts/{account}/billing/history" or graphql is not None:
                raise ProbeError("invalid_scope")
        token = self.env.get(TOKEN_ENV[service], "")
        if service == "github" and not query and self.env.get("STATIC_ACTIONS_READ_TOKEN"):
            repo = self.env.get("GITHUB_REPOSITORY", "")
            if re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repo) and path in (
                f"/repos/{repo}/actions/cache/usage", f"/repos/{repo}/actions/cache/storage-limit",
            ):
                token = self.env["STATIC_ACTIONS_READ_TOKEN"]
        if not token and not (
            self.public_cache and service == "github" and not query
            and re.fullmatch(r"/repos/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+/actions/cache/usage", path)
        ):
            raise ProbeError("missing_credential")
        if (
            not path.startswith("/")
            or path.startswith("//")
            or urlsplit(path).query
            or urlsplit(path).fragment
            or any(c in path for c in ("\\", "\n", "\r"))
        ):
            raise ProbeError("invalid_path")
        if self.pages_monitor is not None:
            if self.cloudflare_throttled:
                raise ProbeError("http_429")
            account = identifier(self.env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")
            prefix = f"/client/v4/accounts/{account}/pages/projects"
            if (service != "cloudflare" or graphql is not None
                    or not (path == prefix or re.fullmatch(
                        re.escape(prefix) + r"/[a-z0-9][a-z0-9-]{0,255}/deployments", path))):
                raise ProbeError("invalid_scope")
            if (not isinstance(query, dict) or set(query) != {"page", "per_page"}
                    or type(query["page"]) is not int or query["page"] < 1
                    or query["per_page"] != (10 if path == prefix else 25)):
                raise ProbeError("invalid_scope")
            if self.requests >= self.request_limit:
                raise ProbeError("request_budget_exhausted")
            self.pages_monitor.before()
        self.requests += 1
        if self.requests > self.request_limit:
            raise ProbeError("request_budget_exhausted")
        if self.clock() >= self.deadline:
            raise RequestDeadlineExceeded()
        if self.next_request_at is not None:
            self.sleep(max(0, self.next_request_at - self.clock()))
            self.next_request_at = self.clock() + 0.5
        deadline = (min(self.deadline, self.clock() + 15)
                    if self.inventory_planned else self.deadline)
        if self.clock() >= deadline:
            raise RequestDeadlineExceeded()
        url = f"https://{HOSTS[service]}{path}"
        if query:
            url += "?" + urlencode(query)
        headers = {
            "Accept": "application/json",
            "Cache-Control": "no-cache",
            "User-Agent": "AutoNavLog-ProviderProbe/1.0",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if service == "firebase":
            project = identifier(
                self.env, "VITE_FIREBASE_PROJECT_ID", r"[a-z][a-z0-9-]{4,28}[a-z0-9]"
            )
            if path != f"/v1beta1/projects/{project}":
                raise ProbeError("invalid_scope")
            headers["X-Goog-User-Project"] = project
        if service == "monitoring" and self.env.get("STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT"):
            # Only Monitoring's API usage is billed to the dedicated consumer.
            # The resource path stays scoped to the monitored Spark project.
            project = identifier(
                self.env, "VITE_FIREBASE_PROJECT_ID", r"[a-z][a-z0-9-]{4,28}[a-z0-9]"
            )
            consumer = identifier(
                self.env, "STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT", r"[a-z][a-z0-9-]{4,28}[a-z0-9]"
            )
            if consumer == project or path not in (
                f"/v3/projects/{project}/metricDescriptors",
                f"/v3/projects/{project}/timeSeries",
            ):
                raise ProbeError("invalid_scope")
            headers["X-Goog-User-Project"] = consumer
        if service == "github":
            headers.update(Accept="application/vnd.github+json")
            headers["X-GitHub-Api-Version"] = "2026-03-10"
        body = None
        if graphql is not None:
            if service != "cloudflare" or path != "/client/v4/graphql":
                raise ProbeError("invalid_graphql_target")
            # Query is compiled below; no arbitrary mutation entrypoint in the CLI.
            if not graphql["query"].lstrip().startswith("query "):
                raise ProbeError("mutation_rejected")
            body = json.dumps(graphql).encode()
            headers["Content-Type"] = "application/json"
        cloudflare_rest = service == "cloudflare" and graphql is None
        if cloudflare_rest:
            self.cloudflare_last_start = self.clock()
        if service == "cloudflare" and self.pages_monitor is None:
            # Later response headers can refresh these estimates; errors cannot
            # silently restore capacity consumed by the preceding attempt.
            self.cloudflare_rates = {
                name: (max(0, remaining - 1), reset)
                for name, (remaining, reset) in self.cloudflare_rates.items()
            }
        try:
            with self.opener.open(
                Request(url, data=body, headers=headers),
                timeout=min(15, deadline - self.clock()),
            ) as response:
                if cloudflare_rest:
                    self._observe_cloudflare_headers(getattr(response, "headers", {}))
                if response.status == 429 and service == "cloudflare":
                    self.cloudflare_throttled = True
                    raise ProbeError("http_429")
                if response.status != 200:
                    raise ProbeError("unexpected_http_status")
                raw = bytearray()
                while True:
                    if self.clock() >= deadline:
                        raise RequestDeadlineExceeded()
                    chunk = response.read1(min(64 * 1024, MAX_BYTES + 1 - len(raw)))
                    if self.clock() >= deadline:
                        raise RequestDeadlineExceeded()
                    if not chunk:
                        break
                    raw.extend(chunk)
                    if len(raw) > MAX_BYTES:
                        raise ProbeError("response_too_large")
            result = strict_json(raw)
            if self.clock() >= deadline:
                raise RequestDeadlineExceeded()
        except HTTPError as error:
            if cloudflare_rest:
                self._observe_cloudflare_headers(getattr(error, "headers", {}))
            if service == "cloudflare" and error.code == 429:
                self.cloudflare_throttled = True
            # Never print the URL, reason, body or headers; these can contain secrets.
            if (self.google_diagnostics and error.code == 403
                    and service in {"firebase", "billing", "firestore", "monitoring"}):
                category = google_denial(
                    error, self.clock, deadline,
                    monitoring_path=path if service == "monitoring" else None,
                )
                raise ProbeError("http_403", summary_code=category) from None
            raise ProbeError(f"http_{error.code}") from None
        except (HTTPException, URLError, OSError, ValueError):
            raise ProbeError("transport_failed") from None
        if result.get("error") or result.get("errors") or result.get("success") is False:
            raise ProbeError("provider_error")
        return result


def identifier(env, key, pattern):
    value = env.get(key, "")
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ProbeError("missing_or_invalid_scope")
    return value


def require_list(value):
    if not isinstance(value, list):
        raise ProbeError("invalid_shape")
    if not value:
        raise ProbeError("no_data")
    return value


def check_cf_list(client, account, suffix):
    response = client.get("cloudflare", f"/client/v4/accounts/{account}/{suffix}")
    if response.get("success") is not True:
        raise ProbeError("invalid_shape")
    require_list(response.get("result"))
    # A list is diagnostic only: this probe does not claim complete pagination.
    return "reachable_not_evidence"


def check_billable_usage(client, account):
    response = client.get("cloudflare", f"/client/v4/accounts/{account}/billable/usage")
    if response.get("success") is not True:
        raise ProbeError("invalid_shape")
    for row in require_list(response.get("result")):
        if row["BillingAccountId"] != account:
            raise ProbeError("invalid_scope")
        quantity = row["ConsumedQuantity"]
        if (
            type(quantity) not in (int, float) or quantity < 0
            or (isinstance(quantity, float) and not math.isfinite(quantity))
            or any(not isinstance(row[key], str) or not row[key].strip()
                   for key in ("ConsumedUnit", "x_BillableMetricId", "ChargePeriodStart",
                               "ChargePeriodEnd"))
        ):
            raise ProbeError("invalid_shape")
    return "reachable_not_evidence"


def check_billing_history(client, account):
    response = client.get(
        "cloudflare_billing", f"/client/v4/accounts/{account}/billing/history",
        {"page": 1, "per_page": 1},
    )
    if response.get("success") is not True:
        raise ProbeError("invalid_shape")
    rows = require_list(response.get("result"))
    if len(rows) != 1:
        raise ProbeError("invalid_shape")
    row = rows[0]
    if any(not isinstance(row[key], str) or not row[key].strip()
           for key in ("invoice_id", "status", "currency", "occurred_at")):
        raise ProbeError("invalid_shape")
    try:
        if datetime.fromisoformat(row["occurred_at"]).tzinfo is None:
            raise ProbeError("invalid_shape")
    except ValueError:
        raise ProbeError("invalid_shape") from None
    keys = ("amount_to_pay", "amount_remaining") if row.get("type") == "invoice" else (
        "amount", "amount_to_pay"
    )
    for key in keys:
        value = row.get(key)
        if type(value) is not int and (type(value) is not float or not math.isfinite(value)):
            raise ProbeError("invalid_shape")
    return "reachable_not_evidence"


def utc_observation_time(now):
    """Use the same UTC observation window for analytics and capability checks."""
    if not isinstance(now, datetime) or now.tzinfo is None or now.utcoffset() is None:
        raise ProbeError("invalid_observation_time")
    try:
        return now.astimezone(UTC)
    except (ValueError, OverflowError):
        raise ProbeError("invalid_observation_time") from None


def worker_invocations(client, account, now):
    now = utc_observation_time(now)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    query = """query ProbeWorkers($account: string, $start: string, $end: string) {
      viewer { accounts(filter: {accountTag: $account}) {
        workersInvocationsAdaptive(limit: 1,
          filter: {datetime_geq: $start, datetime_leq: $end}) { sum { requests } }
      } }
    }"""
    response = client.get(
        "cloudflare",
        "/client/v4/graphql",
        graphql={
            "query": query,
            "variables": {
                "account": account,
                "start": start,
                "end": now.isoformat(),
            },
        },
    )
    accounts = response["data"]["viewer"]["accounts"]
    if not isinstance(accounts, list):
        raise ProbeError("invalid_shape")
    if not accounts:
        raise ProbeError("accounts_empty")
    if len(accounts) != 1:
        raise ProbeError("ambiguous_scope")
    invocations = accounts[0]["workersInvocationsAdaptive"]
    if not isinstance(invocations, list):
        raise ProbeError("invalid_shape")
    if not invocations:
        raise ProbeError("invocations_empty")
    if len(invocations) != 1 or not isinstance(invocations[0], dict):
        raise ProbeError("invalid_shape")
    summary = invocations[0].get("sum")
    if not isinstance(summary, dict):
        raise ProbeError("invalid_shape")
    requests = summary.get("requests")
    if (
        type(requests) not in (int, float) or requests < 0
        or (type(requests) is float and not math.isfinite(requests))
    ):
        raise ProbeError("invalid_shape")
    return {
        "scope": account,
        "start": start,
        "queried_at": now.isoformat(),
        "requests": requests,
    }


def check_workers(client, account, now):
    worker_invocations(client, account, now)
    # Invocation analytics does not by itself establish cached/rejected coverage.
    return "reachable_not_evidence"


def check_worker_settings(client, account, now):
    """Inspect one dataset's capabilities without returning limits or usage."""
    now = utc_observation_time(now)
    response = client.get(
        "cloudflare", "/client/v4/graphql",
        graphql={
            "query": """query ProbeWorkerSettings($account: string) {
              viewer { accounts(filter: {accountTag: $account}) {
                settings { workersInvocationsAdaptive {
                  enabled availableFields maxDuration notOlderThan maxPageSize maxNumberOfFields
                } }
              } }
            }""",
            "variables": {"account": account},
        },
    )
    try:
        accounts = response["data"]["viewer"]["accounts"]
        if not isinstance(accounts, list):
            raise ProbeError("settings_invalid")
        if not accounts:
            raise ProbeError("accounts_empty")
        if len(accounts) != 1:
            raise ProbeError("ambiguous_scope")
        settings = accounts[0]["settings"]["workersInvocationsAdaptive"]
        if not isinstance(settings, dict) or type(settings.get("enabled")) is not bool:
            raise ProbeError("settings_invalid")
        if not settings["enabled"]:
            return "dataset_disabled"
        fields = settings["availableFields"]
        if not isinstance(fields, list) or any(not isinstance(x, str) or not x for x in fields):
            raise ProbeError("settings_invalid")
        limits = [settings[key] for key in (
            "maxDuration", "notOlderThan", "maxPageSize", "maxNumberOfFields",
        )]
        if any(type(value) is not int or not 0 <= value <= 2**63 - 1 for value in limits):
            raise ProbeError("settings_invalid")
        if "sum_requests" not in fields:
            return "required_field_unavailable"
        duration, history, page_size, field_count = limits
        if page_size < 1 or field_count < 1:
            return "query_limits_not_supported"
        seconds = (now - now.replace(hour=0, minute=0, second=0, microsecond=0)).total_seconds()
        if seconds > duration or seconds > history:
            return "window_not_supported"
    except (KeyError, TypeError, IndexError, AttributeError):
        raise ProbeError("settings_invalid") from None
    return "settings_compatible_not_quota_evidence"


def check_billing(client, project):
    response = client.get("billing", f"/v1/projects/{project}/billingInfo")
    if response.get("projectId") != project or type(response.get("billingEnabled")) is not bool:
        raise ProbeError("invalid_shape_or_scope")
    if response["billingEnabled"]:
        raise ProbeError("billing_enabled")
    # A disabled Cloud Billing account alone is not asserted to be Firebase Spark.
    return "billing_disabled_not_plan_evidence"


def firestore_descriptors(client, project):
    response = client.get(
        "monitoring",
        f"/v3/projects/{project}/metricDescriptors",
        {"filter": 'metric.type = starts_with("firestore.googleapis.com/")', "pageSize": 100},
    )
    if response.get("nextPageToken") or response.get("executionErrors"):
        raise ProbeError("incomplete_page")
    return require_list(response.get("metricDescriptors", []))


def check_series(client, project, metric, now):
    start = now.astimezone(ZoneInfo("America/Los_Angeles")).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    response = client.get(
        "monitoring",
        f"/v3/projects/{project}/timeSeries",
        {
            "filter": f'metric.type = "firestore.googleapis.com/{metric}" '
            'AND resource.type = "firestore.googleapis.com/Database" '
            f'AND project = "{project}"',
            "interval.startTime": start.isoformat(),
            "interval.endTime": now.isoformat(),
            "view": "FULL",
            "pageSize": 100,
        },
    )
    require_list(response.get("timeSeries", []))
    if response.get("nextPageToken"):
        raise ProbeError("incomplete_page")
    if response.get("executionErrors"):
        raise ProbeError("partial_provider_error")
    return "reachable_not_evidence"


def check_github(client, repository, suffix, field):
    response = client.get("github", f"/repos/{repository}{suffix}")
    value = response.get(field)
    if type(value) is not int or value < 0:
        raise ProbeError("invalid_shape")
    return "reachable_not_evidence"


def check_github_billing(client, owner, now):
    # The selected production owner is a personal account. Do not broaden to an org.
    response = client.get(
        "github",
        f"/users/{owner}/settings/billing/usage",
        {
            "year": now.year,
            "month": now.month,
        },
    )
    require_list(response.get("usageItems"))
    if response.get("nextPageToken"):
        raise ProbeError("incomplete_page")
    # Deliberately emit no product/SKU/quantity/price/repository/billing rows.
    # netAmount=0 cannot prove the shared included allowance or disabled billing.
    return "reachable_not_evidence"


def probe(env, now, client=None, *, only=None):
    if only is not None and only not in CHECKS:
        raise ProbeError("unknown_check")
    client = client or Client(env)
    if only == "cloudflare_pages_target":
        try:
            from . import pages_target
        except ImportError:
            import pages_target
        try:
            account = identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")
            observation = pages_target.inspect(client, account)
        except (ProbeError, pages_target.inventory.api.ProbeError) as error:
            observation = {"status": str(error)}
        except (KeyError, TypeError, IndexError, AttributeError):
            observation = {"status": "invalid_shape"}
        return {
            "status": "BLOCKED", "kind": "pages_target_observation_not_publication",
            "reviewed_sha": pages_target.identifier(env.get("GITHUB_SHA"), r"[a-f0-9]{40}"),
            "attempted_at": now.isoformat(), "checks": [{"check": only, **observation}],
        }
    checks = []

    def run(name, action):
        if only is not None and name != only:
            return
        try:
            status = action()
        except ProbeError as error:
            status = str(error)
        except (KeyError, TypeError, IndexError, AttributeError):
            status = "invalid_shape"
        checks.append({"check": name, "status": status})

    def cf():
        return identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")

    def project():
        return identifier(env, "VITE_FIREBASE_PROJECT_ID", r"[a-z][a-z0-9-]{4,28}[a-z0-9]")

    def owner():
        return identifier(env, "GITHUB_REPOSITORY_OWNER", r"[A-Za-z0-9-]+")

    def repository():
        repo = identifier(env, "GITHUB_REPOSITORY", r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+")
        if repo.split("/")[0] != owner():
            raise ProbeError("invalid_scope")
        return repo

    run("cloudflare_subscriptions", lambda: check_cf_list(client, cf(), "subscriptions"))
    if only == "cloudflare_billable_usage":
        run(only, lambda: check_billable_usage(client, cf()))
    if only == "cloudflare_billing_history":
        run(only, lambda: check_billing_history(client, cf()))
    run("cloudflare_pages_projects", lambda: check_cf_list(client, cf(), "pages/projects"))
    run("cloudflare_worker_invocations", lambda: check_workers(client, cf(), now))
    run("cloudflare_worker_settings", lambda: check_worker_settings(client, cf(), now))
    run("firebase_billing", lambda: check_billing(client, project()))
    for operation in ("read", "write", "delete"):
        run(
            f"firestore_{operation}s",
            lambda op=operation: check_series(client, project(), f"document/{op}_ops_count", now),
        )

    run(
        "firestore_storage",
        lambda: check_series(client, project(), "storage/data_and_index_storage_bytes", now),
    )

    # Descriptor discovery does not prove outbound counter availability or absence.
    def descriptors():
        firestore_descriptors(client, project())
        return "reachable_not_evidence"

    run("firestore_metric_descriptors", descriptors)
    run(
        "github_cache_usage",
        lambda: check_github(
            client, repository(), "/actions/cache/usage", "active_caches_size_in_bytes"
        ),
    )
    run(
        "github_cache_configuration",
        lambda: check_github(
            client, repository(), "/actions/cache/storage-limit", "max_cache_size_gb"
        ),
    )
    run("github_billing_usage", lambda: check_github_billing(client, owner(), now))
    return {
        "status": "BLOCKED",
        "kind": "capability_probe_not_quota_evidence",
        "attempted_at": now.isoformat(),
        "checks": checks,
        "unresolved_evidence": BLOCKERS,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", choices=CHECKS, help="Run only one fixed read-only check")
    args = parser.parse_args()
    print(json.dumps(probe(os.environ, datetime.now(UTC), only=args.check), indent=2))
    # Probe reachability never authorizes publishing or refreshes evidence timestamps.
    raise SystemExit(1)


if __name__ == "__main__":
    main()
