from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from autonavlog.domain.enums import AdoptedSource, FlightPhase
from autonavlog.domain.project import JST
from autonavlog.local import LocalApplication
from autonavlog.local_persistence import migrate_record
from autonavlog.project_exchange import import_project
from autonavlog.web.migration_remote import GoogleIdentity
from autonavlog.web.project_share import (
    IDLE_MS,
    STORAGE_LIMIT,
    STORAGE_PATH,
    _list_prefix,
    expiry_time,
    snapshot,
)
from autonavlog.web.share_api import share_router
from autonavlog.web.share_operation import ShareRequest
from autonavlog.web.sync_payload import encode_payload
from scripts.share_trial import trial_shares
from scripts.static_ops.migration_firestore import Firestore

ROOT = Path(__file__).resolve().parents[2]
NOW = int(datetime(2027, 8, 31, 19, tzinfo=JST).timestamp() * 1000) + 121


@pytest.fixture
def calculated():
    app = LocalApplication(ROOT / "data")
    try:
        fixtures = ROOT / "tests/fixtures"
        app.dispatch("importRoute", {"filename": "test.kml", "kml_text":
                                      (fixtures / "issue_43_golden.kml").read_text()})
        inputs = json.loads((fixtures / "issue_117_ftd.json").read_text())["confirm"]
        app.dispatch("confirmRoute", inputs)
        update = {key: inputs[key] for key in (
            "flight_date", "departure_time_jst", "weather_mode", "ftd_weather",
            "default_variation_deg_east",
        )}
        app.dispatch("updateProject", dict(update, total_usable_fuel_gal=90,
                                           defaults_confirmed=True))
        app.dispatch("calculate")
        last = app.session.last_calculation
        assert last
        record = migrate_record({
            "schemaVersion": 2, "id": last.project.id, "token": uuid4(),
            "draft": last.project.model_copy(deep=True), "checkpoint": None,
            "lastCalculation": last, "updatedAt": last.project.updated_at,
        })
        yield record, app.session.readiness_service
    finally:
        app.close()


def test_issue_share_url_persists_specified_expiry_datetime():
    after = datetime(2028, 2, 29, 19, tzinfo=JST)
    assert expiry_time(NOW, "default") == int(after.timestamp() * 1000) + 121
    assert expiry_time(NOW, None) is None
    assert expiry_time(NOW, 10**15) == 10**15
    for expiry in (NOW - 1, NOW, True):
        with pytest.raises(ValueError):
            expiry_time(NOW, expiry)


def test_fetch_shared_plan_returns_view_plan_and_navlog(calculated):
    record, readiness = calculated
    record.draft.pilot_name = "PRIVATE PILOT"
    record.draft.ship_identifier = "PRIVATE SHIP"
    record.draft.metadata["owner"] = "PRIVATE"
    last = record.lastCalculation
    last.forecast_metadata["token"] = "PRIVATE"
    last.outcome.forecast_provenance["raw"] = "PRIVATE"
    last.outcome.sections[0].performance_metadata["secret"] = "PRIVATE"
    public = snapshot(record, readiness)
    raw = json.dumps(public)
    assert all(value not in raw for value in (
        "PRIVATE", "raw_taf", '"revision":', str(record.token), str(record.id),
    ))
    assert public["calculation"]["selected_forecast_run_id"] == "ftd-fixed-v1"
    assert public["calculation"]["display_rows"]
    assert public["version"] == 1
    assert set(public["calculation"]) == {
        "display_rows", "summary", "fuel_plan", "selected_forecast_model",
        "selected_forecast_run_id", "policy_version", "performance_table_version",
        "descent_minutes",
    }
    recipient = import_project(json.dumps(public["project"]))
    assert record.draft.pilot_name == "PRIVATE PILOT"
    assert record.draft.ship_identifier == "PRIVATE SHIP"
    assert recipient.pilot_name == recipient.ship_identifier == ""
    recipient.pilot_name = "NEW"
    assert recipient.id != record.id and recipient.revision == 0
    assert recipient.selected_forecast_run_id is None
    assert recipient.route_nodes == record.draft.route_nodes


@pytest.mark.parametrize(("descent", "visual", "expected"), [
    (0, 0, 0), (15, 14.999, 0), (15, 15, 1), (30, 30, 1),
    (60, 30, 2), (None, 30, None), (60, None, None),
])
def test_share_descent_minutes(calculated, descent, visual, expected):
    record, readiness = calculated
    sections = record.lastCalculation.outcome.sections
    times = {s.phase: s.zone_ete_seconds for s in sections}
    times[FlightPhase.DESCENT].automatic_value = descent
    arrival = times[FlightPhase.VISUAL_ARRIVAL]
    arrival.adopted_source = AdoptedSource.MANUAL
    arrival.manual_override = visual
    assert snapshot(record, readiness)["calculation"]["descent_minutes"] == expected


def test_issue_share_url_rejects_while_recalculation_or_sync_is_pending(calculated):
    record, readiness = calculated
    for change in (
        lambda r: setattr(r, "lastCalculation", None),
        lambda r: setattr(r.lastCalculation.outcome, "converged", False),
        lambda r: setattr(r.lastCalculation.outcome, "display_rows", []),
        lambda r: setattr(r.draft, "total_usable_fuel_gal", 75),
        lambda r: setattr(r.lastCalculation.project, "tgl_count", 3),
        lambda r: setattr(r.draft.route_nodes[1], "latitude_deg", 32.0),
    ):
        modified = record.model_copy(deep=True)
        change(modified)
        with pytest.raises(ValueError, match="SHARE_RECALCULATE"):
            snapshot(modified, readiness)


@pytest.mark.parametrize("generation", ["v1", "v2"])
def test_delete_share_url_revokes_link_immediately(calculated, generation):
    host = os.getenv("SHARE_TEST_EMULATOR")
    if not host:
        pytest.skip("SHARE_TEST_EMULATOR")
    db = Firestore(f"demo-share-{uuid4().hex[:16]}", emulator=host)
    record, readiness = calculated
    identity = GoogleIdentity(str(uuid4()), "account_v1_" + "a" * 64)
    account = identity.account_id if generation == "v1" else f"account_v2_{uuid4()}"
    owner = f"googleAccounts/{identity.subject}"
    prefix = owner if generation == "v1" else f"{owner}/generations/{account}"

    class Auth:
        def verify(self, token):
            if token == "other":
                return GoogleIdentity("other", identity.account_id)
            if token != "publisher":
                raise ValueError
            return identity

    now = NOW
    charges = []

    def reserve(*cost):
        charges.append(cost)
        return True

    shares = trial_shares(db.project, host, readiness, lambda: now)
    post = shares.post
    shares.reserve = reserve
    app = FastAPI()
    app.include_router(share_router(shares, Auth()))
    client = TestClient(app)

    def call(action, auth="publisher", **kwargs):
        payload = {"action": action, **kwargs}
        headers = {}
        if auth:
            payload["account"] = account
            headers["Authorization"] = f"Bearer {auth}"
        return client.post("/project-share", json=payload, headers=headers)

    def read(key):
        response = call("read", None, key=key)
        assert response.headers["cache-control"] == "no-store"
        return response

    def save(value, deletion="ACTIVE", until=None):
        db.commit([db.put(f"{prefix}/projects/{value.id}", {
            "id": str(value.id), "schema": 1, "deletion": deletion, "undoUntil": until,
            "version": str(uuid4()), "revision": 1, "latestDeviceId": None,
            "baseVersion": None, "payload": encode_payload(value.model_dump_json()),
        }, create=False)])

    def issue(value, **kwargs):
        response = call("issue", project=str(value.id), token=str(value.token), **kwargs)
        assert response.status_code == 200
        return response.json()["key"]

    db.commit([db.put(owner, {"accountId": account, "state": "ACTIVE", "schema": 1})])
    params = {"project": str(record.id), "token": str(record.token)}
    assert call("issue", **params).status_code == 404
    save(record)
    assert call("issue", None, **params).status_code == 401
    assert call("issue", "bad", **params).status_code == 401
    assert call("issue", "other", **params).status_code == 404
    assert call("issue", project=str(record.id), token=str(uuid4())).status_code == 409
    assert call("issue", expiry=NOW, **params).status_code == 409
    assert read("../invalid").status_code == 404
    assert call("list", "other").status_code == 404
    def used():
        return db.get(STORAGE_PATH)["used"]

    def lose_response(path, body):
        result = post(path, body)
        if path == ":commit" and body["writes"]:
            shares.post = post
            raise TimeoutError
        return result

    shares.post = lose_response
    with pytest.raises(TimeoutError):
        call("issue", **params)
    [recovered] = call("listPage").json()["items"]
    lost = recovered["key"]
    reserved = db.get(f"projectShares/{lost}")["reservedBytes"]
    assert used() == reserved
    shares.post = lose_response
    with pytest.raises(TimeoutError):
        call("revoke", key=lost)
    assert call("revoke", key=lost).status_code == 404
    assert used() == 0 and db.get(f"projectSharePayloads/{lost}") is None

    db.commit([db.put(STORAGE_PATH, {"used": STORAGE_LIMIT - reserved}, create=False)])
    last = issue(record)
    assert used() == STORAGE_LIMIT
    assert call("issue", **params).status_code == 429
    assert read(last).status_code == 200
    assert call("check", None, key=last).status_code == 200
    assert used() == STORAGE_LIMIT
    charges.clear()
    assert call("revoke", key=last).status_code == 200
    assert all(cost[-1] for cost in charges)
    assert used() == STORAGE_LIMIT - reserved
    db.commit([db.put(STORAGE_PATH, {"used": 0}, create=False)])

    idle = issue(record, expiry=None)
    never = issue(record)
    renewed = issue(record, expiry=None)
    assert db.get(f"projectShares/{never}")["nextCheck"] == NOW + IDLE_MS
    assert charges[-1][1:3] == (3, 0)
    assert charges[-1][3] > len(db.get(f"projectSharePayloads/{renewed}")["payload"].encode())
    charges.clear()

    def due_only(path, body):
        assert path == ":runQuery"
        query = body["structuredQuery"]
        assert query["where"]["fieldFilter"] == {
            "field": {"fieldPath": "nextCheck"}, "op": "LESS_THAN_OR_EQUAL",
            "value": {"integerValue": str(now)},
        }
        return db.request(path, body)

    shares.post = due_only
    shares.sweep()
    assert charges == [(1, 0, 0, 0, 0, True)]
    shares.post = post
    now += IDLE_MS - 1
    assert call("check", None, key=idle).json() == {}
    shares.reserve = lambda reads, writes, deletes, size, headroom, maintenance: not writes
    assert read(renewed).status_code == 429
    assert db.get(f"projectShares/{renewed}")["lastViewed"] is None
    assert call("issue", **params).status_code == 429
    shares.reserve = reserve

    def abort_once(path, body):
        if path == ":commit" and body["writes"]:
            post(":rollback", {"transaction": body["transaction"]})
            shares.post = post
            raise HTTPError("http://localhost", 409, "ABORTED", {}, None)
        return post(path, body)

    shares.post = abort_once
    assert read(renewed).status_code == 200
    assert shares.post is post
    assert db.get(f"projectShares/{renewed}")["nextCheck"] == now + IDLE_MS
    links = {row["key"]: row for row in call("list").json()}
    assert links[never]["lastViewed"] is None
    assert links[never]["deleteWithProject"] is True
    assert links[renewed]["deadline"] == now + IDLE_MS
    now += 1
    assert read(idle).status_code == read(never).status_code == 404
    assert [item["key"] for item in call("list").json()] == [renewed]
    shares.sweep()
    assert db.get(f"projectSharePayloads/{idle}") is None
    assert db.get(f"projectShares/{never}") is None
    assert used() == db.get(f"projectShares/{renewed}")["reservedBytes"]
    now += IDLE_MS - 1
    assert call("check", None, key=renewed).status_code == 404
    limited = issue(record, expiry=now + 2)
    unlimited = issue(record, expiry=None)
    revoked = issue(record)
    assert len(call("list", project=str(record.id)).json()) == 3
    assert call("revoke", "other", key=revoked).status_code == 404
    assert read(revoked).status_code == 200
    assert call("revoke", key=revoked).status_code == 200
    assert read(revoked).status_code == 404
    def legacy(value):
        key = issue(value, expiry=None, deleteWithProject=False)
        path = f"projectShares/{key}"
        row = db.get(path)
        assert row["deleteWithProject"] == 1
        assert row.pop("linkedSource") == f"{prefix}/projects/{value.id}"
        db.commit([db.put(path, dict(row, deleteWithProject=0), create=False)])
        return key

    assert call("issue", deleteWithProject="false", **params).status_code == 422
    old = legacy(record)
    assert old != revoked and read(old).status_code == 200
    assert all(item["deleteWithProject"] for item in call("listPage").json()["items"])
    assert db.get(f"projectSharePayloads/{revoked}") is None
    now += 1
    before = read(limited).json()
    assert before["calculation"]["descent_minutes"] == 7
    independent = import_project(json.dumps(before["project"]))
    record.draft.name = "edited"
    save(record)
    assert read(limited).json() == before
    now += 1
    assert read(limited).status_code == 404
    assert read(unlimited).json() == before
    early = issue(record, expiry=now + 5000)
    save(record, "PENDING_DELETE", now + 10000)
    for listing in (call("list").json(), call("listPage").json()["items"]):
        assert {link["key"]: link["deadline"] for link in listing} == {
            old: now + 10000, unlimited: now + 10000, early: now + 5000,
        }
    assert call("revoke", key=early).status_code == 200
    assert call("reconcile", "other", projects=[str(record.id)]).status_code == 404
    assert call("reconcile", None, projects=[str(record.id)]).status_code == 401
    assert call("reconcile", projects=[str(record.id)]).status_code == 200
    for key in (old, unlimited):
        assert db.get(f"projectShares/{key}")["nextCheck"] == now + 10000
        assert read(key).json() == before
    assert read(unlimited).json() == before
    shares.sweep()
    assert call("purge", project=str(record.id)).status_code == 404
    save(record)
    for listing in (call("list").json(), call("listPage").json()["items"]):
        assert {link["key"]: link["deadline"] for link in listing} == {
            old: now + IDLE_MS, unlimited: now + IDLE_MS,
        }
    now += 10000
    shares.sweep()
    assert db.get(f"projectShares/{unlimited}")["nextCheck"] > now
    assert read(unlimited).status_code == 200
    save(record, "PENDING_DELETE", now + 10000)
    assert call("reconcile", projects=[str(record.id)]).status_code == 200
    last_viewed = now
    now += 9999

    def cross_undo_deadline(path, body):
        nonlocal now
        result = db.request(path, body)
        if path == ":batchGet" and "/projectSharePayloads/" in body["documents"][0]:
            now += 1
        return result

    shares.post = cross_undo_deadline
    assert read(unlimited).status_code == 404
    shares.post = post
    assert now == last_viewed + 10000
    assert db.get(f"projectShares/{unlimited}")["lastViewed"] == last_viewed
    assert read(unlimited).status_code == 404
    assert read(old).status_code == call("check", None, key=old).status_code == 404
    assert not call("listPage").json()["items"]
    shares.sweep()
    assert db.get(f"projectSharePayloads/{unlimited}") is None
    assert call("purge", project=str(record.id)).status_code == 200
    assert call("list").json() == []
    assert used() == 0
    for key in (limited, unlimited, revoked, old):
        assert db.get(f"projectShares/{key}") is None

    other = record.model_copy(deep=True)
    other.id = other.draft.id = uuid4()
    other.lastCalculation.project.id = other.lastCalculation.outcome.project_id = other.id
    save(other)
    keys = [legacy(other), issue(other, deleteWithProject=False)]
    keys.extend(issue(other) for _ in range(15))
    assert len(call("list").json()) == len(keys)
    def delete_before_commit(path, body):
        if path == ":commit" and body["writes"]:
            post(":rollback", {"transaction": body["transaction"]})
            shares.post = post
            save(other, "DELETED")
            raise HTTPError("http://localhost", 409, "ABORTED", {}, None)
        return post(path, body)

    shares.post = delete_before_commit
    assert read(keys[0]).status_code == 404
    assert shares.post is post and db.get(f"projectShares/{keys[0]}")["lastViewed"] is None
    assert not call("listPage").json()["items"]
    delete_batches = []

    def stop_second_page(reads, writes, deletes, size, headroom, maintenance):
        if deletes:
            delete_batches.append(deletes)
        return len(delete_batches) < 2

    shares.reserve = stop_second_page
    assert call("reconcile", projects=[str(other.id)]).status_code == 429
    shares.reserve = reserve
    for i, key in enumerate(sorted(keys)):
        removed = i < delete_batches[0] // 2
        assert (db.get(f"projectShares/{key}") is None) == removed
        assert (db.get(f"projectSharePayloads/{key}") is None) == removed
        assert read(key).status_code == 404
    assert call("reconcile", projects=[str(other.id)]).status_code == 200
    assert all(db.get(f"projectShares/{key}") is None for key in keys)
    assert used() == 0

    def recreate():
        db.commit([{"delete": f"{db.root}/{prefix}/projects/{other.id}"}])
        save(other)

    recreate()
    stale = [legacy(other), issue(other, deleteWithProject=True)]
    recreate()
    fresh = issue(other, expiry=None)
    for key in stale:
        assert read(key).status_code == call("check", None, key=key).status_code == 404
    assert read(fresh).status_code == 200
    assert [x["key"] for x in call("listPage").json()["items"]] == [fresh]
    assert [x["key"] for x in call("list").json()] == [fresh]
    assert call("reconcile", projects=[str(other.id)]).status_code == 200
    assert all(db.get(f"projectSharePayloads/{key}") is None for key in stale)
    assert used() == db.get(f"projectShares/{fresh}")["reservedBytes"]
    old = legacy(other)
    row = db.get(f"projectShares/{old}")
    # Matching project IDs must not authorize cross-account cleanup.
    foreign = f"projectShares/{'z' * 43}"
    db.commit([db.put(foreign, dict(row, account=f"account_v2_{uuid4()}"))])
    total = used()
    db.commit([db.put(STORAGE_PATH, {"used": STORAGE_LIMIT}, create=False)])
    save(other, "DELETED")
    assert call("purge", project=str(other.id)).status_code == 200
    assert call("purge", project=str(other.id)).status_code == 200
    assert db.get(foreign) is not None and db.get(f"projectSharePayloads/{old}") is None
    assert used() == STORAGE_LIMIT - total
    db.commit([{"delete": f"{db.root}/{foreign}"}, db.put(STORAGE_PATH, {"used": 0}, create=False)])

    recreate()
    shares.post = delete_before_commit
    with pytest.raises(HTTPError) as abort:
        issue(other, deleteWithProject=False)
    assert abort.value.code == 409 and used() == 0
    assert call("issue", project=str(other.id), token=str(other.token)).status_code == 404
    assert not call("list").json()

    recreate()
    keys = [legacy(other), issue(other, expiry=None)]
    assert call("purge").status_code == 404
    db.commit([db.put(owner, {"accountId": account, "state": "DELETING", "schema": 1},
                      create=False)])
    assert all(read(key).status_code == 404 for key in keys)
    shares.reserve = lambda reads, writes, deletes, size, headroom, maintenance: not maintenance
    assert call("purge").status_code == 429
    assert all(call("check", None, key=key).status_code == 404 for key in keys)
    assert used() > 0
    shares.reserve = reserve
    assert call("purge").status_code == 200
    assert call("purge").status_code == 200
    assert all(db.get(f"projectShares/{key}") is None for key in keys)
    assert used() == 0
    assert independent.name != record.draft.name

    shares.reserve = lambda reads, writes, deletes, size, headroom, maintenance: not maintenance
    assert call("purge").status_code == 429
    shares.reserve = reserve
    db.commit([db.put(owner, {"accountId": account, "state": "DELETED", "schema": 1},
                      create=False)])
    account = f"account_v2_{uuid4()}"
    prefix = f"{owner}/generations/{account}"
    db.commit([db.put(owner, {"accountId": account, "state": "ACTIVE", "schema": 1},
                      create=False)])
    save(other)
    orphans = [issue(other, expiry=None) for _ in range(5)]
    pending = used()
    db.commit([db.put(owner, {"accountId": account, "state": "DELETING", "schema": 1},
                      create=False)])
    if generation == "v2":
        shares.reserve = lambda reads, writes, deletes, size, headroom, maintenance: not maintenance
        assert call("purge").status_code == 429
        shares.reserve = reserve
    assert all(read(key).status_code == call("check", None, key=key).status_code == 404
               for key in orphans)
    db.commit([{"delete": f"{db.root}/{prefix}/projects/{other.id}"}])
    successor = f"account_v2_{uuid4()}"
    for state, generation_id in (("DELETED", account), ("ACTIVE", successor)):
        db.commit([db.put(owner, {"accountId": generation_id, "state": state, "schema": 1},
                          create=False)])
        assert all(read(key).status_code == call("check", None, key=key).status_code == 404
                   for key in orphans)
        assert call("purge").status_code == 404
    assert not shares.sweep(batch_size=4)
    assert used() == pending > 0
    account = successor
    prefix = f"{owner}/generations/{account}"
    now += IDLE_MS - 1
    save(other)
    fresh = issue(other, expiry=None)
    fresh_size = db.get(f"projectShares/{fresh}")["reservedBytes"]
    assert used() == pending + fresh_size
    now += 1
    assert shares.sweep(batch_size=4)
    remaining = [key for key in orphans if db.get(f"projectShares/{key}") is not None]
    assert len(remaining) == 1
    assert used() == fresh_size + db.get(f"projectShares/{remaining[0]}")["reservedBytes"]
    assert not shares.sweep(batch_size=4)
    assert all(db.get(f"projectShares/{key}") is None and
               db.get(f"projectSharePayloads/{key}") is None for key in orphans)
    assert used() == fresh_size
    assert read(fresh).status_code == 200
    assert call("revoke", key=fresh).status_code == 200
    assert used() == 0


def test_share_management_pages(calculated):
    host = os.getenv("SHARE_TEST_EMULATOR")
    if not host:
        pytest.skip("SHARE_TEST_EMULATOR")
    db = Firestore(f"demo-share-{uuid4().hex[:16]}", emulator=host)
    _, readiness = calculated
    account = f"account_v2_{uuid4()}"
    identity = GoogleIdentity(str(uuid4()), "account_v1_" + "b" * 64)
    owner = f"googleAccounts/{identity.subject}"
    active = {"accountId": account, "state": "ACTIVE", "schema": 1}
    db.commit([db.put(owner, active)])
    keys = [str(i).zfill(43) for i in range(1000)]
    prefix = _list_prefix(identity.subject, account)
    writes = []
    for i, key in enumerate(keys):
        project = str(uuid4())
        source = f"{owner}/generations/{account}/projects/{project}"
        writes.append(db.put(source, {"schema": 1, "id": project, "undoUntil": None,
                                      "deletion": "DELETED" if i < 16 else "ACTIVE"}))
        writes.append(db.put(f"projectShares/{key}", {
            "owner": identity.subject, "account": account, "project": project,
            "listOrder": f"{prefix}{NOW - 1000 + i:016d}-{i:032x}",
            "issuedAt": NOW - 1000 + i, "lastViewed": None, "expires": None,
            "name": "demo", "deleteWithProject": 1, "linkedSource": source,
        }))
        if len(writes) == 200:
            db.commit(writes)
            writes.clear()

    shares = trial_shares(db.project, host, readiness, lambda: NOW)
    requests = []
    reservations = []

    def post(path, body):
        requests.append(path)
        result = db.request(path, body)
        return result[::-1] if path == ":batchGet" else result

    def reserve(reads, _writes, _deletes, _bytes, _headroom, _maintenance):
        reservations.append(reads)
        return True

    shares.post = post
    shares.reserve = reserve
    operation = ShareRequest(action="list", account=account)
    cursor = ""
    links = []
    while True:
        requests.clear()
        status, page = operation.execute(shares, identity, after=cursor)
        assert status == 200
        assert len(requests) <= 50
        links.extend(page["items"])
        cursor = page["next"]
        if not cursor:
            break
    assert [link["key"] for link in links] == keys[16:]
    assert 2000 <= sum(reservations) < 2200
    assert [link["key"] for link in operation.execute(shares, identity)[1]] == keys[:15:-1]

    remaining = 880

    def budget(reads, _writes, _deletes, _bytes, headroom, _maintenance):
        nonlocal remaining
        if remaining < reads + headroom:
            return False
        remaining -= reads
        return True

    shares.reserve = budget
    cursor = ""
    seen = []
    while True:
        requests.clear()
        request = ShareRequest(action="listPage", account=account, cursor=cursor)
        status, page = request.execute(shares, identity)
        if status == 429:
            assert requests == [":beginTransaction", ":rollback"]
            break
        assert status == 200 and len(requests) == 5
        if not cursor:
            assert remaining == 846 and len(page["items"]) == 16
        assert page["next"] and page["next"] != cursor
        cursor = page["next"]
        seen.extend(item["key"] for item in page["items"])
    assert seen == keys[:999 - len(seen):-1]
    assert len(seen) == 412
    assert remaining == 2
    assert request.execute(shares, identity) == (429, {})
    shares.revoke(identity, account, seen[0])
    assert remaining == 0 and db.get(f"projectShares/{seen[0]}") is None
