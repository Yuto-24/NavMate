"""Opt-in Actions diagnostics for the existing MSM publication steps."""

import os
import re
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from subprocess import CalledProcessError
from urllib.error import HTTPError

STAGES = {
    "canonical": "公開カタログ確認",
    "preflight": "事前判定",
    "restore": "公開データ復元",
    "generate": "カタログ生成",
    "validate": "生成カタログ検証",
    "build": "ビルド後の再検証",
    "upload": "アップロード前の再検証",
    "candidate": "公開直前の更新判定",
}
RISH = r"http://database\.rish\.kyoto-u\.ac\.jp/arch/jmadata/data/gpv/original/"
DAY = r"([0-9]{4}/[0-9]{2}/[0-9]{2})"
TARGET = r"release\.json|weather/msm/(?:(?:catalog|freshness)\.json|[0-9a-f]{64}\.npz)"
UNCONFIRMED = "今回の公開カタログの生成・期限・鮮度は未確認"
_catalog_reported = False


def write(line: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path and os.environ.get("MSM_SUMMARY_STAGE") in STAGES:
        try:
            with Path(path).open("a", encoding="utf-8") as stream:
                print(f"- {line}", file=stream)
        except OSError:
            # Reporting must not alter the publication verdict.
            pass


def published(generated: datetime | str, expires: datetime | str, now: datetime) -> None:
    global _catalog_reported
    if os.environ.get("MSM_SUMMARY_STAGE") not in STAGES:
        return
    _catalog_reported = True
    try:
        if not isinstance(generated, datetime):
            generated = datetime.fromisoformat(generated)
        if not isinstance(expires, datetime):
            expires = datetime.fromisoformat(expires)
        if generated > now or expires - generated != timedelta(hours=6):
            raise ValueError
        generated, expires = generated.astimezone(UTC), expires.astimezone(UTC)
    except (TypeError, ValueError, OverflowError):
        write(UNCONFIRMED)
        return
    remaining = expires - now
    freshness = ("期限切れ" if remaining <= timedelta(0) else
                 "残り2時間未満" if remaining < timedelta(hours=2) else "有効")
    write(f"公開カタログ（UTC）生成 {generated:%F %T} ／ "
          f"期限 {expires:%F %T} ／ {freshness}（{now:%F %T} 確認）")


def listing(url: str, status: int | None, *, failed: bool = False) -> None:
    match = re.fullmatch(RISH + DAY, url)
    if not match:
        return
    outcome = "取得失敗" if failed else "取得成功"
    if status == 404:
        outcome = "一覧なし・空一覧として処理継続"
    http = f"HTTP {status}" if type(status) is int else "HTTP 未確認"
    write(f"RISH {match[1]}（UTC）{outcome}（{http}）")


def detail(error: Exception) -> str:
    # Never copy arbitrary exception text, URLs, response bodies or tracebacks.
    target = getattr(error, "target", None)
    if isinstance(target, str) and re.fullmatch(TARGET, target):
        return f"`{target}` の整合性検証で不一致"
    message = str(error)
    missing = "Missing or invalid acquired listing"
    match = re.fullmatch(missing + ": " + RISH + DAY, message)
    if match:
        return f"RISH {match[1]}（UTC）の取得済み一覧が不足または無効（HTTP 未確認）"
    match = re.match("Invalid acquired listing: " + RISH + DAY + ": ", message)
    if match:
        return f"RISH {match[1]}（UTC）の取得済み一覧が無効"
    if isinstance(error, HTTPError) and type(error.code) is int:
        match = re.search(r"/(" + TARGET + r")$", error.url or "")
        return f"`{match[1]}` HTTP {error.code}" if match else f"HTTP {error.code}"
    if isinstance(error, CalledProcessError):
        return f"終了コード {error.returncode}"
    if message in {
        "Invalid production catalog", "Invalid freshness source", "Invalid freshness Run",
        "Canonical application identity mismatch", "Invalid canonical asset",
        "Invalid upstream Run", "No forecast run covers all required interpolation times",
        "Producer Run differs from the admitted detected Run",
        "No newer real MSM Run; timestamps alone cannot renew weather",
        "No newly prepared MSM Run; do not publish a renewed retained-only catalog",
        "Invalid catalog before publication", "Invalid Run before publication",
        "Candidate differs from admitted detected Run", "Candidate expired before publication",
        "Invalid production catalog lifecycle", "Invalid production catalog Run",
        "Production catalog lacks retained Run source listings",
        "Unrecognized upstream listing; absence is not confirmed",
        "Empty upstream response is not confirmed absence",
        "Newer upstream Run is incomplete", "Published latest Run has incomplete catalog coverage",
        "Published latest Run missing from complete upstream discovery",
        "No new Run and production freshness warning (less than two hours or expired)",
        "MSM catalog freshness/lifetime invalid", "Newly prepared real MSM Runs required",
        "MSM Run outside retention or in future", "MSM payload symlink forbidden",
        "MSM payload byte length mismatch", "MSM payload Run differs from catalog",
        "Inconsistent MSM region sources", "Incomplete MSM regions",
        "Canonical already has this or a newer Run; no timestamp-only renewal",
    }:
        return message
    return type(error).__name__


@contextmanager
def stage():
    global _catalog_reported
    key = os.environ.get("MSM_SUMMARY_STAGE", "")
    if key not in STAGES:
        yield
        return
    _catalog_reported = False
    try:
        yield
    except Exception as error:
        write(f"**{STAGES[key]} 失敗** — {detail(error)}")
        if key in {"canonical", "preflight", "restore", "candidate"} and not _catalog_reported:
            write(UNCONFIRMED)
        if key in {"canonical", "restore"} or (key == "preflight" and not _catalog_reported):
            write("RISH 一覧取得はスキップ（前工程失敗）")
        write("後続工程はスキップ（前工程失敗）")
        raise
    else:
        write(f"{STAGES[key]} 成功")
