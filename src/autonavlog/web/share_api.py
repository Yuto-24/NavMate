from __future__ import annotations

from typing import Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from .migration_remote import FirebaseTokenVerifier
from .project_share import ProjectShares, ShareBudgetExceeded


class ShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["read", "check", "issue", "revoke", "list", "purge", "reconcile"]
    account: str | None = None
    project: UUID | None = None
    projects: list[UUID] | None = Field(default=None, min_length=1, max_length=30)
    token: UUID | None = None
    key: str | None = None
    deleteWithProject: StrictBool = True
    expiry: Literal["default"] | StrictInt | None = "default"


def share_router(shares: ProjectShares, verifier: FirebaseTokenVerifier) -> APIRouter:
    router = APIRouter()

    @router.post("/project-share")
    def handle(request: ShareRequest, authorization: str = Header("")) -> JSONResponse:
        headers = {"Cache-Control": "no-store"}
        if request.action not in ("read", "check"):
            if not authorization.startswith("Bearer ") or not request.account:
                raise HTTPException(401, headers=headers)
            try:
                identity = verifier.verify(authorization[7:])
            except (ValueError, jwt.InvalidTokenError) as error:
                raise HTTPException(401, headers=headers) from error
        try:
            if request.action in ("read", "check"):
                return JSONResponse(shares.read(request.key or "", check=request.action == "check"),
                                    headers=headers)
            account = request.account
            if not account:
                raise HTTPException(400, headers=headers)
            if request.action == "issue" and request.project and request.token:
                return JSONResponse(shares.issue(identity, account, request.project,
                                                 request.token, request.expiry,
                                                 request.deleteWithProject), headers=headers)
            if request.action == "list":
                return JSONResponse(shares.listing(identity, account),
                                    headers=headers)
            if request.action == "revoke" and request.key:
                shares.revoke(identity, account, request.key)
            elif request.action == "reconcile" and request.projects:
                shares.reconcile(identity, account, request.projects)
            elif request.action == "purge":
                shares.purge(identity, account, request.project)
            else:
                raise HTTPException(400, headers=headers)
            return JSONResponse({}, headers=headers)
        except ShareBudgetExceeded as error:
            raise HTTPException(429, headers=headers) from error
        except (LookupError, PermissionError) as error:
            raise HTTPException(404, headers=headers) from error
        except ValueError as error:
            raise HTTPException(409, headers=headers) from error

    return router
