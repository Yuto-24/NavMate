from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from .migration_remote import GoogleIdentity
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

    @property
    def public(self) -> bool:
        return self.action in ("read", "check")

    def execute(self, shares: ProjectShares, identity: GoogleIdentity | None) -> tuple[int, Any]:
        try:
            if self.public:
                return 200, shares.read(self.key or "", check=self.action == "check")
            if not identity or not self.account:
                return 401, {}
            if self.action == "issue" and self.project and self.token:
                return 200, shares.issue(identity, self.account, self.project, self.token,
                                         self.expiry, self.deleteWithProject)
            if self.action == "list":
                return 200, shares.listing(identity, self.account)
            if self.action == "revoke" and self.key:
                shares.revoke(identity, self.account, self.key)
            elif self.action == "reconcile" and self.projects:
                shares.reconcile(identity, self.account, self.projects)
            elif self.action == "purge":
                shares.purge(identity, self.account, self.project)
            else:
                return 400, {}
            return 200, {}
        except ShareBudgetExceeded:
            return 429, {}
        except (LookupError, PermissionError):
            return 404, {}
        except ValueError:
            return 409, {}
