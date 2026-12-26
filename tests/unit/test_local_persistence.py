from __future__ import annotations

import copy
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from autonavlog.domain.project import Project
from autonavlog.local_persistence import migrate_record


def record():
    project = Project(
        name="durable",
        flight_date="2026-09-15",
        planned_departure_time_jst="2026-09-15T09:00:00+09:00",
        departure_airport_id="RJFM",
        destination_airport_id="RJFT",
        total_usable_fuel_gal=90,
        default_variation_deg_east=-8,
    ).model_dump(mode="json")
    return {
        "schemaVersion": 2,
        "id": project["id"],
        "token": str(uuid4()),
        "checkpoint": None,
        "draft": project,
        "lastCalculation": None,
        "updatedAt": datetime.now(UTC).isoformat(),
    }


def test_old_schema_migration_is_pure_and_validated():
    original = record()
    original["schemaVersion"] = 1
    del original["updatedAt"]
    before = copy.deepcopy(original)
    migrated = migrate_record(original)
    assert migrated.schemaVersion == 2
    assert migrated.updatedAt == migrated.draft.updated_at
    assert original == before


@pytest.mark.parametrize("draft", [None, [], {}, {"id": "invalid"}])
def test_malformed_v1_draft_fails_model_validation(draft):
    with pytest.raises(ValidationError):
        migrate_record({**record(), "schemaVersion": 1, "draft": draft})


def test_run_only_project_migrates_to_msm_without_mutating_source():
    original = record()
    original["draft"]["schema_version"] = 4
    original["draft"].pop("selected_forecast_model", None)
    original["draft"]["selected_forecast_run_id"] = "20260915000000"
    before = copy.deepcopy(original)
    migrated = migrate_record(original)
    assert migrated.draft.schema_version == 5
    assert migrated.draft.selected_forecast_model == "MSM"
    assert migrated.draft.selected_forecast_run_id == "20260915000000"
    assert original == before


def test_gsm_round_trip_keeps_model_separate_from_run():
    original = record()
    original["draft"]["selected_forecast_model"] = "GSM"
    original["draft"]["selected_forecast_run_id"] = "20260915000000"
    restored = migrate_record(migrate_record(original).model_dump(mode="json"))
    assert restored.draft.selected_forecast_model == "GSM"
    assert restored.draft.selected_forecast_run_id == "20260915000000"


@pytest.mark.parametrize(
    "damage", ["version", "identity", "checkpoint", "draft", "owner", "calculation"]
)
def test_migration_or_corruption_failure_never_modifies_original(damage):
    original = record()
    if damage == "version":
        original["schemaVersion"] = 999
    elif damage == "identity":
        original["id"] = str(uuid4())
    elif damage == "checkpoint":
        original["checkpoint"] = copy.deepcopy(original["draft"])
        original["checkpoint"]["revision"] += 1
    elif damage == "draft":
        original["draft"] = {"id": original["id"]}
    elif damage == "owner":
        original["draft"]["metadata"]["web_owner_id"] = "legacy"
    else:
        original["lastCalculation"] = {"calculation_fingerprint": "bad"}
    before = copy.deepcopy(original)
    with pytest.raises((ValidationError, ValueError)):
        migrate_record(original)
    assert original == before
    assert migrate_record(record()).schemaVersion == 2


@pytest.mark.parametrize("seconds", [0, 14, 999])
def test_durable_cut_projection_preserves_plan_and_is_readable_by_old_clients(seconds):
    fixture = Path(__file__).resolve().parents[1] / "fixtures/schema4/ftd.json"
    original = json.loads(fixture.read_text())
    model = migrate_record(original)
    assert model.lastCalculation is not None
    for row in model.lastCalculation.outcome.display_rows:
        row.thirty_degree_cut_seconds = seconds
    before = model.model_dump(mode="python")
    expected = model.lastCalculation.model_dump(mode="json")
    for row in expected["outcome"]["display_rows"]:
        row["thirty_degree_cut_seconds"] = None
    serialized = model.model_dump(mode="json")
    assert serialized["lastCalculation"] == expected
    assert json.loads(model.model_dump_json()) == serialized
    assert model.model_dump(mode="python") == before
    assert migrate_record(serialized).model_dump(mode="json") == serialized


@pytest.mark.parametrize("target", ["draft", "checkpoint", "lastCalculation"])
@pytest.mark.parametrize("coordinates", [(91, 130.0), (32.0, -181), (float("nan"), 130.0)])
def test_durable_airport_coordinates_are_validated_without_changing_original(target, coordinates):
    if target == "lastCalculation":
        fixture = Path(__file__).resolve().parents[1] / "fixtures/schema4/ftd.json"
        original = json.loads(fixture.read_text())
        project = original["lastCalculation"]["project"]
    else:
        original = record()
        if target == "checkpoint":
            original["checkpoint"] = copy.deepcopy(original["draft"])
        project = original[target]

    latitude, longitude = coordinates
    project["metadata"].setdefault("ui_state", {})["reference_data_snapshot"] = {
        "departure_airport": {"latitude_deg": latitude, "longitude_deg": longitude},
    }
    before = copy.deepcopy(original)
    with pytest.raises(ValidationError, match="invalid coordinates: departure_airport"):
        migrate_record(original)
    assert original == before

    project["metadata"]["ui_state"]["reference_data_snapshot"]["departure_airport"] = {
        "latitude_deg": 32.0, "longitude_deg": 130.0,
    }
    assert migrate_record(original).id.hex == original["id"].replace("-", "")


def test_original_airport_coordinate_metadata_is_validated_when_present():
    original = record()
    original["draft"]["metadata"]["web_original_destination_coordinate"] = [32.0, -181.0]
    with pytest.raises(
        ValidationError, match="invalid coordinates: web_original_destination_coordinate"
    ):
        migrate_record(original)


def test_unconfirmed_route_round_trip_preserves_work_and_calculation():
    fixture = Path(__file__).resolve().parents[1] / "fixtures/schema4/ftd.json"
    saved = migrate_record(json.loads(fixture.read_text())).model_dump(mode="json")
    assert "routeDraft" not in saved
    project = saved["draft"]
    node = min(project["route_nodes"], key=lambda item: item["sequence"])
    start = {
        "id": "start", "original_node_id": node["id"], "name": node["name"],
        "airport_id": project["departure_airport_id"],
        "latitude_deg": node["latitude_deg"], "longitude_deg": node["longitude_deg"],
    }
    point = {
        "id": "wp-1", "name": "WP1", "airport_id": None, "name_source": "GENERATED",
        "latitude_deg": 32, "longitude_deg": 131,
    }
    for points in ([], [start], [start, point]):
        payload = {**saved, "routeDraft": points}
        assert json.loads(migrate_record(payload).model_dump_json()) == payload

    for invalid in (
        [point], [start, start], [start, {**start, "id": "second"}],
        [{**start, "original_node_id": str(uuid4())}],
        [start, {**point, "latitude_deg": 95}], [start, {**point, "focus": True}],
        [start, *({**point, "id": str(i)} for i in range(500))],
    ):
        with pytest.raises(ValidationError):
            migrate_record({**saved, "routeDraft": invalid})
