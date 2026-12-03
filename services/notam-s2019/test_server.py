import asyncio
import json
import threading
import unittest
from datetime import UTC, datetime, timedelta

from server import create_app


class NotamApiTests(unittest.IsolatedAsyncioTestCase):
    async def call(self, app, path, *, token=b"Bearer fixture", query=b"", method="GET"):
        messages = []

        async def send(event):
            messages.append(event)

        await app(
            {
                "type": "http",
                "path": path,
                "method": method,
                "query_string": query,
                "headers": [(b"authorization", token)],
            },
            None,
            send,
        )
        return messages[0]["status"], json.loads(messages[1]["body"])

    async def test_cache_shares_work_and_keeps_stale_only_with_warning(self):
        current = datetime(2026, 12, 1, 9, 30, tzinfo=UTC)
        calls = []
        permit = threading.Event()

        def load(_config, airport, start, end, _budget):
            calls.append((airport, start, end))
            permit.wait(1)
            if len(calls) > 1:
                return {"kind": "limited"}
            return {
                "kind": "complete",
                "snapshot": {"version": 1, "status": "complete", "notices": []},
            }

        app = create_app(
            {
                "NOTAM_ORIGIN_TOKEN": "fixture",
                "NOTAM_S2019_ENABLED": "1",
                "NOTAM_AIRPORT_FEED_ENABLED": "1",
            },
            load=load,
            clock=lambda: current,
            airports={"RJFM"},
        )
        path = "/api/notam/airports/RJFM.json"
        self.assertEqual((await self.call(app, path, token=b""))[0], 403)
        self.assertEqual((await self.call(app, "/api/notam/airports/RJXX.json"))[0], 404)
        self.assertEqual((await self.call(app, path, query=b"route=SECRET"))[0], 404)
        self.assertEqual((await self.call(app, "/api/notam/fir/RJJJ.json"))[0], 503)
        self.assertEqual((await self.call(app, path))[0], 202)
        self.assertEqual((await self.call(app, path))[0], 202)
        permit.set()
        for _ in range(100):
            code, data = await self.call(app, path)
            if code == 200:
                break
            await asyncio.sleep(0.002)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][2] - calls[0][1], timedelta(days=1))
        self.assertEqual(data["status"], "complete")
        self.assertEqual(data["notices"], [])
        self.assertEqual(data["expiresAtUtc"], "2026-12-01T09:45:00.000Z")
        current += timedelta(minutes=15)
        self.assertTrue((await self.call(app, path))[1]["refreshing"])
        for _ in range(100):
            _, data = await self.call(app, path)
            if "refreshFailure" in data:
                break
            await asyncio.sleep(0.002)
        self.assertEqual(data["refreshFailure"], "limited")
        self.assertEqual(len(calls), 2)

    async def test_hourly_windows_share_exact_keys_without_crossing_coverage(self):
        current = datetime(2026, 12, 3, tzinfo=UTC)
        calls = []

        def load(_config, airport, start, end, _budget):
            calls.append((airport, start, end))
            return {"kind": "complete", "snapshot": {
                "version": 1, "status": "complete", "notices": [],
            }}

        app = create_app({
            "NOTAM_ORIGIN_TOKEN": "fixture", "NOTAM_S2019_ENABLED": "1",
            "NOTAM_AIRPORT_FEED_ENABLED": "1",
        }, load=load, clock=lambda: current, airports={"RJFM"})
        path = "/api/notam/airports/RJFM.json"
        for query in (b"from=2026120223", b"from=2026130223&to=2026120303",
                      b"from=2026120303&to=2026120223",
                      b"from=2026120223&to=2026120603", b"from=2026120223&to=2026120303&x=1"):
            self.assertEqual((await self.call(app, path, query=query))[0], 404)
        self.assertEqual(calls, [])

        async def read_window(query):
            for _ in range(100):
                code, doc = await self.call(app, path, query=query)
                if code == 200:
                    return doc
                self.assertEqual(code, 202)
                await asyncio.sleep(0.002)
            self.fail("Timed window did not resolve")

        query = b"from=2026120223&to=2026120303"
        result, shared = await asyncio.gather(read_window(query), read_window(query))
        self.assertEqual(result, shared)
        self.assertEqual(result["coverage"], {
            "fromUtc": "2026-12-02T23:00:00.000Z", "toUtc": "2026-12-03T03:00:00.000Z",
        })
        self.assertEqual(len(calls), 1)
        other = await read_window(b"from=2026120300&to=2026120305")
        self.assertEqual(other["coverage"]["fromUtc"], "2026-12-03T00:00:00.000Z")
        self.assertEqual(len(calls), 2)
