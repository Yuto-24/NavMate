import json
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Barrier, Thread
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from autonavlog.web.project_share import IDLE_MS
from autonavlog.web.sync_payload import encode_payload
from scripts.static_ops.migration_firestore import Firestore
from tests.unit.test_project_share import calculated as calculated


def test_workerd(calculated):
    project = "demo-autonavlog-sync"
    db = Firestore(project, emulator="127.0.0.1:17832")
    record, _ = calculated
    record.draft.pilot_name = "PRIVATE PILOT"
    record.draft.ship_identifier = "PRIVATE SHIP"
    subject, uid = str(uuid4()), str(uuid4())
    account = f"account_v2_{uuid4()}"
    owner = f"googleAccounts/{subject}"
    source = f"{owner}/generations/{account}/projects/{record.id}"
    now = int(time.time())
    signing_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(RSAAlgorithm.to_jwk(signing_key.public_key()))
    user = {"localId": uid, "validSince": str(now),
            "providerUserInfo": [{"providerId": "google.com", "rawId": subject}]}

    def sign(**overrides):
        claims = {"iss": f"https://securetoken.google.com/{project}", "aud": project,
                  "sub": uid, "auth_time": now, "iat": now, "exp": now + 600,
                  "firebase": {"sign_in_provider": "google.com",
                               "identities": {"google.com": [subject]}}}
        return jwt.encode(claims | overrides, signing_key, "RS256", headers={"kid": "demo"})

    token = sign()

    class Identity(BaseHTTPRequestHandler):
        def do_GET(self):
            self.reply({"keys": [dict(jwk, kid="demo")]})

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            self.reply({"users": [user] if self.path == "/v1/accounts:lookup?key=demo-only"
                        else []})

        def reply(self, result):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(result).encode())

    def call(action, bearer=token, status=200, **params):
        conn = HTTPConnection("127.0.0.1", 17967, timeout=20)
        try:
            headers = {"Authorization": f"Bearer {bearer}"} if bearer else {}
            body = json.dumps({"action": action, "account": account, **params})
            if action == "list":
                body = iter([b" " * 5000, body.encode()])
            conn.request("POST", "/project-share", body, headers)
            response = conn.getresponse()
            assert response.status == status
            assert response.getheader("Cache-Control") == "no-store"
            return json.loads(response.read())
        finally:
            conn.close()

    def save():
        db.commit([db.put(source, {
            "schema": 1, "id": str(record.id), "deletion": "ACTIVE", "undoUntil": None,
            "payload": encode_payload(record.model_dump_json()),
        }, create=False)])

    active = {"schema": 1, "accountId": account, "state": "ACTIVE"}
    db.commit([db.put(owner, active)])
    save()
    params = {"project": str(record.id), "token": str(record.token), "expiry": None}
    with ThreadingHTTPServer(("127.0.0.1", 17833), Identity) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            for bad in (None, token[:-8] + "aaaaaaaa", sign(aud="other"), sign(exp=now - 1)):
                call("issue", bad, 401, **params)
            user["validSince"] = str(now + 1)
            call("issue", status=401, **params)
            user["validSince"] = str(now)
            call("sweep", status=422)
            key = call("issue", **params)["key"]
            assert [row["key"] for row in call("list")] == [key]
            call("check", None, key=key)
            path = f"projectShares/{key}"
            assert db.get(path)["lastViewed"] is None
            start = Barrier(6)

            def read_together():
                start.wait(timeout=5)
                return call("read", "expired", key=key)

            with ThreadPoolExecutor(max_workers=start.parties) as pool:
                reads = [pool.submit(read_together) for _ in range(start.parties)]
                public = reads[0].result()
                assert all(read.result() == public for read in reads)
            assert "PRIVATE" not in json.dumps(public)
            assert public["project"]["inputs"]["pilot_name"] == ""
            assert public["project"]["inputs"]["ship_identifier"] == ""
            assert db.get(path)["lastViewed"]
            call("revoke", key=key)
            call("read", None, 404, key=key)
            for viewed in (False, True):
                other = call("issue", **params)["key"]
                assert other != key
                path = f"projectShares/{other}"
                past = int(time.time() * 1000) - IDLE_MS - 1
                row = dict(db.get(path), issuedAt=past - 1, lastViewed=past if viewed else None,
                           nextCheck=past + IDLE_MS)
                db.commit([db.put(path, row, create=False)])
                call("read", None, 404, key=other)
                call("check", None, 404, key=other)
            detached = call("issue", deleteWithProject=False, **params)["key"]
            template = db.get(f"projectShares/{detached}")
            keys = [str(i).zfill(43) for i in range(45)]
            db.commit([db.put(f"projectShares/{key}", dict(template, issuedAt=now * 1000 - i - 1))
                       for i, key in enumerate(keys)])
            db.commit([db.put(f"projectSharePayloads/{key}", {"payload": "{}"}) for key in keys])
            assert [item["key"] for item in call("list")] == [detached, *keys]
            call("list", status=422, after=keys[-1])
            record.draft.total_usable_fuel_gal = 75
            save()
            call("issue", status=409, **params)
            db.commit([db.put(owner, dict(active, state="DELETING"), create=False)])
            call("read", None, 404, key=detached)
            assert call("purge") == {}
            for key in [detached, *keys]:
                assert db.get(f"projectShares/{key}") is None
                assert db.get(f"projectSharePayloads/{key}") is None
        finally:
            server.shutdown()
