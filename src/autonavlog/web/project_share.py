from __future__ import annotations

import json
import re
import secrets
from calendar import monthrange
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Literal
from urllib.error import HTTPError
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


def _issued_size(collection: str, key: str, row: Document) -> int:
    # Include the document path, both default indexes per field and the future lastViewed value.
    name = len(collection.encode()) + len(key.encode()) + 2 + 16
    size = name + 32
    for field, value in row.items():
        field_size = len(field.encode()) + 1
        value_size = len(value.encode()) + 1 if isinstance(value, str) else 8
        size += field_size + value_size
        size += 2 * (name + field_size + min(1500, value_size) + 32)
    return size


class ShareBudgetExceeded(Exception):
    pass


class ProjectShares:
    def __init__(self, database: str, post: Callable[[str, Document], Any],
                 readiness: ReadinessService, now: Callable[[], int],
                 reserve: Callable[[int, int, int, int], bool]) -> None:
        self.root = f"projects/{database}/databases/(default)/documents"
        self.post = post
        self.readiness = readiness
        self.now = now
        self.reserve = reserve

    def _charge(self, reads: int = 0, writes: int = 0, deletes: int = 0,
                issued_bytes: int = 0) -> None:
        if not self.reserve(reads, writes, deletes, issued_bytes):
            raise ShareBudgetExceeded

    @contextmanager
    def _transaction(self) -> Iterator[str]:
        tx = self.post(":beginTransaction", {"options": {"readWrite": {}}})["transaction"]
        try:
            yield tx
        except Exception as error:
            if not isinstance(error, HTTPError) or error.code != 409:
                self.post(":rollback", {"transaction": tx})
            raise

    def _get(self, tx: str, path: str, *fields: str) -> Document:
        name = f"{self.root}/{path}"
        body: Document = {"documents": [name], "transaction": tx}
        if fields:
            body["mask"] = {"fieldPaths": list(fields)}
        self._charge(reads=1)
        rows = self.post(":batchGet", body)
        found = rows[0].get("found")
        if not found or found["name"] != name:
            raise LookupError("SHARE_UNAVAILABLE")
        return decode_fields(found["fields"])

    def _commit(self, tx: str, *writes: Document, issued_bytes: int = 0) -> None:
        if writes:
            deletes = sum("delete" in w for w in writes)
            self._charge(writes=len(writes) - deletes, deletes=deletes, issued_bytes=issued_bytes)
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
            if delete_with_project:
                row["linkedSource"] = _project_path(owner, account, str(project))
            row["expires"] = expiry_time(row["issuedAt"], expiry)
            row["nextCheck"] = _deadline(row)
            payload = encode_payload(json.dumps(public, ensure_ascii=False, allow_nan=False))
            documents = [("projectShares", row), ("projectSharePayloads", {"payload": payload})]
            size = sum(_issued_size(name, key, fields) for name, fields in documents)
            self._commit(tx, *({
                "update": {"name": f"{self.root}/{collection}/{key}",
                           "fields": encode_fields(data)},
                "currentDocument": {"exists": False},
            } for collection, data in documents), issued_bytes=size)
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

    def _source_deadline(self, tx: str, row: Document) -> int | None:
        if not row["deleteWithProject"]:
            return None
        try:
            source = self._source(tx, row["owner"], row["account"], row["project"])
        except LookupError:
            return 0
        if source["deletion"] == "PENDING_DELETE":
            return int(source["undoUntil"])
        return None if source["deletion"] == "ACTIVE" else 0

    def _update(self, tx: str, key: str, **fields: Any) -> None:
        self._commit(tx, {
            "update": {"name": f"{self.root}/projectShares/{key}",
                       "fields": encode_fields(fields)},
            "updateMask": {"fieldPaths": list(fields)},
        })

    def read(self, key: str, *, check: bool = False) -> Document:
        try:
            return self._read(key, check)
        except HTTPError as error:
            if error.code != 409:
                raise
        return self._read(key, check)

    def _read(self, key: str, check: bool) -> Document:
        with self._transaction() as tx:
            row = self._share(tx, key)
            self._account(tx, row["owner"], row["account"])
            source_deadline = self._source_deadline(tx, row)
            deadline = _deadline(row)
            if source_deadline is not None:
                deadline = min(deadline, source_deadline)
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
            row["lastViewed"] = viewed
            due = _deadline(row)
            if source_deadline is not None:
                due = min(due, source_deadline)
            self._update(tx, key, lastViewed=viewed, nextCheck=due)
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

    def _query(self, field: str, op: str, value: Document, page: int,
               *, tx: str | None = None) -> Iterator[tuple[str, Document]]:
        query: Document = {
            "from": [{"collectionId": "projectShares"}],
            "where": {"fieldFilter": {"field": {"fieldPath": field}, "op": op,
                                      "value": value}},
            "limit": page,
        }
        if op != "LESS_THAN_OR_EQUAL":
            query["orderBy"] = [{"field": {"fieldPath": "__name__"}, "direction": "ASCENDING"}]
        body: Document = {"structuredQuery": query}
        if tx:
            body["transaction"] = tx
        while True:
            self._charge(reads=page)
            docs = [item["document"] for item in self.post(":runQuery", body) if "document" in item]
            for doc in docs:
                yield doc["name"].rsplit("/", 1)[1], decode_fields(doc["fields"])
            if len(docs) < page or op == "LESS_THAN_OR_EQUAL":
                return
            query["startAt"] = {"values": [{"referenceValue": docs[-1]["name"]}], "before": False}

    def listing(self, identity: GoogleIdentity, account: str) -> list[Document]:
        with self._transaction() as tx:
            self._account(tx, identity.subject, account)
            links = []
            sources: dict[str, int | None] = {}
            owner = {"stringValue": identity.subject}
            for key, row in self._query("owner", "EQUAL", owner, 16, tx=tx):
                if row["account"] != account or _deadline(row) <= self.now():
                    continue
                if row["deleteWithProject"]:
                    project = row["project"]
                    if project not in sources:
                        sources[project] = self._source_deadline(tx, row)
                    until = sources[project]
                    if until is not None and until <= self.now():
                        continue
                links.append(self._link(key, row))
            self._commit(tx)
        return sorted(links, key=lambda link: link["issuedAt"], reverse=True)

    def _refresh(self, key: str) -> None:
        with self._transaction() as tx:
            try:
                row = self._share(tx, key)
            except LookupError:
                self._commit(tx)
                return
            due = _deadline(row)
            if due > self.now():
                try:
                    self._account(tx, row["owner"], row["account"])
                except LookupError:
                    due = 0
                else:
                    until = self._source_deadline(tx, row)
                    if until is not None:
                        due = min(due, until)
            if due <= self.now():
                self._remove(tx, key)
            elif due != row.get("nextCheck"):
                self._update(tx, key, nextCheck=due)
            else:
                self._commit(tx)

    def sweep(self, *, batch_size: int | None = None) -> None:
        cutoff = {"integerValue": str(self.now())}
        while batch_size is None or batch_size > 0:
            candidate = next(self._query("nextCheck", "LESS_THAN_OR_EQUAL", cutoff, 1), None)
            if not candidate:
                break
            self._refresh(candidate[0])
            if batch_size is not None:
                batch_size -= 1

    def reconcile(self, identity: GoogleIdentity, account: str, projects: list[UUID]) -> None:
        with self._transaction() as tx:
            self._account(tx, identity.subject, account)
            self._commit(tx)
        paths = [{"stringValue": _project_path(identity.subject, account, str(project))}
                 for project in projects]
        for key, _ in self._query("linkedSource", "IN", {"arrayValue": {"values": paths}}, 4):
            self._refresh(key)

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
        for key, row in self._query("owner", "EQUAL", {"stringValue": owner}, 16):
            if row["account"] == account and (project is None or (
                    row["deleteWithProject"] and row["project"] == str(project))):
                with self._transaction() as tx:
                    self._remove(tx, key)
