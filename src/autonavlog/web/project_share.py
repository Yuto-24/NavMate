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
    inputs = record.draft.model_copy(update={"pilot_name": "", "ship_identifier": ""})
    outcome = last.outcome.model_copy(deep=True)
    if record.draft.weather_mode == "FORECAST" and (
        not outcome.selected_forecast_model or not outcome.selected_forecast_run_id
    ):
        raise ValueError("SHARE_RECALCULATE")
    refresh_thirty_degree_cut(outcome)
    return {
        "format": "navmate.share", "version": 1,
        "project": json.loads(export_project(inputs)),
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


IDLE_MS = 60 * 86400 * 1000


def _deadline(row: Document) -> int:
    start: int = row["issuedAt"] if row["lastViewed"] is None else row["lastViewed"]
    idle = start + IDLE_MS
    return idle if row["expires"] is None else min(idle, row["expires"])


def _deleted(source: Document, now: int) -> bool:
    return source["deletion"] == "DELETED" or (
        source["deletion"] == "PENDING_DELETE" and int(source["undoUntil"]) <= now
    )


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

    def _get(self, tx: str, path: str, *fields: str) -> Document:
        name = f"{self.root}/{path}"
        body: Document = {"documents": [name], "transaction": tx}
        if fields:
            body["mask"] = {"fieldPaths": list(fields)}
        rows = self.post(":batchGet", body)
        found = rows[0].get("found")
        if not found or found["name"] != name:
            raise LookupError("SHARE_UNAVAILABLE")
        return decode_fields(found["fields"])

    def _commit(self, tx: str, *writes: Document) -> None:
        self.post(":commit", {"transaction": tx, "writes": list(writes)})

    def _account(self, tx: str, owner: str, account: str) -> None:
        current = self._get(tx, f"googleAccounts/{owner}")
        if current != {"schema": 1, "accountId": account, "state": "ACTIVE"}:
            raise LookupError("SHARE_UNAVAILABLE")

    def _source(self, tx: str, owner: str, account: str, project: str,
                *, payload: bool = False) -> Document:
        path = _project_path(owner, account, project)
        fields = () if payload else ("id", "schema", "deletion", "undoUntil")
        source = self._get(tx, path, *fields)
        if source["schema"] != 1 or source["id"] != project:
            raise LookupError("SHARE_UNAVAILABLE")
        return source

    def issue(self, identity: GoogleIdentity, account: str, project: UUID, token: UUID,
              expiry: Expiry = "default", delete_with_project: bool = True) -> Document:
        owner = identity.subject
        if account.startswith("account_v1_") and account != identity.account_id:
            raise PermissionError("SHARE_ACCOUNT")
        with self._transaction() as tx:
            self._account(tx, owner, account)
            source = self._source(tx, owner, account, str(project), payload=True)
            if source["deletion"] != "ACTIVE":
                raise LookupError("SHARE_UNAVAILABLE")
            record = migrate_record(json.loads(decode_payload(source["payload"])))
            if record.id != project or record.token != token:
                raise ValueError("SHARE_NOT_SYNCED")
            public = snapshot(record, self.readiness)
            key = secrets.token_urlsafe(32)
            row: Document = {
                "owner": owner, "account": account, "project": str(project),
                "issuedAt": self.now(), "lastViewed": None, "name": record.draft.name,
                "deleteWithProject": int(delete_with_project),
            }
            row["expires"] = expiry_time(row["issuedAt"], expiry)
            payload = encode_payload(json.dumps(public, ensure_ascii=False, allow_nan=False))
            self._commit(tx, *({
                "update": {"name": f"{self.root}/{collection}/{key}",
                           "fields": encode_fields(data)},
                "currentDocument": {"exists": False},
            } for collection, data in (("projectShares", row),
                                       ("projectSharePayloads", {"payload": payload}))))
        return self._link(key, row)

    @staticmethod
    def _link(key: str, row: Document) -> Document:
        return {"key": key, "name": row["name"], "expires": row["expires"],
                "issuedAt": row["issuedAt"], "lastViewed": row["lastViewed"],
                "deadline": _deadline(row), "deleteWithProject": bool(row["deleteWithProject"])}

    def _share(self, tx: str, key: str) -> Document:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", key):
            raise LookupError("SHARE_UNAVAILABLE")
        return self._get(tx, f"projectShares/{key}")

    def _valid_until(self, tx: str, row: Document) -> int:
        deadline = _deadline(row)
        try:
            self._account(tx, row["owner"], row["account"])
            if row["deleteWithProject"]:
                source = self._source(tx, row["owner"], row["account"], row["project"])
                if source["deletion"] == "PENDING_DELETE":
                    return min(deadline, int(source["undoUntil"]))
                if source["deletion"] != "ACTIVE":
                    return 0
        except LookupError:
            return 0
        return deadline

    def read(self, key: str, *, check: bool = False) -> Document:
        with self._transaction() as tx:
            row = self._share(tx, key)
            deadline = self._valid_until(tx, row)
            if self.now() >= deadline:
                raise LookupError("SHARE_UNAVAILABLE")
            if check:
                self._commit(tx)
                return {}
            data = self._get(tx, f"projectSharePayloads/{key}")
            public: Document = json.loads(decode_payload(data["payload"]))
            viewed = self.now()
            if viewed >= deadline:
                raise LookupError("SHARE_UNAVAILABLE")
            self._commit(tx, {
                "update": {"name": f"{self.root}/projectShares/{key}",
                           "fields": encode_fields({"lastViewed": viewed})},
                "updateMask": {"fieldPaths": ["lastViewed"]},
            })
        return public

    def _remove(self, tx: str, key: str) -> None:
        self._commit(tx, {"delete": f"{self.root}/projectShares/{key}"},
                     {"delete": f"{self.root}/projectSharePayloads/{key}"})

    def revoke(self, identity: GoogleIdentity, account: str, key: str) -> None:
        with self._transaction() as tx:
            row = self._share(tx, key)
            if row["owner"] != identity.subject or row["account"] != account:
                raise LookupError("SHARE_UNAVAILABLE")
            self._account(tx, identity.subject, account)
            self._remove(tx, key)

    def _inventory(self, owner: str | None = None) -> Iterator[tuple[str, Document]]:
        query: Document = {"from": [{"collectionId": "projectShares"}]}
        if owner is not None:
            query["where"] = {"fieldFilter": {"field": {"fieldPath": "owner"}, "op": "EQUAL",
                                               "value": {"stringValue": owner}}}
        for item in self.post(":runQuery", {"structuredQuery": query}):
            if doc := item.get("document"):
                yield doc["name"].rsplit("/", 1)[1], decode_fields(doc["fields"])

    def listing(self, identity: GoogleIdentity, account: str) -> list[Document]:
        with self._transaction() as tx:
            self._account(tx, identity.subject, account)
            links = [self._link(key, row) for key, row in self._inventory(identity.subject)
                     if row["account"] == account and self._valid_until(tx, row) > self.now()]
            self._commit(tx)
        return sorted(links, key=lambda link: link["issuedAt"], reverse=True)

    def sweep(self) -> None:
        for key, _ in self._inventory():
            with self._transaction() as tx:
                try:
                    row = self._share(tx, key)
                except LookupError:
                    self._commit(tx)
                    continue
                if self._valid_until(tx, row) > self.now():
                    self._commit(tx)
                else:
                    self._remove(tx, key)

    def purge(self, identity: GoogleIdentity, account: str, project: UUID | None) -> None:
        owner = identity.subject
        with self._transaction() as tx:
            if project is None:
                record = self._get(tx, f"googleAccounts/{owner}")
                if record["state"] != "DELETING" or record["accountId"] != account:
                    raise PermissionError("SHARE_ACCOUNT")
            else:
                self._account(tx, owner, account)
                if not _deleted(self._source(tx, owner, account, str(project)), self.now()):
                    raise PermissionError("SHARE_PROJECT")
            self._commit(tx)
        for key, row in self._inventory(owner):
            if row["account"] == account and (project is None or (
                    row["deleteWithProject"] and row["project"] == str(project))):
                with self._transaction() as tx:
                    self._remove(tx, key)
