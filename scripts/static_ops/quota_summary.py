import os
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
INVALID = (native.api.ProbeError, KeyError, ValueError, TypeError, AttributeError,
           OverflowError, IndexError)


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


def invoice_record(client, env, now):
    try:
        account = native.api.identifier(env, "CLOUDFLARE_ACCOUNT_ID", r"[a-f0-9]{32}")
        return quota_details.cloudflare_billing_history(client, account, now, monitor=True)
    except INVALID:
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


def render(status, started, finished, scopes, fragments, partial, checks, audit, invoice):
    current = started <= finished <= started + timedelta(hours=36)
    verified = {item["source"] for item in audit["checks"] if item["status"] == "verified"}
    project = scopes["firebase_project"]
    repo = scopes["github_repository"]
    identity = fragments.get("firebase_identity_and_spark", {})
    spark = current and identity.get("project") == project and identity.get("plan") == "Spark"
    billing = "無効（Spark）" if spark else UNKNOWN
    if current and any(c["check"] == "firebase_identity_and_spark"
                       and c["status"] == "billing_enabled" for c in checks):
        billing = "有効"
    paid = current and invoice is True and started.strftime("%Y-%m") == finished.strftime("%Y-%m")
    lines = [
        "## NavMate 無料枠と使用状況",
        "",
        f"総合判定 **{status}** ／ 確認時刻 {started:%Y-%m-%d %H:%M:%S} UTC",
        "",
        "| 指標 | 使用量 | 公式無料枠 | 使用率 | 観測・集計終端 UTC | 取得状態 |",
        "|---|---:|---:|---:|---|---|",
    ]

    def row(label, key, value, provider, confirmed):
        limit = verify_limits.LIMITS[key] if current and provider in verified else None
        ceiling = f"{limit:,}" if limit else UNKNOWN
        used = rate = observed = state = UNKNOWN
        if current and value is not None:
            count, instant = value
            used = f"{count:,}"
            observed = instant.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")
            state = "OK"
            if limit and confirmed:
                rate = "<0.01%" if 0 < count * 10000 < limit else f"{count / limit:.2%}"
        lines.append(f"| {label} | {used} | {ceiling} | {rate} | {observed} | {state} |")

    for key, label in (
        ("firestore_reads", "日次読み取り（PT・件）"),
        ("firestore_writes", "日次書き込み（PT・件）"),
        ("firestore_deletes", "日次削除（PT・件）"),
        ("firestore_storage_bytes", "保存量（B）"),
        ("firestore_outbound_bytes", "月間送信量（B）"),
    ):
        metric = fragments.get(key)
        if metric is None and (spark or partial.get("verified_project") == project):
            metric = partial.get(key)
        row("Firestore " + label, key, observation(key, metric, project, finished),
            "firestore", spark)

    cache = observation("actions_cache_storage_bytes", fragments.get("github_cache_usage"),
                        repo, finished)
    row("GitHub Actions キャッシュ（B）", "actions_cache_storage_bytes", cache, "github", True)
    config = fragments.get("github_cache_configuration")
    configured = UNKNOWN
    if current and cache and observation("actions_cache_storage_bytes", config, repo, finished):
        size = config.get("configured_limit")
        if type(size) is int and 0 < size <= verify_limits.LIMITS["actions_cache_storage_bytes"]:
            configured = f"{size:,}"

    def fetched(name):
        if name == "cloudflare_worker_invocations" and started.date() != finished.date():
            return UNKNOWN
        return "OK" if current and name in fragments else UNKNOWN

    lines.extend([
        "",
        f"- GitHub Actions キャッシュ設定上限（B） {configured}",
        f"- Cloudflare Pages 取得状態 {fetched('cloudflare_pages_inventory')}",
        f"- Cloudflare Workers 取得状態 {fetched('cloudflare_worker_invocations')}",
        "",
        "### 課金確認状態",
        "",
        f"- Firebase 課金 {billing}",
        "- GitHub 月次課金 UNKNOWN",
        f"- Cloudflare 当月請求書（UTC・paid） {'記録確認' if paid else UNKNOWN}",
        "- Cloudflare 未請求分 UNKNOWN",
    ])
    return "\n".join(lines)


if __name__ == "__main__":
    mask_account()
