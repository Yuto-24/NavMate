"""Observe actual job completion for HTTP result tests, independently of runner speed."""
import asyncio
from typing import Any
from unittest.mock import patch

import httpx
from fastapi import FastAPI


async def calculated_state(app: FastAPI, client: httpx.AsyncClient) -> dict[str, Any]:
    executor = app.state.calculation_jobs._executor
    submit = executor.submit
    futures = []

    def track_submission(*args):
        future = submit(*args)
        futures.append(future)
        return future

    with patch.object(executor, "submit", side_effect=track_submission):
        created = await client.post("/api/calculation-jobs")
    assert created.status_code == 202, created.text
    job = created.json()
    assert job["status"] in {"queued", "preparing_weather", "calculating", "succeeded"}
    assert 0 <= job["progress_percent"] <= 100
    assert job["progress_message"]
    (submitted,) = futures
    await asyncio.wrap_future(submitted)
    response = await client.get(f"/api/calculation-jobs/{job['job_id']}")
    assert response.status_code == 200, response.text
    finished = response.json()
    assert finished["status"] == "succeeded", finished
    assert finished["progress_percent"] == 100
    assert finished["progress_message"]
    return finished["state"]
