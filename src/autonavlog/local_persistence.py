"""Portable durable Project envelope; no session, owner, or storage driver state."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_serializer,
    model_serializer,
    model_validator,
)

from autonavlog.domain.project import Project
from autonavlog.web.models import MapRoutePoint, WorkingCalculation


class DraftRoutePoint(MapRoutePoint):
    id: str = Field(min_length=1)


class LocalProjectRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schemaVersion: Literal[2]
    id: UUID
    token: UUID
    checkpoint: Project | None
    draft: Project
    routeDraft: list[DraftRoutePoint] | None = Field(default=None, max_length=500)
    lastCalculation: WorkingCalculation | None
    updatedAt: datetime

    @model_serializer(mode="wrap", when_used="json")
    def serialize_record(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        payload: dict[str, Any] = handler(self)
        if self.routeDraft is None:
            payload.pop("routeDraft", None)
        elif "routeDraft" in payload:
            for point, raw in zip(self.routeDraft, payload["routeDraft"], strict=True):
                if point.original_node_id is None:
                    raw.pop("original_node_id", None)
                if "name_source" not in point.model_fields_set:
                    raw.pop("name_source", None)
                if "reference_snapshot" not in point.model_fields_set:
                    raw.pop("reference_snapshot", None)
        return payload

    @field_serializer("lastCalculation", mode="wrap", when_used="json")
    def serialize_last_calculation(
        self, value: WorkingCalculation | None, handler: SerializerFunctionWrapHandler,
    ) -> Any:
        payload = handler(value)
        if payload is not None:
            # CUT is rederived on open. Keep durable/synced records readable by
            # older clients whose row contract rejects zero (and uses total time).
            for row in payload["outcome"]["display_rows"]:
                row["thirty_degree_cut_seconds"] = None
        return payload

    @model_validator(mode="after")
    def validate_identity(self) -> LocalProjectRecord:
        if self.draft.id != self.id:
            raise ValueError("draft identity mismatch")
        if self.routeDraft:
            if not self.routeDraft[0].airport_id:
                raise ValueError("Draft route is missing a departure airport.")
            if len({point.id for point in self.routeDraft}) != len(self.routeDraft):
                raise ValueError("Draft route contains duplicate waypoint IDs.")
            remaining = {node.id for node in self.draft.route_nodes}
            for point in self.routeDraft:
                if point.original_node_id is not None:
                    if point.original_node_id not in remaining:
                        raise ValueError(
                            "Draft route references an unregistered or duplicate original waypoint."
                        )
                    remaining.remove(point.original_node_id)
        if self.checkpoint is not None and (
            self.checkpoint.id != self.id or self.checkpoint.revision != self.draft.revision
        ):
            raise ValueError("checkpoint identity/revision mismatch")
        if self.lastCalculation is not None and self.lastCalculation.project.id != self.id:
            raise ValueError("calculation identity mismatch")
        for project in [
            self.draft,
            self.checkpoint,
            self.lastCalculation.project if self.lastCalculation else None,
        ]:
            if project is not None and "web_owner_id" in project.metadata:
                raise ValueError("local records must not contain server owner identity")
            if project is not None:
                self._validate_airport_coordinates(project)
        return self

    @staticmethod
    def _validate_airport_coordinates(project: Project) -> None:
        # Older records may have no reference snapshot. Only validate the
        # stored coordinates here, not unrelated or versioned UI metadata.
        ui = project.metadata.get("ui_state")
        snapshot = ui.get("reference_data_snapshot") if isinstance(ui, dict) else None
        pairs: list[tuple[str, Any, Any]] = []
        for end in ("departure", "destination"):
            airport = snapshot.get(f"{end}_airport") if isinstance(snapshot, dict) else None
            if isinstance(airport, dict):
                pairs.append(
                    (f"{end}_airport", airport.get("latitude_deg"), airport.get("longitude_deg"))
                )
            key = f"web_original_{end}_coordinate"
            if (original := project.metadata.get(key)) is not None:
                if not isinstance(original, (list, tuple)) or len(original) != 2:
                    raise ValueError(f"invalid {key}")
                pairs.append((key, original[0], original[1]))
        for key, lat, lon in pairs:
            if (
                type(lat) not in (int, float)
                or not -90 <= lat <= 90
                or type(lon) not in (int, float)
                or not -180 <= lon <= 180
            ):
                raise ValueError(f"invalid coordinates: {key}")


def migrate_record(payload: dict[str, Any]) -> LocalProjectRecord:
    # v1 has the same explicit data fields, but uses the draft's update timestamp.
    # Pure conversion; the IndexedDB transaction commits only after full validation.
    candidate = dict(payload)
    if candidate.get("schemaVersion") == 1:
        candidate["schemaVersion"] = 2
        draft = candidate.get("draft")
        candidate["updatedAt"] = draft.get("updated_at") if isinstance(draft, dict) else None
    return LocalProjectRecord.model_validate(candidate)
