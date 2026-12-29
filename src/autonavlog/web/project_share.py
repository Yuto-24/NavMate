from __future__ import annotations

import hashlib
import json
import re
import secrets
from calendar import monthrange
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from copy import copy
from datetime import datetime
from typing import Any, Literal
from urllib.error import HTTPError
from uuid import UUID

from autonavlog.application.navlog_display import refresh_thirty_degree_cut
from autonavlog.application.readiness_service import ReadinessService
from autonavlog.domain.calculation import CalculationOutcome
from autonavlog.domain.enums import AdoptedSource, FlightPhase, IssueSeverity
from autonavlog.domain.project import JST
from autonavlog.local_persistence import LocalProjectRecord, migrate_record
from autonavlog.nav.rounding import round_half_up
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


def _descent_minutes(outcome: CalculationOutcome) -> int | None:
    if not outcome.sections:
        return None
    seconds = 0.0
    for section in outcome.sections:
        if section.phase not in (FlightPhase.DESCENT, FlightPhase.VISUAL_ARRIVAL):
            continue
        ete = section.zone_ete_seconds
        value = (ete.manual_override if ete.adopted_source == AdoptedSource.MANUAL
                 else ete.automatic_value)
        if value is None:
            return None
        seconds += value
    return int(round_half_up(seconds / 60, 1))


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
        }) | {"descent_minutes": _descent_minutes(outcome)},
    }


def _project_path(owner: str, account: str, project: str) -> str:
    if not re.fullmatch(r"account_v1_[a-f0-9]{64}|account_v2_[a-f0-9-]{36}", account):
        raise ValueError("SHARE_ACCOUNT")
    prefix = f"googleAccounts/{owner}"
    if account.startswith("account_v2_"):
        prefix += f"/generations/{account}"
    return f"{prefix}/projects/{UUID(project)}"


IDLE_MS = 60 * 86400 * 1000
DELETE_PAGE = 5
REVOKE_READS = 2
STORAGE_LIMIT = 256 * 1024 * 1024
STORAGE_PATH = "shareStorage/current"


def _list_prefix(owner: str, account: str) -> str:
    return hashlib.sha256(f"{owner}/{account}".encode()).hexdigest() + ":"


def _deadline(row: Document, source_deadline: int | None = None) -> int:
    start: int = row["issuedAt"] if row["lastViewed"] is None else row["lastViewed"]
    idle = start + IDLE_MS
    deadline = idle if row["expires"] is None else min(idle, row["expires"])
    return deadline if source_deadline is None else min(deadline, source_deadline)


def _dated_fields(doc: Document) -> Document:
    # Use the database clock for both documents, including shares from older clients.
    return {**decode_fields(doc["fields"]), "_created": datetime.fromisoformat(doc["createTime"])}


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
                 reserve: Callable[[int, int, int, int, int, bool], bool]) -> None:
        self.root = f"projects/{database}/databases/(default)/documents"
        self.post = post
        self.readiness = readiness
        self.now = now
        self.reserve = reserve
        self._maintenance = False

    def maintenance(self) -> ProjectShares:
        # Do not switch the quota of other requests sharing this instance.
        scoped = copy(self)
        scoped._maintenance = True
        return scoped

    def _charge(self, reads: int = 0, writes: int = 0, deletes: int = 0,
                issued_bytes: int = 0, headroom: int = 0) -> None:
        if not self.reserve(reads, writes, deletes, issued_bytes, headroom, self._maintenance):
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

    def _get(self, tx: str, path: str, *fields: str, headroom: int = 0) -> Document:
        name = f"{self.root}/{path}"
        body: Document = {"documents": [name], "transaction": tx}
        if fields:
            body["mask"] = {"fieldPaths": list(fields)}
        self._charge(reads=1, headroom=headroom)
        rows = self.post(":batchGet", body)
        found = rows[0].get("found")
        if not found or found["name"] != name:
            raise LookupError("SHARE_UNAVAILABLE")
        if path.startswith("projectShares/"):
            return _dated_fields(found)
        return decode_fields(found["fields"])

    def _storage_write(self, tx: str, delta: int) -> Document:
        name = f"{self.root}/{STORAGE_PATH}"
        self._charge(reads=1)
        [result] = self.post(":batchGet", {"documents": [name], "transaction": tx})
        if result.get("missing") == name:
            used = 0
        else:
            doc = result["found"]
            used = decode_fields(doc["fields"])["used"]
            if doc["name"] != name or type(used) is not int or used < 0:
                raise RuntimeError("SHARE_STORAGE")
        if used + delta < 0:
            raise RuntimeError("SHARE_STORAGE")
        if delta > 0 and used + delta > STORAGE_LIMIT:
            raise ShareBudgetExceeded
        return {"update": {"name": name, "fields": encode_fields({"used": used + delta})}}

    def _commit(self, tx: str, *writes: Document, issued_bytes: int = 0,
                released_bytes: int = 0) -> None:
        if issued_bytes or released_bytes:
            writes = (*writes, self._storage_write(tx, issued_bytes - released_bytes))
        if writes:
            deletes = sum("delete" in w for w in writes)
            self._charge(writes=len(writes) - deletes, deletes=deletes, issued_bytes=issued_bytes)
        self.post(":commit", {"transaction": tx, "writes": list(writes)})

    def _account(self, tx: str, owner: str, account: str, *, headroom: int = 0) -> None:
        current = self._get(tx, f"googleAccounts/{owner}", headroom=headroom)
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
              expiry: Expiry = "default") -> Document:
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
                "deleteWithProject": 1,
                "linkedSource": _project_path(owner, account, str(project)),
            }
            row["listOrder"] = (_list_prefix(owner, account)
                                + f"{row['issuedAt']:016d}-{secrets.token_hex(16)}")
            row["expires"] = expiry_time(row["issuedAt"], expiry)
            row["nextCheck"] = _deadline(row)
            payload = encode_payload(json.dumps(public, ensure_ascii=False, allow_nan=False))
            row["reservedBytes"] = 0
            documents = [("projectShares", row), ("projectSharePayloads", {"payload": payload})]
            size = sum(_issued_size(name, key, fields) for name, fields in documents)
            row["reservedBytes"] = size
            self._commit(tx, *({
                "update": {"name": f"{self.root}/{collection}/{key}",
                           "fields": encode_fields(data)},
                "currentDocument": {"exists": False},
            } for collection, data in documents), issued_bytes=size)
        return self._link(key, row)

    @staticmethod
    def _link(key: str, row: Document, source_deadline: int | None = None) -> Document:
        return {"key": key, "name": row["name"], "expires": row["expires"],
                "issuedAt": row["issuedAt"], "lastViewed": row["lastViewed"],
                "deadline": _deadline(row, source_deadline), "deleteWithProject": True}

    def _share(self, tx: str, key: str) -> Document:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", key):
            raise LookupError("SHARE_UNAVAILABLE")
        return self._get(tx, f"projectShares/{key}")

    @staticmethod
    def _deletion_deadline(source: Document) -> int | None:
        if source["deletion"] == "PENDING_DELETE":
            return int(source["undoUntil"])
        return None if source["deletion"] == "ACTIVE" else 0

    def _patch(self, key: str, **fields: Any) -> Document:
        return {
            "update": {"name": f"{self.root}/projectShares/{key}",
                       "fields": encode_fields(fields)},
            "updateMask": {"fieldPaths": list(fields)},
        }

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
            source_deadline = self._deadlines(tx, [(key, row)])[key]
            deadline = _deadline(row, source_deadline)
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
            due = _deadline(row, source_deadline)
            self._commit(tx, self._patch(key, lastViewed=viewed, nextCheck=due))
        return public

    @staticmethod
    def _released(row: Document) -> int:
        # Unmetered legacy trial rows never contributed to the ledger.
        size = row.get("reservedBytes", 0)
        if type(size) is not int or not 0 <= size <= STORAGE_LIMIT:
            raise RuntimeError("SHARE_STORAGE")
        return size

    def _deletes(self, key: str) -> list[Document]:
        return [{"delete": f"{self.root}/{collection}/{key}"}
                for collection in ("projectShares", "projectSharePayloads")]

    def revoke(self, identity: GoogleIdentity, account: str, key: str) -> None:
        with self._transaction() as tx:
            row = self._share(tx, key)
            if row["owner"] != identity.subject or row["account"] != account:
                raise LookupError("SHARE_UNAVAILABLE")
            self._account(tx, identity.subject, account)
            self._commit(tx, *self._deletes(key), released_bytes=self._released(row))

    def _query(
        self, field: str, op: str, value: Document, page: int, *,
        tx: str | None = None, after: str = "", scope: tuple[str, str] | None = None,
    ) -> tuple[list[tuple[str, Document]], str]:
        query: Document = {
            "from": [{"collectionId": "projectShares"}],
            "where": {"fieldFilter": {"field": {"fieldPath": field}, "op": op,
                                      "value": value}},
            "limit": page,
        }
        if scope:
            # Older opt-out rows lack linkedSource. Scope their project IDs to this account.
            query["where"] = {"compositeFilter": {"op": "AND", "filters": [
                query["where"],
                *({"fieldFilter": {"field": {"fieldPath": name}, "op": "EQUAL",
                                   "value": {"stringValue": text}}}
                  for name, text in zip(("owner", "account"), scope, strict=True)),
            ]}}
        if op != "LESS_THAN_OR_EQUAL":
            query["orderBy"] = [{"field": {"fieldPath": "__name__"}, "direction": "ASCENDING"}]
        body: Document = {"structuredQuery": query}
        if tx:
            body["transaction"] = tx
        if after:
            name = f"{self.root}/projectShares/{after}"
            query["startAt"] = {"values": [{"referenceValue": name}], "before": False}
        self._charge(reads=page)
        rows = self._run_query(body)
        return rows, rows[-1][0] if len(rows) == page else ""

    def _run_query(self, body: Document) -> list[tuple[str, Document]]:
        return [(doc["name"].rsplit("/", 1)[1], _dated_fields(doc))
                for result in self.post(":runQuery", body) if (doc := result.get("document"))]

    def _deadlines(self, tx: str, rows: list[tuple[str, Document]],
                   headroom: int = 0) -> dict[str, int | None]:
        names = {f"{self.root}/" + _project_path(row["owner"], row["account"], row["project"]):
                 row["project"] for _, row in rows}
        if not names:
            return {}
        self._charge(reads=len(names), headroom=headroom)
        results = self.post(":batchGet", {
            "documents": list(names), "transaction": tx,
            "mask": {"fieldPaths": ["id", "schema", "deletion", "undoUntil"]},
        })
        sources: dict[str, Document] = {}
        for result in results:
            found = result.get("found")
            project = names.pop(found["name"] if found else result["missing"])
            source = _dated_fields(found) if found else None
            if source and source["id"] == project and source["schema"] == 1:
                sources[project] = source
        if names:
            raise RuntimeError("SHARE_INCOMPLETE_BATCH")
        # A recreated document with the same ID must not revive an earlier snapshot.
        return {
            key: self._deletion_deadline(source)
            if (source := sources.get(row["project"])) and source["_created"] <= row["_created"]
            else 0
            for key, row in rows
        }

    def listing(self, identity: GoogleIdentity, account: str,
                after: str) -> tuple[list[Document], str]:
        with self._transaction() as tx:
            self._account(tx, identity.subject, account)
            rows, cursor = self._query("owner", "EQUAL", {"stringValue": identity.subject},
                                       128 if after else 16, tx=tx, after=after)
            links = self._links(tx, rows, identity.subject, account)
            self._commit(tx)
        return links, cursor

    def _links(self, tx: str, rows: list[tuple[str, Document]], owner: str,
               account: str, headroom: int = 0) -> list[Document]:
        rows = [(key, row) for key, row in rows if row["owner"] == owner
                and row["account"] == account and _deadline(row) > self.now()]
        deadlines = self._deadlines(tx, rows, headroom)
        links = []
        for key, row in rows:
            link = self._link(key, row, deadlines[key])
            if link["deadline"] > self.now():
                links.append(link)
        return links

    def list_page(self, identity: GoogleIdentity, account: str, cursor: str) -> Document:
        owner = identity.subject
        prefix = _list_prefix(owner, account)
        with self._transaction() as tx:
            # Even the smallest page needs a row, a lookahead and one possible source.
            self._account(tx, owner, account, headroom=3 + REVOKE_READS)
            for limit in (16, 8, 4, 2, 1):
                if self.reserve(limit + 1, 0, 0, 0, limit + REVOKE_READS, False):
                    break
            else:
                raise ShareBudgetExceeded
            query = {
                "from": [{"collectionId": "projectShares"}],
                "orderBy": [{"field": {"fieldPath": "listOrder"}, "direction": "DESCENDING"}],
                "startAt": {"values": [{"stringValue": prefix + (cursor or "~")}], "before": False},
                "endAt": {"values": [{"stringValue": prefix}], "before": False},
                "limit": limit + 1,
            }
            rows = self._run_query({"transaction": tx, "structuredQuery": query})
            # Advance even if every link on this page has expired or lost its source.
            after = rows[limit - 1][1]["listOrder"][len(prefix):] if len(rows) > limit else ""
            links = self._links(tx, rows[:limit], owner, account, REVOKE_READS)
            self._commit(tx)
        return {"items": links, "next": after}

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
                    until = self._deadlines(tx, [(key, row)])[key]
                    if until is not None:
                        due = min(due, until)
            if due <= self.now():
                self._commit(tx, *self._deletes(key), released_bytes=self._released(row))
            elif due != row.get("nextCheck"):
                self._commit(tx, self._patch(key, nextCheck=due))
            else:
                self._commit(tx)

    def sweep(self, *, batch_size: int | None = None) -> bool:
        return self.maintenance()._sweep(batch_size)

    def _sweep(self, batch_size: int | None) -> bool:
        cutoff = {"integerValue": str(self.now())}
        while batch_size is None or batch_size > 0:
            rows, _ = self._query("nextCheck", "LESS_THAN_OR_EQUAL", cutoff, 1)
            if not rows:
                return False
            self._refresh(rows[0][0])
            if batch_size is not None:
                batch_size -= 1
        return True

    def reconcile(self, identity: GoogleIdentity, account: str, projects: list[UUID],
                  after: str) -> str:
        ids = {str(project) for project in projects}
        with self._transaction() as tx:
            self._account(tx, identity.subject, account)
            values = [{"stringValue": project} for project in sorted(ids)]
            rows, cursor = self._query("project", "IN", {"arrayValue": {"values": values}},
                                       DELETE_PAGE, tx=tx, after=after,
                                       scope=(identity.subject, account))
            rows = [(key, row) for key, row in rows if row["owner"] == identity.subject
                    and row["account"] == account and row["project"] in ids]
            deadlines = self._deadlines(tx, rows)
            writes = []
            released = 0
            for key, row in rows:
                due = _deadline(row, deadlines[key])
                if due <= self.now():
                    writes.extend(self._deletes(key))
                    released += self._released(row)
                elif due != row.get("nextCheck"):
                    writes.append(self._patch(key, nextCheck=due))
            self._commit(tx, *writes, released_bytes=released)
        return cursor

    def purge(self, identity: GoogleIdentity, account: str, project: UUID | None,
              after: str) -> str:
        owner = identity.subject
        with self._transaction() as tx:
            if project is None:
                record = self._get(tx, f"googleAccounts/{owner}")
                if record["state"] != "DELETING" or record["accountId"] != account:
                    raise PermissionError("SHARE_ACCOUNT")
                field, value = "owner", owner
            else:
                self._account(tx, owner, account)
                if not _deleted(self._source(tx, owner, account, str(project)), self.now()):
                    raise PermissionError("SHARE_PROJECT")
                field, value = "project", str(project)
            rows, cursor = self._query(field, "EQUAL", {"stringValue": value},
                                       DELETE_PAGE, tx=tx, after=after,
                                       scope=(owner, account) if project else None)
            writes = []
            released = 0
            for key, row in rows:
                if row["owner"] != owner or row["account"] != account:
                    continue
                if project is None or row["project"] == str(project):
                    writes.extend(self._deletes(key))
                    released += self._released(row)
            self._commit(tx, *writes, released_bytes=released)
        return cursor
