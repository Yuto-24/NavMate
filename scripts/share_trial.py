from __future__ import annotations

import json
from collections.abc import Callable
from http.client import HTTPConnection, HTTPException
from typing import Any

from autonavlog.application.readiness_service import ReadinessService
from autonavlog.web.migration_remote import request_json
from autonavlog.web.project_share import ProjectShares
from scripts.static_ops.migration_firestore import Firestore


def reserve(reads: int, writes: int, deletes: int, issued_bytes: int,
            headroom: int, maintenance: bool) -> bool:
    conn = HTTPConnection("127.0.0.1", 17957, timeout=2)
    try:
        units = [reads, writes, deletes, issued_bytes, headroom, maintenance]
        conn.request("POST", "/", json.dumps(units),
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        return response.status == 200 and response.read(5) == b"true"
    except (OSError, HTTPException):
        return False
    finally:
        conn.close()


def trial_shares(project: str, emulator: str, readiness: ReadinessService,
                 now: Callable[[], int]) -> ProjectShares:
    db = Firestore(project, emulator=emulator)  # type: ignore[no-untyped-call]

    def post(path: str, body: dict[str, Any]) -> Any:
        return request_json(db.base + path, body, "owner")

    return ProjectShares(project, post, readiness, now, reserve)
