"""Same-origin NOTAM feed origin. One ASGI worker owns the shared cache and budget."""

import asyncio
import csv
import hmac
import json
import multiprocessing
import os
import re
import string
import threading
import time
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from pathlib import Path

from s2019 import s2019_snapshot, session_header, upstream, utc_text

MAX_AGGREGATE_BYTES = 8 * 1024 * 1024
MAX_AGGREGATE_RECORDS = 5000
MAX_CACHED_WINDOWS = 16


def airport_catalog():
    root = Path(__file__).resolve().parents[2]
    with (root / "data/reference/default/airports.csv").open(
        encoding="utf-8", newline=""
    ) as source:
        return frozenset(
            row["icao"] for row in csv.DictReader(source) if re.fullmatch("[A-Z]{4}", row["icao"])
        )


async def send_reply(send, result):
    status, document = result
    headers = [(b"content-type", b"application/json"), (b"cache-control", b"private, no-store")]
    if status == 202:
        headers.append((b"retry-after", b"3"))
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send(
        {"type": "http.response.body", "body": json.dumps(document, ensure_ascii=True).encode()}
    )


def reply(status, document):
    return status, document


class UpstreamBudget:
    """Serialize outbound calls, favor airport work, and bound calls across all cache keys."""

    def __init__(self, limit):
        self.limit = limit
        self.ready = threading.Condition()
        self.airports = 0
        self.active = False
        self.next_call = 0
        self.day = None
        self.used = 0

    def fetch(self, request, limit, airport, deadline):
        with self.ready:
            self.airports += bool(airport)
            try:
                while True:
                    now = time.monotonic()
                    remaining = deadline - now
                    if remaining <= 0:
                        return 503, None, {}
                    delay = self.next_call - now
                    if not self.active and (airport or not self.airports) and delay <= 0:
                        break
                    self.ready.wait(timeout=min(delay, remaining) if delay > 0 else remaining)
                today = datetime.now(UTC).date()
                if today != self.day:
                    self.day, self.used = today, 0
                if self.used >= self.limit:
                    return 429, None, {}
                self.used += 1
                self.active = True
                self.next_call = time.monotonic() + 1
            finally:
                self.airports -= bool(airport)
                self.ready.notify_all()
        try:
            # Socket inactivity timeouts restart as bytes arrive. A disposable
            # process lets us end DNS, header and body reads at the same deadline.
            with multiprocessing.get_context("spawn").Pool(1) as worker:
                result = worker.apply_async(upstream, (request, limit))
                try:
                    return result.get(timeout=max(0, deadline - time.monotonic()))
                except multiprocessing.TimeoutError:
                    return 503, None, {}
        finally:
            with self.ready:
                self.active = False
                self.ready.notify_all()


def retrieve(config, airport, start, end, budget):
    login = None
    deadline = time.monotonic() + (20 if airport else 85)

    def transport(request, limit):
        nonlocal login
        if request.get_method() != "POST":
            return budget.fetch(request, limit, airport, deadline)
        if login is None:
            login = budget.fetch(request, limit, airport, deadline)
        return login

    if airport:
        return s2019_snapshot(config, start, end, airport=airport, transport=transport)
    notices = []
    seen = set()
    size = 1024
    received = False
    failures = []
    for series in string.ascii_uppercase:
        if time.monotonic() >= deadline:
            failures.append("failed")
            break
        result = s2019_snapshot(
            config, start, end, series=series, verify_scope=True, transport=transport
        )
        if "snapshot" not in result:
            failures.append(result["kind"])
            if (
                result["kind"] in ("auth-required", "disabled")
                or not login
                or not session_header(login[2])
            ):
                break
            continue
        received = True
        for row in result["snapshot"]["notices"]:
            encoded = json.dumps(row, ensure_ascii=True, sort_keys=True)
            if encoded in seen:
                continue
            if size + len(encoded) + 2 > MAX_AGGREGATE_BYTES:
                continue
            seen.add(encoded)
            notices.append(row)
            size += len(encoded) + 2
            if len(notices) >= MAX_AGGREGATE_RECORDS:
                break
        if len(notices) >= MAX_AGGREGATE_RECORDS:
            break
    if not received:
        return {"kind": failures[-1] if failures else "failed"}
    snapshot = {"version": 1, "status": "partial", "notices": notices}
    if failures:
        snapshot["refreshFailure"] = failures[-1]
    return {"kind": "partial", "snapshot": snapshot}


def requested_window(query):
    if not query:
        return None
    match = re.fullmatch(rb"from=([0-9]{10})&to=([0-9]{10})", query)
    if not match:
        raise ValueError("Invalid NOTAM window")
    encoded = tuple(i.decode("ascii") for i in match.groups())
    start, end = (datetime.strptime(i, "%Y%m%d%H").replace(tzinfo=UTC) for i in encoded)
    if (tuple(i.strftime("%Y%m%d%H") for i in (start, end)) != encoded
            or not timedelta(0) < end - start <= timedelta(days=2)):
        raise ValueError("Invalid NOTAM window")
    return start, end


def create_app(config=None, *, load=retrieve, clock=lambda: datetime.now(UTC), airports=None):
    config = os.environ if config is None else config
    airports = airport_catalog() if airports is None else airports
    cached = OrderedDict()
    pending = {}
    failed = OrderedDict()
    raw_budget = config.get("NOTAM_S2019_DAILY_LIMIT", "")
    budget = UpstreamBudget(int(raw_budget) if re.fullmatch(r"[1-9]\d{0,5}", raw_budget) else 0)

    def record_failure(key, kind):
        failed[key] = (clock() + timedelta(minutes=1), kind)
        failed.move_to_end(key)
        while len(failed) > MAX_CACHED_WINDOWS:
            failed.popitem(last=False)

    async def update(key, airport, now, window):
        base = now.replace(second=0, microsecond=0)
        start, end = window or (base, base + timedelta(hours=24))
        try:
            result = await asyncio.to_thread(load, config, airport, start, end, budget)
            if "snapshot" in result:
                failure = result["snapshot"].get("refreshFailure")
                if failure and key in cached:
                    record_failure(key, failure)
                    return
                cached[key] = {
                    **result["snapshot"],
                    "retrievedAtUtc": utc_text(now),
                    "expiresAtUtc": utc_text(now + timedelta(minutes=15 if airport else 30)),
                    "coverage": {"fromUtc": utc_text(start), "toUtc": utc_text(end)},
                }
                cached.move_to_end(key)
                while len(cached) > MAX_CACHED_WINDOWS:
                    cached.popitem(last=False)
                failed.pop(key, None)
            else:
                record_failure(key, result["kind"])
        except Exception:
            record_failure(key, "failed")
        finally:
            pending.pop(key, None)

    def feed(scope, name, request):
        token = config.get("NOTAM_ORIGIN_TOKEN", "")
        if not token or not hmac.compare_digest(
            dict(request["headers"]).get(b"authorization", b""), f"Bearer {token}".encode()
        ):
            return reply(403, {"status": "failed"})
        airport = name if scope == "airports" and name in airports else None
        fir = scope == "fir" and name == "RJJJ"
        if not (airport or fir):
            return reply(404, {"status": "failed"})
        try:
            window = requested_window(request["query_string"])
        except ValueError:
            return reply(404, {"status": "failed"})
        if (
            config.get("NOTAM_S2019_ENABLED") != "1"
            or config.get("NOTAM_AIRPORT_FEED_ENABLED" if airport else "NOTAM_FIR_FEED_ENABLED")
            != "1"
        ):
            return reply(503, {"status": "failed"})
        key = (scope, name, window)
        now = clock()
        for expired_key, problem in tuple(failed.items()):
            if now >= problem[0]:
                del failed[expired_key]
        snapshot = cached.get(key)
        if snapshot and utc_text(now) < snapshot["expiresAtUtc"]:
            cached.move_to_end(key)
            return reply(200, snapshot)
        problem = failed.get(key)
        if problem and now < problem[0]:
            if snapshot:
                return reply(200, {**snapshot, "refreshFailure": problem[1]})
            return reply(
                {"auth-required": 403, "limited": 429}.get(problem[1], 503), {"status": problem[1]}
            )
        if key not in pending:
            if len(pending) >= (12 if airport else 8):
                return (
                    reply(200, {**snapshot, "refreshFailure": "limited"})
                    if snapshot
                    else reply(429, {"status": "limited"})
                )
            pending[key] = asyncio.create_task(update(key, airport, now, window))
        return (
            reply(200, {**snapshot, "refreshing": True})
            if snapshot
            else reply(202, {"status": "loading"})
        )

    async def app(request, receive, send):
        if request["type"] == "lifespan":
            while True:
                event = await receive()
                if event["type"] == "lifespan.startup":
                    await send({"type": "lifespan.startup.complete"})
                if event["type"] == "lifespan.shutdown":
                    jobs = tuple(pending.values())
                    for job in jobs:
                        job.cancel()
                    await asyncio.gather(*jobs, return_exceptions=True)
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        if request["type"] != "http":
            return
        match = re.fullmatch(r"/api/notam/(airports|fir)/([A-Z]{4})\.json", request["path"])
        result = (
            feed(*match.groups(), request)
            if match and request["method"] == "GET"
            else (404, {"status": "failed"})
        )
        await send_reply(send, result)

    return app
