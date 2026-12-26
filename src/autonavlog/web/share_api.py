from __future__ import annotations

from typing import Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictInt

from .migration_remote import FirebaseTokenVerifier
from .project_share import ProjectShares


class ShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["read", "issue", "revoke", "list", "purge"]
    account: str | None = None
    project: UUID | None = None
    token: UUID | None = None
    key: str | None = None
    expiry: Literal["default"] | StrictInt | None = "default"


def share_router(shares: ProjectShares, verifier: FirebaseTokenVerifier) -> APIRouter:
    router = APIRouter()

    @router.post("/project-share")
    def handle(request: ShareRequest, authorization: str = Header("")) -> JSONResponse:
        headers = {"Cache-Control": "no-store"}
        if request.action != "read":
            if not authorization.startswith("Bearer ") or not request.account:
                raise HTTPException(401, headers=headers)
            try:
                identity = verifier.verify(authorization[7:])
            except (ValueError, jwt.InvalidTokenError) as error:
                raise HTTPException(401, headers=headers) from error
        try:
            if request.action == "read":
                return JSONResponse(shares.read(request.key or ""), headers=headers)
            account = request.account
            if not account:
                raise HTTPException(400, headers=headers)
            if request.action == "issue" and request.project and request.token:
                return JSONResponse(shares.issue(identity, account, request.project,
                                                 request.token, request.expiry), headers=headers)
            if request.action == "list" and request.project:
                return JSONResponse(shares.listing(identity, account, request.project),
                                    headers=headers)
            if request.action == "revoke" and request.key:
                shares.revoke(identity, account, request.key)
            elif request.action == "purge":
                shares.purge(identity, account, request.project)
            else:
                raise HTTPException(400, headers=headers)
            return JSONResponse({}, headers=headers)
        except (LookupError, PermissionError) as error:
            raise HTTPException(404, headers=headers) from error
        except ValueError as error:
            raise HTTPException(409, headers=headers) from error

    return router
