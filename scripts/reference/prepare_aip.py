import argparse
import base64
import json
import os
import re
import subprocess
import sys
from datetime import UTC, date, datetime
from http.client import HTTPConnection
from pathlib import Path
from tempfile import mkdtemp
from zipfile import ZipFile

from scripts.reference.aip_maps import BASE, maps
from scripts.reference.aip_pdf import REF, edition, new_edition
from scripts.reference.build_aip_runtime import ROOT, digest, encoded, require
from scripts.reference.diff_airports import compare, read_pack

DESCRIPTION = (
    "Python CLI to fetch previous and new official AIP editions from SWIM, "
    "build a registry, and prepare a diff PR. Not for operational use."
)
TITLE = "隔離データ差分PR（発効日 {cycle}・運航利用不可）"
BODY = """発効日 {cycle} の隔離データ差分PRです。
空域表示と経路・帰投計算への影響をレビューする資料であり、
原本転載なし・運航利用不可・本番適用なしです。

## 変更件数
- 公式新旧版の空港 {airports} 件
- 地図データ {layers} レイヤー
- 登録値と新版の空港差 {registered} 件

## 確認方法と区分
- 変更項目、出典、日付、検証、未確認は review.json で確認してください。
- S2004 AD 2.2 と S2002 PDF・地図、現行台帳比較は別区分です。

## 実施済みの検証
- チェックサム
- AD2抽出・ARP照合
- 参照pack再読込

## 未確認事項
- 採否
- 配信条件

Release: not-required
Reason: 隔離データの差分レビュー用PRであり本番適用なしのため

## Pending release notes
None"""


def receipt(directory, previous, cycle, codes):
    files = {}
    for name in [
        "AD2_Combine.zip",
        "Documents.zip",
        f"ENR_{cycle}.pdf",
        f"Check_list_{cycle}.pdf",
        f"KML_{cycle}.zip",
        f"Shapefile_{cycle}.zip",
        *[f"old/{c}.pdf" for c in codes],
    ]:
        path = directory / name
        if name.endswith(".zip"):
            with ZipFile(path) as z:
                require(
                    z.namelist()
                    and len(z.namelist()) == len(set(z.namelist()))
                    and z.testzip() is None,
                    name,
                )
        files[name] = dict(
            sha256=digest(path.read_bytes()),
            size=path.stat().st_size,
            retrieved_utc=datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat(),
        )
    return dict(previous=previous, cycle=cycle, files=files)


def change_key(previous, cycle, official, registered, layers, variations):
    def values(report):
        return {
            code: {
                field: [(row[side] or {}).get(field) for side in ("before", "after")]
                for field in row["fields"]
            }
            for code, row in report["changes"].items()
        }

    changes = [values(official), values(registered), layers, variations]
    return digest(encoded([previous, cycle, changes])) if any(changes) else None


def prepare(directory, output, cycle, reuse):
    manifest = json.loads((BASE / "source_manifest.json").read_bytes())
    previous = manifest["effective_date"].replace("-", "")
    require(
        re.fullmatch(r"\d{8}", cycle)
        and previous < cycle
        and date.fromisoformat(cycle) <= datetime.now(UTC).date(),
        cycle,
    )
    registered = read_pack(REF / "default")
    codes = sorted(registered.airports)
    if not reuse:
        directory.mkdir(mode=0o700)
        subprocess.run(
            ["node", ROOT / "web/scripts/fetch-aip.mjs", directory, previous, cycle, *codes],
            check=True,
        )
    sources = receipt(directory, previous, cycle, codes)
    path = directory / "receipt.json"
    if reuse:
        saved = json.loads(path.read_bytes())
        for name, record in sources["files"].items():
            require(saved["files"].get(name) == record, f"{path.name} {name}")
        require(saved == sources, path.name)
    else:
        path.write_bytes(encoded(sources))
    layers, counts, prior, arp, facilities = maps(directory, cycle)
    old, old_pages = edition(
        output,
        registered,
        previous,
        lambda code: (f"{code}.pdf", (directory / "old" / f"{code}.pdf").read_bytes()),
        prior,
        "S2004",
    )
    new, new_pages, stations = new_edition(directory, output, registered, cycle, arp, facilities)
    official = compare(old, new)
    catalog = compare(registered, new)
    variations = {
        k: {"before": v["before"], "after": v["after"]}
        for k, v in stations.items()
        if v["before"] != v["after"]
    }
    key = change_key(previous, cycle, official, catalog, layers, variations)
    return dict(
        sources=sources,
        base_manifest_sha256=digest((BASE / "source_manifest.json").read_bytes()),
        S2004=old_pages,
        S2002=new_pages,
        official=official,
        registered=catalog,
        layers=layers,
        counts=counts,
        stations=stations,
        verified=["RJFM AD 2.12", "MZE AD 2.19 / ENR 4.1", "KS4-3 ENR 5.3-21"],
        key=key,
    )


def proposal(report, api):
    key = report["key"]
    if not key:
        return None
    branch = f"aip/{key}"
    page = 1
    while pulls := api(f"/pulls?state=all&page={page}"):
        for pull in pulls:
            if pull["head"]["ref"] == branch or key in (pull.get("body") or ""):
                return pull["number"]
        page += 1
    cycle = report["sources"]["cycle"]
    title = TITLE.format(cycle=cycle)
    body = BODY.format(
        cycle=cycle,
        airports=len(report["official"]["changes"]),
        registered=len(report["registered"]["changes"]),
        layers=len(report["layers"]),
    )
    path = f"/contents/aip/{key}/review.json"
    data = (json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()
    api(
        path,
        dict(
            branch="main", new_branch=branch, message=title, content=base64.b64encode(data).decode()
        ),
    )
    return api("/pulls", dict(head=branch, base="main", title=title, body=body + f"\n\n`{key}`"))[
        "number"
    ]


def local_api(target):
    match = re.fullmatch(r"(\d{1,5})/([\w-]+/[\w-]+)", target)
    require(match, "--gitea")
    token = os.environ["AIP_GITEA_TOKEN"]

    def request(path, payload=None):
        conn = HTTPConnection("127.0.0.1", int(match[1]), timeout=30)
        try:
            conn.request(
                "POST" if payload else "GET",
                f"/api/v1/repos/{match[2]}{path}",
                encoded(payload) if payload else None,
                {"Authorization": "token " + token, "Content-Type": "application/json"},
            )
            response = conn.getresponse()
            require(200 <= response.status < 300, f"{path} {response.status}")
            return json.load(response)
        finally:
            conn.close()

    require(request("")["private"], "--gitea")
    return request


def main():
    parser = argparse.ArgumentParser(description=DESCRIPTION)
    parser.add_argument("directory", type=Path)
    parser.add_argument("cycle")
    parser.add_argument("--reuse", action="store_true")
    parser.add_argument("--gitea", metavar="PORT/OWNER/REPO")
    args = parser.parse_args()
    directory = args.directory.resolve()
    require(not directory.is_relative_to(ROOT), "directory")
    output = Path(mkdtemp(prefix="aip-", dir=directory.parent))
    print(output, flush=True)
    try:
        report = prepare(directory, output, args.cycle, args.reuse)
        (output / "review.json").write_bytes(encoded(report))
        if args.gitea and report["key"]:
            print(proposal(report, local_api(args.gitea)))
    except Exception as exc:
        reason = str(exc)[:180] if type(exc) in (ValueError, KeyError) else type(exc).__name__
        (output / "failure.json").write_bytes(encoded(dict(error=reason)))
        sys.exit(f"Conversion or validation failed and data was not updated ({reason})")


if __name__ == "__main__":
    main()
