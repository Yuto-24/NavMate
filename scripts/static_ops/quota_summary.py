import os
import re
from datetime import UTC, timedelta

try:
    from . import collect_providers as native
    from . import operations, quota_details, verify_limits
except ImportError:
    import collect_providers as native
    import operations
    import quota_details
    import verify_limits

UNKNOWN = "UNKNOWN"
SUBSCRIPTION_UNKNOWN = frozenset({
    "http_403", "no_data", "subscription_metadata_unavailable",
    "subscription_fields_unavailable", "unsupported_subscription_pagination",
    "unsupported_rate_plan", "subscription_frequency_unavailable",
    "subscription_auxiliary_unavailable",
})
SUBSCRIPTION_AUX_FIELDS = frozenset({
    "currency", "frequency", "rate_plan", "rate_plan.id", "rate_plan.currency",
    "rate_plan.scope", "rate_plan.public_name", "rate_plan.externally_managed",
    "rate_plan.is_contract", "rate_plan.sets",
})
GOOGLE_DENIAL_LABELS = {
    "google_denied": "アクセス拒否",
    "google_consumer": "利用側プロジェクト関連",
    "google_service": "サービス無効",
    "google_permission": "権限不足",
    "google_billing": "課金関連",
    "google_scope": "スコープ不足",
}
INVALID = (native.api.ProbeError, KeyError, ValueError, TypeError, AttributeError,
           OverflowError, IndexError)
REASONS = frozenset({
    "http_400", "http_401", "http_402", "http_403", "http_404", "http_429",
    "http_500", "http_502", "http_503", "http_504", "request_budget_exhausted",
    "provider_rate_limit_remaining", "provider_rate_limit_unverified",
    "missing_credential", "missing_or_invalid_scope", "transport_failed", "provider_error",
    "response_too_large", "partial_provider_error", "no_data", "invalid_firebase_identity",
    "invalid_shape_or_scope", "unsupported_database_scope", "invalid_free_database",
    "missing_verified_database", "quota_not_visible", "incomplete_quota_response",
    "invalid_quota_series", "missing_daily_quota", "incomplete_daily_coverage",
    "unverified_metric_unit", "invalid_metric_scope_or_type", "stale_metric",
    "missing_verified_cache", "cache_configuration_exceeds_free", "invocations_empty",
    "missing_page_metadata", "inconsistent_page_metadata", "incomplete_inventory",
    "inventory_changed_during_pagination", "invalid_billing_event", "no_paid_invoice",
    "invalid_build_history", "duplicate_inventory_id", "duplicate_project_name",
    "inventory_oversized", "request_deadline_exceeded",
    "not_collected", "period_changed", "not_verified", "stale_or_invalid",
    "subscription_metadata_unavailable", "subscription_fields_unavailable",
    "subscription_frequency_unavailable", "subscription_auxiliary_unavailable",
    "unsupported_subscription_pagination", "unsupported_rate_plan",
    "invalid_subscription_shape", "invalid_subscription_price", "invalid_page_metadata",
    "invalid_subscription_record_type", "invalid_subscription_frequency_type",
    "invalid_subscription_frequency_enum", "invalid_subscription_state_type",
    "invalid_subscription_state_enum", "invalid_subscription_rate_plan_type",
    "invalid_subscription_externally_managed_type", "invalid_subscription_is_contract_type",
    "invalid_subscription_rate_plan_sets_type",
    "invalid_inventory_response", "invalid_inventory_timestamp", "invalid_inventory_field",
})


def reason(code):
    if code in GOOGLE_DENIAL_LABELS:
        return f"HTTP_403 / {GOOGLE_DENIAL_LABELS[code]}"
    return code.upper() if code in REASONS else "INVALID_RESPONSE"


def mask_account():
    if os.environ.get("GITHUB_ACTIONS") != "true" or not os.environ.get("GITHUB_OUTPUT"):
        return
    try:
        client = native.api.Client(os.environ)
        data = client.get("cloudflare", "/client/v4/accounts", {"per_page": 5, "page": 1})
        rows, info, counts = native.cloudflare.envelope(data, 1)
        if counts["total_count"] != 1 or len(rows) != 1 or info.get("total_pages", 1) != 1:
            return
        account = native.api.identifier(rows[0], "id", r"[a-f0-9]{32}")
    except INVALID:
        return
    print(f"::add-mask::{account}", flush=True)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"account={account}", file=output)


def invoice_record(client, env, now, diagnostics=None):
    try:
        account = native.api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")
        return quota_details.cloudflare_billing_history(
            client, account, now, monitor=True, diagnostics=diagnostics,
        )
    except INVALID as error:
        if diagnostics is not None:
            diagnostics["invoice"] = (str(error) if isinstance(error, native.api.ProbeError)
                                      else None)
        return False


def observation(key, metric, scope, finished):
    try:
        if not scope or metric["scope"] != scope:
            return None
        observed = native.timestamp(metric["observed_at"])
        if not finished - timedelta(hours=36) <= observed <= finished:
            return None
        operations.quota_window(key, metric, finished, observed)
        return native.integer(metric["used"]), observed
    except INVALID:
        return None


def worker_reference(fragment, account, started):
    """Expose only the aggregate for the exact account and UTC query window."""
    if (not isinstance(fragment, dict) or not isinstance(account, str)
            or not re.fullmatch(r"[a-f0-9]{32}", account)):
        return None
    midnight = started.replace(hour=0, minute=0, second=0, microsecond=0)
    value = fragment.get("requests")
    if (fragment.get("scope") != account or fragment.get("start") != midnight.isoformat()
            or fragment.get("queried_at") != started.isoformat()
            or type(value) not in (int, float) or not 0 <= value <= 2**63 - 1):
        return None
    # Adaptive analytics can return a fractional estimate. Never round to a billed count.
    return (f"{value:,} 件（{midnight:%Y-%m-%d %H:%M:%S} UTC ～ "
            f"観測時刻 {started:%Y-%m-%d %H:%M:%S} UTC）")


def monitor_errors(started, finished, scopes, fragments, partial, checks, audit, diagnostics):
    """Evaluate the observation-only monitor, never the publication gate."""
    started = native.api.utc_observation_time(started)
    finished = native.api.utc_observation_time(finished)
    errors = []
    codes = {item["check"]: item["status"] for item in checks}
    def add(label):
        if label not in errors:
            errors.append(label)

    if not timedelta(0) <= finished - started <= timedelta(hours=36):
        add("観測時刻が不正")
    try:
        limits_checked = operations.instant(audit["limits_checked_at"])
        fresh_limits = finished - timedelta(days=31) <= limits_checked <= finished
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        fresh_limits = False
    if (not fresh_limits or audit.get("status") != "OK"
            or audit.get("limits") != verify_limits.MONITOR_LIMITS
            or len(audit["checks"]) != len(verify_limits.MONITOR_SOURCES)
            or {check.get("source") for check in audit["checks"]}
            != set(verify_limits.MONITOR_SOURCES)
            or any(check.get("status") != "verified"
                   or check.get("url") != verify_limits.MONITOR_SOURCES.get(check.get("source"))
                   or not re.fullmatch(r"[a-f0-9]{64}", check.get("sha256", ""))
                   for check in audit["checks"])):
        add("公式無料枠の確認失敗")
    project = scopes.get("firebase_project")
    identity = fragments.get("firebase_identity_and_spark", {})
    try:
        identity_time = operations.instant(identity["observed_at"])
        identity_current = finished - timedelta(hours=36) <= identity_time <= finished
    except INVALID:
        identity_current = False
    if (not identity_current or not project or identity.get("project") != project
            or identity.get("plan") != "Spark"):
        add("Firebase 無料プラン・課金無効の確認失敗")
    daily_status = codes.get("daily_quota")
    if daily_status != "quota_response_validated":
        add("Firestore 日次利用量の取得失敗")
    for key, label in (
        ("firestore_reads", "Firestore 読み取り"),
        ("firestore_writes", "Firestore 書き込み"),
        ("firestore_deletes", "Firestore 削除"),
        ("firestore_storage_bytes", "Firestore 保存量"),
        ("firestore_outbound_bytes", "Firestore 送信量"),
    ):
        metric = fragments.get(key) or partial.get(key)
        value = observation(key, metric, project, finished)
        if metric is not None and (
            metric.get("limit") != verify_limits.MONITOR_LIMITS[key]
            or metric.get("observation") != "counter"
            or metric.get("unit") != ("bytes" if key.endswith("_bytes") else "count")
        ):
            value = None
        if value is None:
            if metric is None and (key == "firestore_outbound_bytes"
                                   or (key == "firestore_deletes" and codes.get(key) == "no_data"
                                       and daily_status == "quota_response_validated")):
                continue
            add(label + "の取得失敗")
        elif value[0] * 5 > verify_limits.MONITOR_LIMITS[key] * 4:
            add(label + "が無料枠の80%超")
    subscription_key = "cloudflare_subscriptions_inventory"
    subscription_status = codes.get(subscription_key)
    if (subscription_status not in SUBSCRIPTION_UNKNOWN
            and (subscription_status != "inventory_validated_not_evidence"
                 or subscription_key not in fragments)):
        add("Cloudflare 契約情報の取得失敗")
    if (codes.get("cloudflare_pages_inventory") != "inventory_validated_not_evidence"
            or "cloudflare_pages_inventory" not in fragments):
        add("Cloudflare Pagesの取得失敗")
    subscriptions = fragments.get(subscription_key, {})
    if diagnostics.get("positive_subscription") is True or any(
        row["price"] > 0 and row["state"] in {"Provisioned", "Paid", "AwaitingPayment"}
        for row in subscriptions.get("subscriptions", [])
    ):
        add("Cloudflare 有料契約を確認")
    pages = fragments.get("pages_observed_builds", {})
    if (started.strftime("%Y-%m") != finished.strftime("%Y-%m")
            or pages.get("month") != started.strftime("%Y-%m")):
        add("Cloudflare Pagesの観測期間不一致")
    elif type(pages.get("observed_starts")) is int and pages["observed_starts"] >= 0:
        if pages["observed_starts"] * 5 > verify_limits.MONITOR_LIMITS["pages_builds"] * 4:
            add("Cloudflare Pagesの確認済み下限が無料枠の80%超")
    else:
        add("Cloudflare Pagesの観測値不正")
    worker_key = "cloudflare_worker_invocations"
    workers = fragments.get(worker_key)
    if started.date() != finished.date():
        add("Cloudflare Workersの観測期間不一致")
    elif (codes.get(worker_key) == "analytics_collected_not_quota_evidence"
          and worker_reference(workers, scopes.get("cloudflare_account"), started)):
        if workers["requests"] * 5 > verify_limits.MONITOR_LIMITS["workers_requests"] * 4:
            add("Cloudflare Workersの参考値が無料枠の80%超")
    elif codes.get(worker_key) != "invocations_empty":
        add("Cloudflare Workersの取得失敗")
    if "invoice" in diagnostics:
        add("Cloudflare 請求履歴の取得失敗")
    if diagnostics.get("positive_bill") is True:
        add("Cloudflare 当月の正額請求を確認")
    return errors


def render(status, started, finished, scopes, fragments, partial, checks, audit, invoice,
           diagnostics, errors=None):
    started = native.api.utc_observation_time(started)
    finished = native.api.utc_observation_time(finished)
    current = timedelta(0) <= finished - started <= timedelta(hours=36)
    codes = {item["check"]: item["status"] for item in checks}
    verified = {item["source"] for item in audit["checks"] if item["status"] == "verified"}
    project = scopes["firebase_project"]
    identity = fragments.get("firebase_identity_and_spark", {})
    spark = current and identity.get("project") == project and identity.get("plan") == "Spark"

    def unknown(code):
        return f"{UNKNOWN} ({reason(code if current else 'stale_or_invalid')})"

    identity_status = codes["firebase_identity_and_spark"]
    billing_code = diagnostics.get("billing", "not_collected")
    if diagnostics.get("stage") == "billing":
        billing_code = identity_status
    if spark:
        billing = "無効（Spark）"
    elif current and billing_code == "billing_disabled":
        billing = "無効（Spark未確認）"
    elif current and billing_code == "billing_enabled":
        billing = "有効"
    else:
        billing = unknown(billing_code)
    same_month = started.strftime("%Y-%m") == finished.strftime("%Y-%m")
    paid = current and same_month and invoice is True
    invoice_code = diagnostics.get("invoice", "no_paid_invoice" if same_month else "period_changed")
    blocked = (
        "（取得・閾値・課金の異常あり）" if status == "BLOCKED"
        else "（取得可能な項目で異常なし・UNKNOWNを含む）"
    )
    lines = [
        "## NavMate 無料枠と使用状況",
        "",
        f"総合判定 **{status}**{blocked} ／ 確認時刻 {started:%Y-%m-%d %H:%M:%S} UTC",
        "",
        "| 指標 | 使用量 | 公式無料枠 | 使用率 | 観測・集計終端 UTC | 取得状態 |",
        "|---|---:|---:|---:|---|---|",
    ]

    def row(label, key, metric, provider, confirmed):
        scope = project
        value = observation(key, metric, scope, finished)
        limit = verify_limits.LIMITS[key] if current and provider in verified else None
        ceiling = f"{limit:,}" if limit else unknown("not_verified")
        used = rate = observed = UNKNOWN
        check = key
        code = codes.get(check, "not_collected")
        if (code == "missing_daily_quota" and "daily_quota" not in fragments
                and "daily_quota" not in partial):
            code = codes.get("daily_quota", code)
        state = unknown("stale_or_invalid" if metric is not None else code)
        if current and value is not None:
            count, instant = value
            used = f"{count:,}"
            observed = instant.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")
            state = "OK" if confirmed else "OK (SUMMARY_ONLY)"
            if limit and confirmed:
                rate = "<0.01%" if 0 < count * 10000 < limit else f"{count / limit:.2%}"
        lines.append(f"| {label} | {used} | {ceiling} | {rate} | {observed} | {state} |")
        return value

    for key, label in (
        ("firestore_reads", "日次読み取り（PT・件）"),
        ("firestore_writes", "日次書き込み（PT・件）"),
        ("firestore_deletes", "日次削除（PT・件）"),
        ("firestore_storage_bytes", "保存量（B）"),
        ("firestore_outbound_bytes", "月間送信量（B）"),
    ):
        metric = fragments.get(key)
        if metric is None and (spark or partial.get("verified_project") == project
                               or diagnostics.get("project_only")):
            metric = partial.get(key)
        row("Firestore " + label, key, metric, "firestore", spark)

    workers = "cloudflare_worker_invocations"
    workers_status = unknown(codes[workers])
    reference = None
    if started.date() != finished.date():
        workers_status = unknown("period_changed")
    elif current and codes[workers] == "analytics_collected_not_quota_evidence":
        reference = worker_reference(
            fragments.get(workers), scopes.get("cloudflare_account"), started,
        )
        workers_status = "OK" if reference is not None else unknown("stale_or_invalid")

    if not identity and not partial.get("verified_project"):
        stage = diagnostics.get("stage")
        if stage != "billing":
            label = "Firestore DB確認" if stage == "database" else "Firebase プロジェクト確認"
            lines.extend(["", f"- {label} {unknown(identity_status)}"])

    pages = fragments.get("pages_observed_builds")
    inventory = "cloudflare_pages_inventory"
    pages_status = unknown(codes[inventory])
    pages_count = UNKNOWN
    pages_note = "取得不能"
    if not current:
        pages_note = "観測期限切れ"
    elif not same_month:
        pages_status = unknown("period_changed")
        pages_note = "UTC月切替"
    elif isinstance(pages, dict) and pages.get("month") == started.strftime("%Y-%m"):
        count = pages.get("observed_starts")
        complete = pages.get("retained_scan_complete")
        stage = pages.get("failed_stage")
        valid_count = type(count) is int and 0 <= count <= 2**63 - 1
        if (complete is True and valid_count and stage is None and inventory in fragments
                and codes[inventory] == "inventory_validated_not_evidence"):
            pages_status = "OK"
            pages_count = f"{count:,} 件"
            pages_note = "保持履歴の取得完了"
        if complete is False and stage in ("project_inventory", "deployment_inventory"):
            pages_status += f" ／ {stage.upper()}"
            if stage == "deployment_inventory" and pages.get("has_observations") is True:
                pages_note = "一部取得・開始未確認"
                if valid_count and count > 0:
                    pages_count = f"{count:,} 件"
                    pages_note = "一部取得・欠測あり"

    lines.extend([
        "",
        f"- Cloudflare Pages 取得状態 {pages_status}",
        f"- Cloudflare Pages 当月のビルド開始確認数（UTC・今回の下限） {pages_count} "
        f"（{pages_note}、同一デプロイは1件）",
        "- Cloudflare Pages 月間500回枠の消費数 UNKNOWN（削除・未観測履歴や再試行の計上は未確認）",
        f"- Cloudflare Workers 取得状態 {workers_status}",
        f"- Cloudflare Workers 呼び出し（アカウント全体・参考値） {reference or UNKNOWN}",
        "- Cloudflare Workers Freeプランの適用 UNKNOWN ／ 日次枠の消費数 UNKNOWN"
        "（サンプリングの可能性があり、キャッシュ・拒否分の網羅性は未確認）",
        "",
        "### 課金確認状態",
        "",
        f"- Firebase 課金 {billing}",
        "- Cloudflare 契約情報 "
        + ("取得済み（無料プランの適用はUNKNOWN）"
           if current and codes.get("cloudflare_subscriptions_inventory")
           == "inventory_validated_not_evidence"
           else unknown(codes.get("cloudflare_subscriptions_inventory", "not_collected"))),
        f"- Cloudflare 当月請求書（UTC・paid） {'記録確認' if paid else unknown(invoice_code)}",
        "- Cloudflare 未請求分 UNKNOWN (NOT_COLLECTED)",
    ])
    auxiliary = diagnostics.get("subscription_auxiliary_fields", [])
    if current and isinstance(auxiliary, list):
        fields = sorted({field for field in auxiliary
                         if isinstance(field, str) and field in SUBSCRIPTION_AUX_FIELDS})
        if fields:
            lines.append("- Cloudflare 契約補助情報 UNKNOWN（" + "、".join(fields) + "）")
    if current and diagnostics.get("positive_subscription_state_unknown") is True:
        lines.append("- Cloudflare 契約の正の価格を確認、契約状態 UNKNOWN")
    if errors:
        lines.extend(["", "### 異常", "", *[f"- {label}" for label in errors]])
    return "\n".join(lines)


if __name__ == "__main__":
    mask_account()
