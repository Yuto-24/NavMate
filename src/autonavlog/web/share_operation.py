from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from .migration_remote import GoogleIdentity
from .project_share import ProjectShares, ShareBudgetExceeded


class ShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["read", "check", "issue", "revoke", "list", "listPage", "purge", "reconcile"]
    account: str | None = None
    project: UUID | None = None
    projects: list[UUID] | None = Field(default=None, min_length=1, max_length=30)
    token: UUID | None = None
    key: str | None = None
    cursor: str = Field(default="", pattern=r"^(?:[0-9]{16}-[0-9a-f]{32})?$")
    # Accept legacy booleans on the wire only. All shares end with the source.
    deleteWithProject: StrictBool = True
    expiry: Literal["default"] | StrictInt | None = "default"

    @property
    def public(self) -> bool:
        return self.action in ("read", "check")

    def execute(self, shares: ProjectShares, identity: GoogleIdentity | None,
                *, after: str | None = None) -> tuple[int, Any]:
        try:
            if self.public:
                return 200, shares.read(self.key or "", check=self.action == "check")
            if not identity or not self.account:
                return 401, {}
            if self.action == "issue" and self.project and self.token:
                return 200, shares.issue(identity, self.account, self.project, self.token,
                                         self.expiry)
            if self.action in ("revoke", "purge", "reconcile"):
                shares = shares.maintenance()
            if self.action == "revoke" and self.key:
                shares.revoke(identity, self.account, self.key)
                return 200, {}
            if self.action == "listPage":
                return 200, shares.list_page(identity, self.account, self.cursor)
            cursor = after or ""
            links = []
            pages = 0
            while True:
                if self.action == "list":
                    page, cursor = shares.listing(identity, self.account, cursor)
                    links.extend(page)
                elif self.action == "reconcile" and self.projects:
                    cursor = shares.reconcile(identity, self.account, self.projects, cursor)
                elif self.action == "purge":
                    cursor = shares.purge(identity, self.account, self.project, cursor)
                else:
                    return 400, {}
                pages += 1
                # At most six Firestore calls per page leave room for rollback after eight pages.
                if after is not None and (not cursor or pages == 8):
                    return 200, {"items": links, "next": cursor}
                if not cursor:
                    break
            if self.action == "list":
                return 200, sorted(links, key=lambda link: link["issuedAt"], reverse=True)
            return 200, {}
        except ShareBudgetExceeded:
            return 429, {}
        except (LookupError, PermissionError):
            return 404, {}
        except ValueError:
            return 409, {}
