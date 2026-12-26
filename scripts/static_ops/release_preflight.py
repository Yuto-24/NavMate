"""Read-only release routing against the actual approved production application.

A recognized migration is a request for evidence, never publication approval.
Publication reads exact push CI evidence. Read-only probe jobs run isolated app images.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "src")]

from scripts.static_ops import app_release as app  # noqa: E402
from scripts.static_ops import source_ci  # noqa: E402

KINDS = (
    "reference-snapshot-writer-fence",
    "forecast-model-selection",
    "aip-reference-source-writer-fence",
)
SCHEMA = "data/schemas/project.schema.json"
WRITER = "web/src/localProjectRepository.ts"
DECLARATION = "data/schemas/project-compatibility.json"


def database_version(operator, sha: str) -> int:
    source = operator.git("show", f"{sha}:{WRITER}")
    # Recognize the existing writer syntax, not arbitrary TypeScript expressions.
    # Mask comments/literals so examples cannot supply an open call or a version.
    literal = re.compile(
        r"//[^\n]*|/\*.*?\*/|'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`\\])*`",
        re.S,
    )

    def mask(match):
        text = match.group()
        if text.startswith("`"):
            app.require(text in (
                "`${LOCAL_DATABASE}.${scope}`",
                "`${LOCAL_DATABASE}.${this.context.account_id}`",
            ), "Unknown database writer template")
        return " " if text.startswith(("//", "/*")) else " LITERAL "

    source = literal.sub(mask, source)
    calls = list(re.finditer(r"this\.factory\(\)\.open\(", source))
    app.require(
        len(calls) == 1 and len(re.findall(r"\.open\s*\(", source)) == 1
        and len(re.findall(r"\bfactory\b", source)) == 2
        and len(re.findall(r"\bindexedDB\b", source)) == 1
        and "private readonly factory: () => IDBFactory = () => indexedDB," in source,
        "Unknown database writer contract",
    )
    # Bind the call to the existing database() implementation. A second helper's
    # open cannot stand in for a computed/aliased call in the actual writer.
    prefix = re.compile(
        r"private database\(\): Promise<IDBDatabase> \{\s*"
        r"return new Promise\(\(resolve, reject\) => \{\s*"
        r"(?:const scope = this\.context\?\.storage_id \?\? this\.context\?\.account_id;\s*)?"
        r"const request = this\.factory\(\)\.open\("
    )
    writer = prefix.search(source)
    app.require(writer is not None and writer.end() == calls[0].end(),
                "Unknown database writer implementation")
    args = re.match(
        r"(?:scope|this\.context\?\.account_id) \?\s+LITERAL\s+: LOCAL_DATABASE,\s*"
        r"(1|LOCAL_DATABASE_VERSION)\s*\)", source[writer.end():]
    )
    app.require(args is not None, "Unknown database writer version argument")
    versions = re.findall(r"export const LOCAL_DATABASE_VERSION = ([1-9][0-9]*);", source)
    if args[1] == "1":
        app.require(not re.search(r"\bLOCAL_DATABASE_VERSION\b", source),
                    "Ambiguous database writer version")
        return 1
    app.require(len(versions) == 1
                and len(re.findall(r"\bLOCAL_DATABASE_VERSION\b", source)) == 2,
                "Unknown database writer version declaration")
    return int(versions[0])


def declared(operator, sha, current):
    if not operator.git("ls-tree", "--name-only", sha, "--", DECLARATION):
        return False
    try:
        value = json.loads(operator.git("show", f"{sha}:{DECLARATION}"))
    except ValueError:
        return False
    return value == {
        "conversion": "none",
        "before_blob": operator.source_digest(current, SCHEMA),
        "after_blob": operator.source_digest(sha, SCHEMA),
    }


def actual_records(operator, sha, current):
    from scripts.static_ops.migration_evidence import actual_versions

    with tempfile.TemporaryDirectory() as name:
        result = actual_versions(operator, sha, current, Path(name), no_conversion=True)
    return {"sha": sha, "current_sha": current, "sample_sha256": result["sample_sha256"]}


def source_records(operator, sha, current):
    tooling = operator.git("rev-parse", "HEAD")
    for path in (
        source_ci.WORKFLOW, "scripts/static_ops/release_preflight.py",
        "scripts/static_ops/migration_evidence.py", "scripts/static_ops/migration_probe.py",
        "scripts/static_ops/app_release.py", "Dockerfile",
        "tests/integration/test_local_calculation.py",
    ):
        app.require(operator.source_digest(sha, path) == operator.source_digest(tooling, path),
                    "Project compatibility CI recipe differs from trusted tooling")
    return source_ci.require_success(
        operator.gh, sha, main_only=operator.source_branch(sha) == "main", records_from=current
    )


def classify(operator, sha: str, current: str, *, verify=source_records) -> dict:
    changed = [
        path
        for path in app.COMPATIBILITY
        if operator.source_digest(sha, path) != operator.source_digest(current, path)
    ]
    result = {
        "route": "BLOCKED",
        "kind": None,
        "changed_contracts": changed,
        "publication_authorized": False,
    }
    if any(path != SCHEMA for path in changed):
        return {**result, "reason": "Rules or index changes require individual migration review"}
    if not changed:
        if database_version(operator, sha) != database_version(operator, current):
            return {
                **result,
                "reason": "Database version changed outside a supported schema migration",
            }
        return {
            **result,
            "route": "AUTOMATIC",
            "reason": "Existing access and data contracts unchanged",
        }
    matches = []
    for kind in KINDS:
        try:
            operator.schema_shape(sha, current, kind)
        except app.Blocked:
            continue
        matches.append(kind)
    if declared(operator, sha, current):
        if matches:
            return {**result,
                    "reason": "No-conversion declaration conflicts with detected migration"}
        writer_changed = database_version(operator, sha) != database_version(operator, current)
        if writer_changed:
            try:
                operator.schema_shape(sha, current, app.TAB_RECOVERY)
            except app.Blocked as error:
                return {**result, "reason": str(error)}
        try:
            evidence = verify(operator, sha, current)
        except (app.Blocked, source_ci.Unavailable) as error:
            return {**result,
                    "reason": f"Existing Project readback check failed or missing: {error}"}
        if writer_changed:
            return {
                **result,
                "route": "MANUAL_LOCAL",
                "kind": app.TAB_RECOVERY,
                "evidence": evidence,
                "required_checks": ["old_to_new", "old_writer_fenced", "storage_sync_roundtrip"],
                "reason": "IndexedDB 3 to 4 and optional eoc_one_minute require manual migration",
                "next_step": "Use WSL prepare with --schema-transition and three reviewed reports",
            }
        return {**result, "route": "AUTOMATIC", "kind": "no-conversion", "evidence": evidence,
                "reason": "Old Project readback verified for normal routing"}
    if not matches:
        return {**result,
                "reason": "Matching no-conversion declaration or migration procedure required"}
    if len(matches) != 1:
        return {**result, "reason": "Unknown or ambiguous schema migration"}
    kind = matches[0]
    if kind != KINDS[2]:
        return {
            **result,
            "kind": kind,
            "reason": "Known legacy contract has no automated evidence recipe; individual migration required",  # noqa: E501
            "next_step": "Use the separately reviewed legacy migration procedure",
        }
    return {
        **result,
        "route": "MANUAL",
        "kind": kind,
        "next_step": "Review evidence in Firestore Console, dispatch prepare-migration, then review the prepared plan and approve publish-migration",  # noqa: E501
        "reason": (
            "Recognized contract; pinned compatibility evidence and explicit approval required"
        ),
        "required_checks": [
            "old_to_new",
            "old_writer_coexistence" if kind == KINDS[1] else "old_writer_fenced",
            "storage_sync_roundtrip",
        ],
    }


def inspect(operator, sha: str, current: str, *, verify=source_records) -> dict:
    app.require(re.fullmatch(r"[0-9a-f]{40}", sha), "Full candidate commit required")
    app.require(re.fullmatch(r"[0-9a-f]{40}", current), "Full approved commit required")
    canonical = app.release(app.gate.ORIGIN, current)
    app.require(
        canonical.get("commit") == current
        and canonical.get("dirty") is False
        and isinstance(canonical.get("configuration"), dict),
        "Canonical, approved source or public configuration mismatch",
    )
    for commit in (current, sha):
        operator.git("fetch", "origin", commit)
        app.require(
            operator.git("rev-parse", commit + "^{commit}") == commit, "Source identity mismatch"
        )
    result = classify(operator, sha, current, verify=verify)
    again = app.release(app.gate.ORIGIN, current)
    app.require(
        all(again.get(key) == canonical.get(key) for key in ("commit", "dirty", "configuration")),
        "Production changed during preflight",
    )
    return {
        **result,
        "candidate_sha": sha,
        "current_sha": current,
        "tooling_sha": operator.git("rev-parse", "HEAD"),
        "configuration_digest": app.fingerprint(canonical["configuration"]),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--probe", action="store_true",
                        help="Run exact-version readback in a credential-free job")
    args = parser.parse_args()
    try:
        result = inspect(app.Operator(), args.sha, os.environ.get("STATIC_APPROVED_SHA", ""),
                         verify=actual_records if args.probe else source_records)
    except Exception:
        # Provider details and full configuration inventories are private.
        result = {
            "route": "BLOCKED",
            "publication_authorized": False,
            "reason": "Preflight unavailable; reconcile production and access before retry",
        }
    raw = json.dumps(result, sort_keys=True)
    print(raw)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
            output.write("## Release route\n\n```json\n" + raw + "\n```\n")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write("route=" + result["route"] + "\n")
    return 1 if result["route"] == "BLOCKED" else 0


if __name__ == "__main__":
    raise SystemExit(main())
