"""Native API fixtures, never account recordings or publication evidence."""

import copy
import importlib.util
import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[2]
# Give the directly executable sibling import the same search path as its CLI.
sys.path.insert(0, str(ROOT / "scripts/static_ops"))
try:
    spec = importlib.util.spec_from_file_location(
        "provider_collection", ROOT / "scripts/static_ops/collect_providers.py"
    )
    c = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c)
finally:
    sys.path.pop(0)

NOW = datetime(2026, 10, 3, 7, 2, tzinfo=UTC)
IDENTITY = {
    "project": "firebase-project",
    "number": "123456789",
    "database": "(default)",
    "location": "nam5",
}


class Client:
    def __init__(self, responses):
        self.responses = copy.deepcopy(responses)
        self.calls = []

    def get(self, service, path, query=None):
        self.calls.append((service, path, copy.deepcopy(query)))
        return self.responses.pop(0)


def identity_responses():
    return [
        {
            "name": "projects/123456789",
            "projectId": "firebase-project",
            "projectNumber": "123456789",
            "state": "ACTIVE",
        },
        {"projectId": "firebase-project", "billingEnabled": False},
        {
            "databases": [
                {
                    "name": "projects/firebase-project/databases/(default)",
                    "freeTier": True,
                    "type": "FIRESTORE_NATIVE",
                    "locationId": "nam5",
                }
            ]
        },
    ]


def series(name="firestore_deletes", now=NOW):
    metric, _, label, categories = c.METRICS[name]
    storage = name == "firestore_storage_bytes"
    start = now.astimezone(c.PACIFIC).replace(hour=0, minute=0, second=0, microsecond=0)
    rows = []
    for category in sorted(categories, key=str):
        points = []
        for minute in (1, 2):
            interval = {"endTime": (start + timedelta(minutes=minute)).isoformat()}
            if not storage:
                interval["startTime"] = (start + timedelta(minutes=minute - 1)).isoformat()
            points.append({"interval": interval, "value": {"int64Value": str(minute)}})
        rows.append(
            {
                "metric": {
                    "type": f"firestore.googleapis.com/{metric}",
                    "labels": {label: category} if label else {},
                },
                "resource": {
                    "type": "firestore.googleapis.com/Database",
                    "labels": {
                        "resource_container": "firebase-project",
                        "database_id": "(default)",
                        "location": "nam5",
                    },
                },
                "metricKind": "GAUGE" if storage else "DELTA",
                "valueType": "INT64",
                "unit": "By" if storage else "1",
                "points": list(reversed(points)),
            }
        )
    return {"timeSeries": rows}


def test_plan_requires_live_identity_billing_and_explicit_free_database():
    client = Client(identity_responses())
    result = c.firebase_identity(client, "firebase-project", NOW)
    assert result["plan"] == "Spark"
    assert result["database"] == "(default)"
    assert result["observed_at"] == NOW.isoformat()
    assert [call[0] for call in client.calls] == ["firebase", "billing", "firestore"]


@pytest.mark.parametrize(
    "mutation",
    [
        lambda r: r[0].update(projectId="another-project"),
        lambda r: r[0].update(state="DELETED"),
        lambda r: r[0].pop("projectNumber"),
        lambda r: r[1].update(billingEnabled=True),
        lambda r: r[1].pop("billingEnabled"),
        lambda r: r[2]["databases"][0].update(freeTier=False),
        lambda r: r[2]["databases"][0].pop("freeTier"),
        lambda r: r[2]["databases"][0].update(name="projects/other/databases/(default)"),
        lambda r: r[2].update(unreachable=["SECRET-region"]),
        lambda r: r[2]["databases"].append(copy.deepcopy(r[2]["databases"][0])),
    ],
)
def test_unknown_paid_or_wrong_database_cannot_become_spark(mutation):
    responses = identity_responses()
    mutation(responses)
    with pytest.raises(c.api.ProbeError):
        c.firebase_identity(Client(responses), "firebase-project", NOW)


@pytest.mark.parametrize(
    "name,used",
    [
        ("firestore_reads", 6),
        ("firestore_writes", 6),
        ("firestore_deletes", 3),
        ("firestore_storage_bytes", 2),
    ],
)
def test_native_delta_sum_and_latest_gauge_keep_provider_observation(name, used):
    client = Client([series(name)])
    result = c.firestore_metric(client, IDENTITY, name, NOW + timedelta(minutes=5))
    assert result["used"] == used
    assert c.timestamp(result["observed_at"]) == NOW
    assert result["scope"] == "firebase-project"
    assert 'project = "firebase-project"' in client.calls[0][2]["filter"]
    assert "resource.labels.project_id" not in client.calls[0][2]["filter"]
    assert "limit" in result
    assert "limits_checked_at" not in result


@pytest.mark.parametrize(
    "mutation",
    [
        lambda r: r["timeSeries"][0]["resource"]["labels"].update(database_id="other"),
        lambda r: r["timeSeries"][0]["resource"]["labels"].update(resource_container="other"),
        lambda r: r["timeSeries"][0].update(metricKind="CUMULATIVE"),
        lambda r: r["timeSeries"][0].update(unit="By"),
        lambda r: r["timeSeries"][0]["points"][0]["value"].update(int64Value="-1"),
        lambda r: r["timeSeries"][0]["points"][0]["value"].update(int64Value=True),
        lambda r: r["timeSeries"][0]["points"].pop(),
        lambda r: r["timeSeries"][0]["points"].append(r["timeSeries"][0]["points"][0]),
        lambda r: r.update(executionErrors=[{"message": "SECRET"}]),
        lambda r: r.update(timeSeries=[]),
    ],
)
def test_invalid_or_incomplete_usage_never_becomes_zero(mutation):
    response = series()
    mutation(response)
    with pytest.raises(c.api.ProbeError):
        c.firestore_metric(Client([response]), IDENTITY, "firestore_deletes", NOW)


def test_missing_operation_class_is_not_implicitly_zero():
    response = series("firestore_reads")
    response["timeSeries"].pop()
    with pytest.raises(c.api.ProbeError, match="incomplete_operation_classes"):
        c.firestore_metric(Client([response]), IDENTITY, "firestore_reads", NOW)


def test_full_pagination_and_duplicate_tokens():
    response = series()
    row = response["timeSeries"][0]
    first, second = copy.deepcopy(row), copy.deepcopy(row)
    first["points"], second["points"] = [row["points"][0]], [row["points"][1]]
    client = Client(
        [
            {"timeSeries": [first], "nextPageToken": "PRIVATE-TOKEN"},
            {"timeSeries": [second]},
        ]
    )
    result = c.firestore_metric(client, IDENTITY, "firestore_deletes", NOW)
    assert result["used"] == 3
    assert client.calls[1][2]["pageToken"] == "PRIVATE-TOKEN"
    assert "PRIVATE" not in json.dumps(result)
    with pytest.raises(c.api.ProbeError, match="repeated_page_token"):
        c.pages(Client([{"rows": [], "nextPageToken": "X"}] * 2), "monitoring", "/p", "rows")


@pytest.mark.parametrize(
    "date,hours",
    [(datetime(2026, 3, 8, 8, 2, tzinfo=UTC), 23), (datetime(2026, 11, 1, 7, 2, tzinfo=UTC), 25)],
)
def test_daily_window_preserves_pacific_dst(date, hours):
    result = c.firestore_metric(Client([series(now=date)]), IDENTITY, "firestore_deletes", date)
    window = result["window"]
    assert (
        c.timestamp(window["end"]) - c.timestamp(window["start"])
    ).total_seconds() == hours * 3600


def cache_fragment(client, repository, now):
    return c.github_cache_configuration(client, c.github_cache_usage(client, repository, now))


def test_cache_fragment_does_not_invent_billing_or_shared_allowance():
    result = cache_fragment(
        Client(
            [
                {"full_name": "owner/repo", "active_caches_size_in_bytes": 123},
                {"max_cache_size_gb": 10},
            ]
        ),
        "owner/repo",
        NOW,
    )
    assert result["used"] == 123 and result["configured_limit"] == 10 * 1024**3
    assert "billing" not in result and "shared_allowance" not in result
    with pytest.raises(c.api.ProbeError, match="exceeds_free"):
        cache_fragment(
            Client(
                [
                    {"full_name": "owner/repo", "active_caches_size_in_bytes": 0},
                    {"max_cache_size_gb": 11},
                ]
            ),
            "owner/repo",
            NOW,
        )


def test_cli_without_credentials_fails_closed_without_old_report_or_traceback():
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts/static_ops/collect_providers.py")],
        env={"STATIC_QUOTA_REPORT": "SECRET-OLD-REPORT"},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 1 and result.stderr == ""
    body = json.loads(result.stdout)
    assert body["status"] == "BLOCKED"
    assert "metrics" not in body and "limits_checked_at" not in body
    assert "SECRET" not in result.stdout


def test_native_fragments_fit_schema_v2_but_cache_without_billing_fails():
    fixture_spec = importlib.util.spec_from_file_location(
        "static_operations_fixtures", ROOT / "tests/unit/test_static_operations.py"
    )
    fixture = importlib.util.module_from_spec(fixture_spec)
    fixture_spec.loader.exec_module(fixture)
    report = fixture.report(NOW)
    for name in c.METRICS:
        report["metrics"][name] = c.firestore_metric(Client([series(name)]), IDENTITY, name, NOW)
    assert fixture.ops.quota(report, NOW, fixture.SCOPES, collected=True)["status"] == "OK"
    report["metrics"]["actions_cache_storage_bytes"] = cache_fragment(
        Client(
            [
                {"full_name": "owner/repo", "active_caches_size_in_bytes": 0},
                {"max_cache_size_gb": 10},
            ]
        ),
        "owner/repo",
        NOW,
    )
    with pytest.raises(ValueError):
        fixture.ops.quota(report, NOW, fixture.SCOPES, publication=True, collected=True)


def test_allowed_older_native_daily_observation_is_not_relabelled_as_now():
    observed = NOW
    collected = NOW + timedelta(hours=12)
    metric = c.firestore_metric(Client([series()]), IDENTITY, "firestore_deletes", collected)
    assert c.timestamp(metric["observed_at"]) == observed
    assert metric["used"] == 3


def test_collection_summary_does_not_export_native_usage_or_project_identity():
    env = {
        "VITE_FIREBASE_PROJECT_ID": "firebase-project",
        "GITHUB_REPOSITORY": "owner/repo",
        "GITHUB_REPOSITORY_OWNER": "owner",
    }
    responses = (
        identity_responses()
        + [series(name) for name in c.METRICS]
        + [
            {"full_name": "owner/repo", "active_caches_size_in_bytes": 123456789},
            {"max_cache_size_gb": 10},
            summary(), summary("packages_storage"), summary("actions_cache_storage"),
        ]
    )
    result = c.collect(env, NOW, Client(responses))
    assert {check["status"] for check in result["checks"]} == {
        "fragment_collected_not_complete_report", "missing_or_invalid_scope",
        "summary_collected_not_quota_evidence",
    }
    assert result["status"] == "BLOCKED"
    assert "123456789" not in json.dumps(result) and "firebase-project" not in json.dumps(result)
    assert "metrics" not in result and "limits_checked_at" not in result
    assert "SECRET" not in json.dumps(result) and "GB-hr" not in json.dumps(result)


@pytest.mark.parametrize("native_repository", [None, True, "another/repo", "owner/another"])
def test_cache_response_repository_must_match_before_reading_configuration(native_repository):
    client = Client([{"full_name": native_repository, "active_caches_size_in_bytes": 0}])
    with pytest.raises(c.api.ProbeError, match="invalid_cache_repository"):
        cache_fragment(client, "owner/repo", NOW)
    assert len(client.calls) == 1


def test_cache_response_repository_comparison_matches_github_case_insensitive_names():
    client = Client(
        [
            {"full_name": "Owner/Repo", "active_caches_size_in_bytes": 0},
            {"max_cache_size_gb": 10},
        ]
    )
    assert cache_fragment(client, "owner/repo", NOW)["scope"] == "owner/repo"


GITHUB = {"GITHUB_REPOSITORY_OWNER": "owner", "GITHUB_REPOSITORY": "owner/repo"}


def test_cache_configuration_failure_keeps_scoped_usage_and_no_default():
    class Partial:
        def get(self, service, path, query=None):
            if path == "/repos/owner/repo/actions/cache/usage":
                return {"full_name": "Owner/Repo", "active_caches_size_in_bytes": 123456789}
            raise c.api.ProbeError("http_402")

    fragments, checks = c.collect_fragments(GITHUB, NOW, Partial())
    assert fragments["github_cache_usage"]["used"] == 123456789
    assert "configured_limit" not in fragments["github_cache_usage"]
    assert "github_cache_configuration" not in fragments
    statuses = {item["check"]: item["status"] for item in checks}
    assert statuses["github_cache_configuration"] == "http_402"
    summary = c.collect(GITHUB, NOW, Partial())
    assert summary["quota_status"] == "UNKNOWN"
    assert "123456789" not in json.dumps(summary)


def test_storage_gauge_rejects_conflicting_start():
    response = series("firestore_storage_bytes")
    point = response["timeSeries"][0]["points"][0]
    point["interval"]["startTime"] = (NOW - timedelta(minutes=1)).isoformat()
    with pytest.raises(c.api.ProbeError, match="invalid_metric_interval"):
        c.firestore_metric(Client([response]), IDENTITY, "firestore_storage_bytes", NOW)


@pytest.mark.parametrize("start,end,equal", [
    ("07:01:30.123456788Z", "07:01:30.123456789Z", False),
    ("07:01:30.123456789Z", "07:01:30.123456000Z", False),
    ("07:01:30.123456789Z", "16:01:30.123456789+09:00", True),
    ("07:01:30.123Z", "07:01:30.123000000+00:00", True),
    ("07:01:30Z", "07:01:30.000Z", True),
])
def test_storage_interval_compares_instants_at_nanosecond_precision(start, end, equal):
    name = "firestore_storage_bytes"
    response = series(name)
    interval = response["timeSeries"][0]["points"][0]["interval"]
    interval.update(startTime=f"2026-10-03T{start}", endTime=f"2026-10-03T{end}")
    if equal:
        assert c.firestore_metric(Client([response]), IDENTITY, name, NOW)["used"] == 2
    else:
        with pytest.raises(c.api.ProbeError, match="invalid_metric_interval"):
            c.firestore_metric(Client([response]), IDENTITY, name, NOW)


def test_storage_timestamp_rejects_precision_beyond_nanoseconds():
    with pytest.raises(c.api.ProbeError, match="invalid_timestamp"):
        c.storage_instant("2026-10-03T07:01:30.1234567891Z")


def summary(sku="actions_storage"):
    return {
        "user": "Owner", "timePeriod": {"year": 2026, "month": 10},
        "usageItems": [{
            "sku": sku, "product": sku.split("_")[0].title(), "unitType": "GB-hr",
            "grossQuantity": 123456789, "grossAmount": 1.25, "discountAmount": 1.25,
            "netAmount": 0, "private": "SECRET",
        }],
    }


@pytest.mark.parametrize("sku", ["actions_storage", "packages_storage", "actions_cache_storage"])
def test_github_billing_uses_utc_scope_and_preserves_native_amounts_only(sku):
    client = Client([summary(sku)])
    now = c.timestamp("2026-10-31T23:59:59Z").astimezone(c.ZoneInfo("Asia/Tokyo"))
    result = c.github_storage_summary(client, "owner/repo", sku, now)
    query = {"year": 2026, "month": 10, "sku": sku}
    if sku == "actions_cache_storage":
        query["repository"] = "owner/repo"
    assert client.calls == [("github", "/users/owner/settings/billing/usage/summary", query)]
    assert result["scope"] == query.get("repository", "owner")
    assert result["unit"] == "GB-hr" and result["grossQuantity"] == 123456789
    assert result["netAmount"] == 0 and result["discountAmount"] == 1.25
    assert "shared_allowance" not in result and "SECRET" not in json.dumps(result)


@pytest.mark.parametrize("change", [
    lambda r: r.update(user="another"),
    lambda r: r.update(timePeriod={"year": 2026, "month": 9}),
    lambda r: r.update(timePeriod={"year": 2026, "month": 10, "day": 3}),
    lambda r: r.update(nextPageToken="SECRET"),
    lambda r: r.update(usageItems=[]),
    lambda r: r["usageItems"].append(r["usageItems"][0]),
    lambda r: r["usageItems"][0].update(product="Packages"),
    lambda r: r["usageItems"][0].update(sku="actions_cache_storage"),
    lambda r: r["usageItems"][0].update(unitType=" "),
    lambda r: r["usageItems"][0].update(grossQuantity=-1),
    lambda r: r["usageItems"][0].update(netAmount=False),
    lambda r: r["usageItems"][0].update(discountAmount=float("nan")),
])
def test_unknown_billing_rows_do_not_mask_other_collections(change):
    bad = summary()
    change(bad)
    client = Client([{}, bad, summary("packages_storage"), summary("actions_cache_storage")])
    fragments, checks = c.collect_fragments(GITHUB, NOW, client)
    assert "github_actions_storage_summary" not in fragments
    assert "github_packages_storage_summary" in fragments
    assert "github_actions_cache_storage_summary" in fragments
    assert "SECRET" not in json.dumps(checks)


def test_project_id_and_missing_unit_require_matching_descriptor_once_per_collection():
    responses = [series(name) for name in c.METRICS]
    descriptors = []
    for response in responses:
        row = response["timeSeries"][0]
        descriptors.append({
            "type": row["metric"]["type"], "unit": row["unit"],
            "valueType": row["valueType"], "metricKind": row["metricKind"],
        })
        for row in response["timeSeries"]:
            labels = row["resource"]["labels"]
            labels["project_id"] = labels.pop("resource_container")
            del row["unit"]
    responses.insert(1, {"metricDescriptors": descriptors})
    client = Client(identity_responses() + responses)
    fragments, _ = c.collect_fragments(
        {"VITE_FIREBASE_PROJECT_ID": IDENTITY["project"]}, NOW, client
    )
    assert set(c.METRICS) <= fragments.keys()
    assert sum(path.endswith("/metricDescriptors") for _, path, _ in client.calls) == 1


@pytest.mark.parametrize("mutation", ["mixed", "foreign", "wrong_unit", "duplicate", "absent"])
def test_unbound_or_unverified_metric_cannot_become_a_reference(mutation):
    response = series()
    row = response["timeSeries"][0]
    del row["unit"]
    descriptors = [{
        "type": row["metric"]["type"], "metricKind": "DELTA", "valueType": "INT64", "unit": "1"
    }]
    labels = row["resource"]["labels"]
    if mutation == "mixed":
        labels["project_id"] = IDENTITY["project"]
    elif mutation == "foreign":
        del labels["resource_container"]
        labels["project_id"] = "other"
    elif mutation == "wrong_unit":
        descriptors[0]["unit"] = "By"
    elif mutation == "duplicate":
        descriptors *= 2
    else:
        descriptors.clear()
    partial = {}
    with pytest.raises(c.api.ProbeError):
        c.firestore_metric(Client([response]), IDENTITY, "firestore_deletes", NOW,
                           descriptors=lambda: descriptors, partial=partial)
    assert not partial


@pytest.mark.parametrize("cause", ["gap", "not_found", "overlap"])
def test_incomplete_series_stays_unknown_and_only_disjoint_points_have_subtotals(cause):
    response = series("firestore_reads")
    rows = response["timeSeries"]
    if cause == "gap":
        rows[0]["points"].pop()
    elif cause == "overlap":
        points = rows[0]["points"]
        points[0]["interval"]["startTime"] = points[1]["interval"]["startTime"]
    else:
        rows.append(copy.deepcopy(rows[0]))
        rows[-1]["metric"]["labels"]["type"] = "NOT_FOUND"
    partial = {}
    with pytest.raises(c.api.ProbeError):
        c.firestore_metric(Client([response]), IDENTITY, "firestore_reads", NOW, partial=partial)
    if cause == "overlap":
        assert not partial
    else:
        assert partial["firestore_reads"]["used"] == (5 if cause == "gap" else 9)


@pytest.mark.parametrize("local", [False, True])
def test_billing_rate_limit_allows_only_local_observations(local):
    class Limited(Client):
        def get(self, service, path, query=None):
            if service == "billing":
                raise c.api.ProbeError("http_429")
            return super().get(service, path, query)

    active, _, databases = identity_responses()
    client = Limited([active, databases, *(series(name) for name in c.METRICS)])
    partial = {} if local else None
    fragments, checks = c.collect_fragments(
        {"VITE_FIREBASE_PROJECT_ID": IDENTITY["project"]}, NOW, client, partial=partial
    )
    assert not fragments
    assert all(item["observation"] == "UNKNOWN" for item in checks)
    if local:
        assert checks[0]["status"] == "billing_http_429"
        assert partial.pop("verified_project") == IDENTITY["project"]
        assert set(partial) == set(c.METRICS)
        assert partial["firestore_storage_bytes"]["used"] == 2
    else:
        assert checks[0]["status"] == "http_429"
        assert [call[0] for call in client.calls] == ["firebase"]


@pytest.mark.parametrize("billing", ["http_403", "billing_enabled"])
def test_monitor_billing_http_failure_keeps_measurements_out_of_verified_evidence(billing):
    class Limited(Client):
        def get(self, service, path, query=None):
            if service == "billing":
                raise c.api.ProbeError(billing)
            return super().get(service, path, query)

    active, _, databases = identity_responses()
    client = Limited([active, databases, {}, series("firestore_storage_bytes")])
    daily = {"firestore_reads": {"used": 123456789, "observed_at": NOW.isoformat()}}
    fragments, checks = c.collect_fragments(
        {"VITE_FIREBASE_PROJECT_ID": IDENTITY["project"]}, NOW, client,
        daily_quota=lambda *_: daily,
    )
    assert not fragments and "123456789" not in json.dumps(checks)
    assert all(item["observation"] == "UNKNOWN" for item in checks)
    statuses = {item["check"]: item["status"] for item in checks}
    if billing == "http_403":
        assert statuses["firebase_identity_and_spark"] == "billing_http_403"
        assert statuses["firestore_reads"] == statuses["firestore_storage_bytes"] == (
            "unverified_billing"
        )
        assert statuses["firestore_writes"] == "missing_daily_quota"
        assert statuses["firestore_deletes"] == "no_data"
    else:
        assert statuses["firestore_reads"] == "missing_verified_database"
        assert "daily_quota" not in statuses
