from __future__ import annotations

import jwt
from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import JSONResponse

from .migration_remote import FirebaseTokenVerifier
from .project_share import ProjectShares
from .share_operation import ShareRequest


def share_router(shares: ProjectShares, verifier: FirebaseTokenVerifier) -> APIRouter:
    router = APIRouter()

    @router.post("/project-share")
    def handle(request: ShareRequest, authorization: str = Header("")) -> JSONResponse:
        headers = {"Cache-Control": "no-store"}
        identity = None
        if not request.public and authorization.startswith("Bearer ") and request.account:
            try:
                identity = verifier.verify(authorization[7:])
            except (ValueError, jwt.InvalidTokenError) as error:
                raise HTTPException(401, headers=headers) from error
        status, data = request.execute(shares, identity)
        if status != 200:
            raise HTTPException(status, headers=headers)
        return JSONResponse(data, headers=headers)

    return router
