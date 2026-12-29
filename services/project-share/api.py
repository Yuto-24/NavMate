from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from urllib.error import HTTPError
from weakref import WeakValueDictionary

from pydantic import ValidationError
from pyodide.ffi import run_sync
from workers import DurableObject, Response

from autonavlog.application.calculation_service import CalculationService
from autonavlog.application.readiness_service import ReadinessService
from autonavlog.performance.repository import PerformanceRepository
from autonavlog.storage.airports import AirportRepository
from autonavlog.storage.reference_data import ReferenceDataCatalogRepository
from autonavlog.storage.rjfm_reference import RjfmReferencePack
from autonavlog.weather.msm_adapter import MsmWeatherProvider
from autonavlog.web.migration_remote import FirebaseTokenVerifier
from autonavlog.web.project_share import ProjectShares, ShareBudgetExceeded
from autonavlog.web.share_operation import ShareRequest


def readiness() -> ReadinessService:
    root = Path(__file__).parent / "data"
    catalog = ReferenceDataCatalogRepository(
        Path("/tmp/navmate"), bundled_default=root / "reference/default",
    ).open_active()
    reference = RjfmReferencePack.from_directory(root / "reference/rjfm")
    calculation = CalculationService(
        AirportRepository.from_reference_catalog(catalog),
        PerformanceRepository.from_directory(root / "performance"),
        expected_rjfm_reference_revision=reference.revision,
        expected_rjfm_reference_content_fingerprint=reference.content_fingerprint,
    )
    return ReadinessService(
        calculation, msm_package_version=MsmWeatherProvider.package_version,
        require_crew_identification=False, require_defaults_review=False,
    )


READY = readiness()


def reply(status, value=None):
    return Response(json.dumps(value if value is not None else {}, ensure_ascii=False,
                               allow_nan=False, separators=(",", ":")), status=status,
                    headers={"Content-Type": "application/json", "Cache-Control": "no-store"})


class ShareAPI(DurableObject):
    async def _post(self, path, body):
        url = f"https://firestore.googleapis.com/v1/{self.shares.root}{path}"
        response = await self.env.FIRESTORE.fetch(
            url, method="POST", body=json.dumps(body, ensure_ascii=False, allow_nan=False),
            headers={"Content-Type": "application/json"}, redirect="manual",
        )
        if response.status != 200:
            raise HTTPError(url, response.status, "Firestore", {}, None)
        return await response.json()

    def __init__(self, ctx, env):
        super().__init__(ctx, env)
        self._read_locks = WeakValueDictionary[str, asyncio.Lock]()
        self.shares = ProjectShares(
            env.PROJECT, lambda path, body: run_sync(self._post(path, body)), READY,
            lambda: time.time_ns() // 1_000_000, self._reserve,
        )

    def _reserve(self, *units):
        return run_sync(self.env.QUOTA.getByName("shares").reserve(*units)) is True

    async def _schedule(self, *, backlog=False):
        delay = 60_000 if backlog else int(self.env.CLEANUP_INTERVAL_MS)
        await self.ctx.storage.setAlarm(self.shares.now() + delay)

    async def alarm(self, *_args):
        await self._schedule()
        try:
            if self.shares.sweep(batch_size=4):
                await self._schedule(backlog=True)
        except ShareBudgetExceeded:
            return

    async def fetch(self, request):
        try:
            envelope = await request.json()
            try:
                operation = ShareRequest.model_validate_json(envelope["body"])
            except ValidationError:
                return reply(422)
            identity = None
            if not operation.public:
                try:
                    claims = envelope["auth"]["claims"]
                    subject = FirebaseTokenVerifier.google_subject(claims)
                    identity = FirebaseTokenVerifier.checked_identity(
                        claims, subject, envelope["auth"]["lookup"],
                    )
                except (ValueError, KeyError, TypeError, AttributeError):
                    return reply(401)
            if operation.action == "issue" and not await self.ctx.storage.getAlarm():
                await self._schedule()
            if operation.action == "read" and operation.key:
                async with self._read_locks.setdefault(operation.key, asyncio.Lock()):
                    return reply(*operation.execute(self.shares, identity))
            return reply(*operation.execute(self.shares, identity, after=envelope["after"]))
        except ShareBudgetExceeded:
            return reply(429)
        except Exception:
            return reply(503)
