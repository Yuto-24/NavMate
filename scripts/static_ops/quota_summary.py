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
        return quota_details.cloudflare_billing_history(client, account, now, monitor=True)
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


def render(status, started, finished, scopes, fragments, partial, checks, audit, invoice,
           diagnostics):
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
    blocked = "（必要なプラン等の確認証拠が不足）" if status == "BLOCKED" else ""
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
        f"- Cloudflare 当月請求書（UTC・paid） {'記録確認' if paid else unknown(invoice_code)}",
        "- Cloudflare 未請求分 UNKNOWN (NOT_COLLECTED)",
    ])
    return "\n".join(lines)


if __name__ == "__main__":
    mask_account()
