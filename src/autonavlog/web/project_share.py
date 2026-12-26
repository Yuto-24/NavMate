from __future__ import annotations

import json
import re
import secrets
from calendar import monthrange
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from autonavlog.application.navlog_display import refresh_thirty_degree_cut
from autonavlog.application.readiness_service import ReadinessService
from autonavlog.domain.enums import IssueSeverity
from autonavlog.domain.project import JST
from autonavlog.local_persistence import LocalProjectRecord, migrate_record
from autonavlog.project_exchange import export_project
from autonavlog.web.migration_remote import GoogleIdentity, decode_fields, encode_fields
from autonavlog.web.sync_payload import decode_payload, encode_payload

type Document = dict[str, Any]
type Expiry = Literal["default"] | int | None


def expiry_time(now: int, expiry: Expiry) -> int | None:
    if expiry == "default":
        start = datetime.fromtimestamp(now / 1000, JST)
        year, month = divmod(start.year * 12 + start.month - 1 + 6, 12)
        day = min(start.day, monthrange(year, month + 1)[1])
        end = start.replace(year=year, month=month + 1, day=day)
        return int(end.timestamp()) * 1000 + now % 1000
    if expiry is not None and (type(expiry) is not int or expiry <= now):
        raise ValueError("SHARE_EXPIRY")
    return expiry


def snapshot(record: LocalProjectRecord, readiness: ReadinessService) -> Document:
    last = record.lastCalculation
    if not last or not last.outcome.converged or not last.outcome.display_rows:
        raise ValueError("SHARE_RECALCULATE")
    for project in (record.draft, last.project):
        result = readiness.evaluate(project, last.outcome)
        if (result.fingerprints.calculation_input != last.calculation_fingerprint
                or not result.evaluation.calculation_is_current
                or any(i.effective_severity == IssueSeverity.BLOCKER
                       for i in result.evaluation.effective_issues)):
            raise ValueError("SHARE_RECALCULATE")
    if record.draft.pilot_name or record.draft.ship_identifier:
        raise ValueError("SHARE_SCOPE_UNCONFIRMED")
    outcome = last.outcome.model_copy(deep=True)
    if record.draft.weather_mode == "FORECAST" and (
        not outcome.selected_forecast_model or not outcome.selected_forecast_run_id
    ):
        raise ValueError("SHARE_RECALCULATE")
    refresh_thirty_degree_cut(outcome)
    return {
        "format": "navmate.share", "version": 1,
        "project": json.loads(export_project(record.draft)),
        "calculation": outcome.model_dump(mode="json", include={
            "display_rows", "summary", "fuel_plan", "selected_forecast_model",
            "selected_forecast_run_id", "policy_version", "performance_table_version",
        }),
    }


def _project_path(owner: str, account: str, project: str) -> str:
    if not re.fullmatch(r"account_v1_[a-f0-9]{64}|account_v2_[a-f0-9-]{36}", account):
        raise ValueError("SHARE_ACCOUNT")
    prefix = f"googleAccounts/{owner}"
    if account.startswith("account_v2_"):
        prefix += f"/generations/{account}"
    return f"{prefix}/projects/{UUID(project)}"


class ProjectShares:
    def __init__(self, database: str, post: Callable[[str, Document], Any],
                 readiness: ReadinessService, now: Callable[[], int]) -> None:
        self.root = f"projects/{database}/databases/(default)/documents"
        self.post = post
        self.readiness = readiness
        self.now = now

    @contextmanager
    def _transaction(self) -> Iterator[str]:
        tx = self.post(":beginTransaction", {"options": {"readWrite": {}}})["transaction"]
        try:
            yield tx
        except Exception:
            self.post(":rollback", {"transaction": tx})
            raise

    def _get(self, tx: str, path: str) -> Document:
        name = f"{self.root}/{path}"
        rows = self.post(":batchGet", {"documents": [name], "transaction": tx})
        found = rows[0].get("found")
        if not found or found["name"] != name:
            raise LookupError("SHARE_UNAVAILABLE")
        return decode_fields(found["fields"])

    def _commit(self, tx: str, *writes: Document) -> None:
        self.post(":commit", {"transaction": tx, "writes": list(writes)})

    def _source(self, tx: str, owner: str, account: str, project: str) -> Document:
        path = _project_path(owner, account, project)
        current = self._get(tx, f"googleAccounts/{owner}")
        if current != {"schema": 1, "accountId": account, "state": "ACTIVE"}:
            raise LookupError("SHARE_UNAVAILABLE")
        source = self._get(tx, path)
        if source["schema"] != 1 or source["id"] != project:
            raise LookupError("SHARE_UNAVAILABLE")
        return source

    def issue(self, identity: GoogleIdentity, account: str, project: UUID, token: UUID,
              expiry: Expiry = "default") -> Document:
        owner = identity.subject
        if account.startswith("account_v1_") and account != identity.account_id:
            raise PermissionError("SHARE_ACCOUNT")
        with self._transaction() as tx:
            source = self._source(tx, owner, account, str(project))
            if source["deletion"] != "ACTIVE":
                raise LookupError("SHARE_UNAVAILABLE")
            record = migrate_record(json.loads(decode_payload(source["payload"])))
            if record.id != project or record.token != token:
                raise ValueError("SHARE_NOT_SYNCED")
            public = snapshot(record, self.readiness)
            key = secrets.token_urlsafe(32)
            expires = expiry_time(self.now(), expiry)
            fields = encode_fields({
                "owner": owner, "account": account, "project": str(project),
                "expires": expires,
                "payload": encode_payload(json.dumps(public, ensure_ascii=False, allow_nan=False)),
            })
            self._commit(tx, {
                "update": {"name": f"{self.root}/projectShares/{key}", "fields": fields},
                "currentDocument": {"exists": False},
            })
        return {"key": key, "expires": expires}

    def _share(self, tx: str, key: str) -> Document:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", key):
            raise LookupError("SHARE_UNAVAILABLE")
        return self._get(tx, f"projectShares/{key}")

    def read(self, key: str) -> Document:
        with self._transaction() as tx:
            row = self._share(tx, key)
            source = self._source(tx, row["owner"], row["account"], row["project"])
            if source["deletion"] != "ACTIVE":
                raise LookupError("SHARE_UNAVAILABLE")
            self._commit(tx)
        public: Document = json.loads(decode_payload(row["payload"]))
        if row["expires"] is not None and self.now() >= row["expires"]:
            raise LookupError("SHARE_UNAVAILABLE")
        return public

    def revoke(self, identity: GoogleIdentity, account: str, key: str) -> None:
        with self._transaction() as tx:
            row = self._share(tx, key)
            if row["owner"] != identity.subject or row["account"] != account:
                raise LookupError("SHARE_UNAVAILABLE")
            self._source(tx, identity.subject, account, row["project"])
            self._commit(tx, {"delete": f"{self.root}/projectShares/{key}"})

    def _inventory(self, owner: str, account: str, project: str | None) -> list[Document]:
        rows = self.post(":runQuery", {"structuredQuery": {
            "from": [{"collectionId": "projectShares"}],
            "select": {"fields": [{"fieldPath": field}
                                  for field in ("account", "project", "expires")]},
            "where": {"fieldFilter": {"field": {"fieldPath": "owner"}, "op": "EQUAL",
                                      "value": {"stringValue": owner}}},
        }})
        result = []
        for item in rows:
            if "document" not in item:
                continue
            doc = item["document"]
            data = decode_fields(doc["fields"])
            if data["account"] == account and (project is None or data["project"] == project):
                result.append({"key": doc["name"].rsplit("/", 1)[1], "expires": data["expires"]})
        return result

    def listing(self, identity: GoogleIdentity, account: str, project: UUID) -> list[Document]:
        with self._transaction() as tx:
            self._source(tx, identity.subject, account, str(project))
            self._commit(tx)
        return self._inventory(identity.subject, account, str(project))

    def purge(self, identity: GoogleIdentity, account: str, project: UUID | None) -> None:
        owner = identity.subject
        with self._transaction() as tx:
            if project is None:
                record = self._get(tx, f"googleAccounts/{owner}")
                if record["state"] != "DELETING" or record["accountId"] != account:
                    raise PermissionError("SHARE_ACCOUNT")
            else:
                source = self._source(tx, owner, account, str(project))
                if not (source["deletion"] == "DELETED" or (
                    source["deletion"] == "PENDING_DELETE" and source["undoUntil"] <= self.now()
                )):
                    raise PermissionError("SHARE_PROJECT")
            self._commit(tx)
        rows = self._inventory(owner, account, str(project) if project else None)
        for start in range(0, len(rows), 100):
            self.post(":commit", {"writes": [
                {"delete": f"{self.root}/projectShares/{row['key']}"}
                for row in rows[start:start + 100]
            ]})
