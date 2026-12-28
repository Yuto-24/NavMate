"""Display a local terminal summary of free-tier usage and billing visibility."""

from __future__ import annotations

import os
import sys
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

try:
    from . import collect_providers as native
    from . import operations, quota_details, verify_limits
except ImportError:
    import collect_providers as native
    import operations
    import quota_details
    import verify_limits

UNKNOWN = "UNKNOWN"
JST = ZoneInfo("Asia/Tokyo")


def local_time(value):
    return value.astimezone(JST).strftime("%Y-%m-%d %H:%M:%S")


def current(name, value, now):
    observed = native.timestamp(value["observed_at"])
    if not now - timedelta(hours=36) <= observed <= now:
        return False
    try:
        operations.quota_window(name, value, now, observed)
    except ValueError:
        return False
    return True


def render(started, finished, fragments, checks, partial, audit):
    limits = audit.get("limits", {}) if audit["status"] == "OK" else {}
    statuses = {item["check"]: item["status"] for item in checks}
    clock_ok = started <= finished <= started + timedelta(hours=36)

    def reason(key):
        code = statuses.get(key, "")
        prefix = "Cloud Billing " if code.startswith("billing_http_") else ""
        code = code.removeprefix("billing_")
        if len(code) == 8 and code.startswith("http_") and code[5:].isdigit():
            return f"{prefix}HTTP {int(code[5:])}"
        return {
            "no_data": "計測なし",
            "missing_credential": "未認証",
            "missing_or_invalid_scope": "対象未設定・不正",
            "missing_verified_database": "対象データベース未確認",
            "missing_verified_cache": "キャッシュ使用量未確認",
            "request_budget_exhausted": "照会上限に到達",
            "incomplete_operation_classes": "操作種別に欠測",
            "unexpected_metric_labels": "集計対象の操作種別が未確定",
            "incomplete_daily_coverage": "日次の計測に欠測",
            "inconsistent_observation_period": "観測期間が不一致",
            "cache_configuration_exceeds_free": "無料枠を超える設定または設定値不正",
            "unverified_metric_unit": "計測単位が未確認",
            "transport_failed": "通信失敗",
            "inventory_changed_during_pagination": "取得中に一覧が変化",
            "quota_limit_mismatch": "日次上限が公式枠と不一致",
            "quota_not_visible": "日次リセット直後の計測待ち",
            "invalid_quota_interval": "集計期間が不一致",
        }.get(code, "取得・検証失敗")

    def status(key, success):
        return success if key in fragments and clock_ok else f"{UNKNOWN}（{reason(key)}）"

    lines = [
        "# NavMate 無料枠・課金監視（本人端末専用）",
        "",
        f"照会基準 {local_time(started)} JST / 照会完了 {local_time(finished)} JST",
        "",
        "総合判定 BLOCKED（監視未成立） / 課金抑止・共有枠 UNKNOWN",
        "",
        "Firebase " + status("firebase_identity_and_spark", "Spark")
        + " / Cloudflare 契約 "
        + status("cloudflare_subscriptions_inventory", "UNKNOWN（契約種別未確認）"),
        "",
        "| 項目 | 使用量 | 公式無料枠 | 残り | 観測・集計終端 JST | 状態・不明理由 |",
        "|---|---:|---:|---:|---|---|",
    ]
    if not limits:
        lines.insert(5, "公式無料枠の照合に失敗しました。")
    if not clock_ok:
        lines.insert(5, "照会時刻が不正または期限切れです。")

    def row(label, key, note, used=None, observed=UNKNOWN, *, confirmed=False):
        limit = limits.get(key)
        remaining = UNKNOWN
        if confirmed and limit is not None:
            remaining = f"{max(0, limit - used):,}"
            if used / limit >= 0.8:
                note = "警告 80%以上 " + note
        usage = UNKNOWN if used is None else f"{used:,}"
        ceiling = UNKNOWN if limit is None else f"{limit:,}"
        lines.append(f"| {label} | {usage} | {ceiling} | {remaining} | {observed} | {note} |")

    day = started.astimezone(native.PACIFIC).date()
    daily = fragments.get("daily_quota", {})
    daily_checked = "daily_quota" in fragments or "daily_quota" in statuses
    for key, label in (
        ("firestore_reads", "読み取り"), ("firestore_writes", "書き込み"),
        ("firestore_deletes", "削除"), ("firestore_storage_bytes", "保存量"),
    ):
        storage = key.endswith("_bytes")
        label = f"Firestore {label} " + ("(B)" if storage else f"({day} PT・件)")
        metric = fragments.get(key)
        subtotal = partial.get(key)
        if not clock_ok or (not storage and day != finished.astimezone(native.PACIFIC).date()):
            row(label, key, "期間切替・期限切れ")
        elif key in daily:
            value = daily[key]
            note = "日次枠の計上値（PT）"
            if subtotal:
                note += f' / 操作記録の参考小計 {subtotal["used"]:,} 件'
            verified = "firebase_identity_and_spark" in fragments
            if not verified:
                note += " / 課金情報の取得に失敗"
            row(label, key, note, value["used"],
                local_time(native.timestamp(value["observed_at"])), confirmed=verified)
        elif metric and current(key, metric, finished):
            matched = storage or not daily_checked
            row(label, key, "最終観測時点" if matched else "操作記録のみ・日次枠未確認",
                metric["used"], local_time(native.timestamp(metric["observed_at"])),
                confirmed=matched)
        elif subtotal and statuses[key] == "unverified_billing":
            if current(key, subtotal, finished):
                row(label, key, "課金情報の取得に失敗", subtotal["used"],
                    local_time(native.timestamp(subtotal["observed_at"])))
            else:
                row(label, key, "期限切れ")
        elif subtotal:
            detail = reason(key)
            if statuses[key] == "unexpected_metric_labels":
                detail = "NOT_FOUND を含む・日計未確定"
            note = f'参考小計 {subtotal["used"]:,} 件（{detail}）'
            row(label, key, note, observed=local_time(native.timestamp(subtotal["observed_at"])))
        else:
            note = "期限切れ" if metric else reason(key)
            if not storage and "daily_quota" in fragments:
                note += " / 日次枠の対応系列なし"
            row(label, key, note)
    if "daily_quota" in statuses:
        row("Firestore 日次枠", None, reason("daily_quota"))
    row("Firestore 月間転送 (B)", "firestore_outbound_bytes",
        "月次転送量の指標と観測不能の条件が未確認")

    row("GitHub Compute 付属枠 (USD)", None,
        "公開OSSの標準GitHub-hosted runnerは対象外（キャッシュ等は別）")
    key = "actions_cache_storage_bytes"
    usage = fragments.get("github_cache_usage")
    config = fragments.get("github_cache_configuration")
    if usage and clock_ok and current(key, usage, finished):
        row("GitHub キャッシュ (B)", key, "照会時の無料枠との差（約5分の遅延あり）",
            usage["used"], confirmed=True)
        if config:
            limit = config["configured_limit"]
            lines.append(f'| GitHub 設定上限 (B) | {usage["used"]:,} | — | '
                         f'{max(0, limit - usage["used"]):,} | UNKNOWN | 上限 {limit:,} B |')
        else:
            row("GitHub 設定上限 (B)", None, reason("github_cache_configuration"))
    else:
        row("GitHub キャッシュ (B)", key, "期限切れ" if usage else reason("github_cache_usage"))
    for sku, label in (
        ("actions_storage", "Actions ストレージ"), ("packages_storage", "Packages"),
        ("actions_cache_storage", "キャッシュ"),
    ):
        name = f"github_{sku}_summary"
        summary = fragments.get(name)
        label = f"GitHub {label} ({started:%Y-%m} UTC)"
        if not clock_ok or (started.year, started.month) != (finished.year, finished.month):
            row(label, None, "期間切替・期限切れ")
        elif summary and summary["unit"].lower() in ("gb-hr", "gb-hours", "gigabyte-hours"):
            net = "明細の純額あり" if summary["netAmount"] > 0 else "明細の純額 0"
            row(label, None, f"総数量 GB-hours / {net}（共有枠・課金抑止は未確認）",
                summary["grossQuantity"])
        elif not summary and statuses.get(name) == "http_404":
            row(label, None, "HTTP 404（権限と対象を確認）")
        else:
            row(label, None, "集計単位・対象範囲が未確認" if summary else reason(name))
    if "artifacts" in fragments and clock_ok:
        count, size = fragments["artifacts"]
        row("GitHub 有効アーティファクト (B)", None, f"対象リポジトリ {count:,} 件", size)
    elif "artifacts" in statuses:
        row("GitHub 有効アーティファクト (B)", None, reason("artifacts"))

    name = "cloudflare_pages_inventory"
    note = "履歴からビルド数を確定できません"
    if not clock_ok or (started.year, started.month) != (finished.year, finished.month):
        note = "期間切替・期限切れ"
    elif "pages_activity" in fragments:
        counts = fragments["pages_activity"]
        note = (f'保持分の開始記録 {counts["started"]:,}、スキップ {counts["skipped"]:,}、'
                f'直接アップロード {counts["direct"]:,}、未分類 {counts["other"]:,}')
    elif "pages_activity" in statuses:
        note = reason("pages_activity") + " / " + note
    elif name not in fragments:
        note = reason(name) + " / " + note
    row("Pages 月間ビルド (件)", "pages_builds", note)
    name = "cloudflare_worker_invocations"
    if not clock_ok or started.date() != finished.date():
        note = "期間切替・期限切れ"
    elif name in fragments:
        note = (f'参考値 アカウント全体の呼び出し {fragments[name]["requests"]:,} 件'
                '（全リクエスト未確認）')
    else:
        note = reason(name)
    row(f"Workers ({started:%Y-%m-%d} UTC・件)", "workers_requests", note)
    history = fragments.get("cloudflare_billing_history")
    if (history and clock_ok and history["month"] == started.strftime("%Y-%m")
            and (started.year, started.month) == (finished.year, finished.month)):
        for currency, value in sorted(history["currencies"].items()):
            row(f"Cloudflare 請求イベント ({currency}, {history['month']} UTC)", None,
                f"{value['events']} 件 / 未払い残額 {value['amount_to_pay']:f} "
                "（未請求利用額・確定請求総額とは別）", value["amount"])
        if not history["currencies"]:
            row("Cloudflare 請求イベント", None, "当月 charge 記録なし（未請求利用額は未確認）")
        for currency, value in sorted(history.get("invoices", {}).items()):
            row(f"Cloudflare 請求書 ({currency}, {history['month']} UTC)", None,
                f"{value['events']} 件 / 未払い残額 {value['amount_remaining']:f} "
                "（API支払額・総請求額とは別。未請求利用額は未確認）",
                value["amount_to_pay"])
        if history["other_events"]:
            row("Cloudflare その他請求イベント", None, "charge 以外は集計対象外",
                history["other_events"])
    else:
        row("Cloudflare 確定請求", None,
            reason("cloudflare_billing_history") if "cloudflare_billing_history" in statuses
            else "利用量だけでは請求総額と支払状態を特定できません")
    return "\n".join(lines)


def main(argv=()):
    if (
        "CI" in os.environ or "GITHUB_ACTIONS" in os.environ
        or tuple(argv) not in ((), ("--details",))
        or not sys.stdin.isatty() or not sys.stdout.isatty()
    ):
        return 2
    started = datetime.now(UTC)
    partial = {}
    fragments, checks = native.collect_fragments(os.environ, started, partial=partial)
    if argv:
        quota_details.collect(os.environ, started, fragments, checks, partial)
    audit = verify_limits.audit(started)
    print(render(started, datetime.now(UTC), fragments, checks, partial, audit))
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
