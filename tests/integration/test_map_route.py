"""Map creation feeds the existing Project and Calculation contracts without KML."""

import base64
import io
import json
import zipfile
from pathlib import Path
from uuid import uuid4

import pytest

from autonavlog.domain.calculation import Issue
from autonavlog.domain.enums import FlightPhase, IssueSeverity
from autonavlog.domain.project import ManualWindOverride
from autonavlog.local import LocalApplication
from autonavlog.web.models import ConfirmRouteRequest, WorkingRecovery

ROOT = Path(__file__).resolve().parents[2]
INPUT = json.loads((ROOT / "tests/fixtures/issue_117_ftd.json").read_text())


def point(name, lat=32.1, lon=130.3, airport=None):
    return dict(name=name, latitude_deg=lat, longitude_deg=lon, airport_id=airport)


def payload(points):
    return {**INPUT["confirm"], "candidate_kind": "map", "map_points": points}


@pytest.fixture
def local():
    app = LocalApplication(ROOT / "data")
    yield app
    app.close()


def calculate_map_route(local, import_candidate):
    # Same physical route as the established KML golden; labels do not drive calculation.
    points = [
        point("FROM", airport="RJFM"),
        point("WP1", 32.1156353433264, 130.3376784271216),
        point("WP2", 32.89346338383958, 130.5368732463333),
        point("WP3", 33.02960582095061, 130.4440880275259),
        point("TO", airport="RJFS"),
    ]
    if import_candidate:
        imported = json.loads(local.dispatch("importRoute", {
            "filename": "route.kml",
            "kml_text": (ROOT / "tests/fixtures/issue_43_golden.kml").read_text(),
        }))
        candidate = imported["import"]["candidates"][0]
        assert candidate["departureAirportId"] == "RJFM"
        assert candidate["destinationAirportId"] == "RJFS"
        # Exercise the parser DTO -> map confirmation geometry used by #176.
        points = [
            {**point(name or f"WP{index}", latitude, longitude),
             "name_source": "IMPORTED" if name else "GENERATED"}
            for index, ((latitude, longitude), name) in enumerate(zip(
                candidate["routeCoordinates"], candidate["routeNames"], strict=True,
            ))
        ]
        points[0]["airport_id"] = candidate["departureAirportId"]
        points[-1]["airport_id"] = candidate["destinationAirportId"]
    state = json.loads(local.dispatch("confirmRoute", payload(points)))
    project = state["project"]
    assert [node["role"] for node in project["route_nodes"]] == [
        "AIRPORT",
        "ROUTE_POINT",
        "ROUTE_POINT",
        "VISUAL_REPORTING_POINT",
        "DESTINATION",
    ]
    assert project["route_nodes"][0]["name"] == "RJFM"
    if import_candidate:
        assert [node["name"] for node in project["route_nodes"]] == [
            "RJFM", "米ノ津", "玉名", "大牟田", "RJFS",
        ]
        assert all(node["name_source"] == "IMPORTED" for node in project["route_nodes"][1:-1])
    assert project["metadata"]["web_import_filename"] is None
    if not import_candidate:
        assert state["workingRecovery"]["import_result"] is None
    update = {
        key: INPUT["confirm"][key]
        for key in (
            "flight_date",
            "departure_time_jst",
            "weather_mode",
            "ftd_weather",
            "default_variation_deg_east",
        )
    }
    update.update(
        total_usable_fuel_gal=90,
        selected_pattern_altitude_ft_msl=1000,
        visual_reporting_point_node_id=project["route_nodes"][-2]["id"],
        sections=[
            dict(section_id=section["id"], phase=section["phase"], planned_altitude_ft_msl=altitude)
            for section, altitude in zip(project["sections"], INPUT["altitudes"], strict=True)
        ],
    )
    local.dispatch("updateProject", update)
    calculated = json.loads(local.dispatch("calculate"))
    golden = json.loads((ROOT / "tests/fixtures/issue_117_ftd_golden.json").read_text())
    assert calculated["outcome"]["summary"] == golden["summary"]
    assert calculated["readiness"]["calculationIsCurrent"]
    assert calculated["workingRecovery"]["last_calculation"] is not None
    return calculated, update


@pytest.mark.parametrize("import_candidate", [False, True])
def test_map_route_planning_calculation_and_hydration(local, import_candidate):
    calculated, _ = calculate_map_route(local, import_candidate)
    project = calculated["project"]
    unchanged = json.loads(local.dispatch("confirmRoute", edit_payload(project)))
    assert unchanged["project"] == calculated["project"]
    assert unchanged["outcome"] == calculated["outcome"]
    assert (unchanged["workingRecovery"]["last_calculation"]
            == calculated["workingRecovery"]["last_calculation"])
    changed_request = edit_payload(calculated["project"])
    changed_request["map_points"].pop(2)
    changed = json.loads(local.dispatch("confirmRoute", changed_request))
    assert not changed["readiness"]["calculationIsCurrent"]
    assert (changed["workingRecovery"]["last_calculation"]
            == calculated["workingRecovery"]["last_calculation"])
    restored = json.loads(local.dispatch("bootstrap", calculated["workingRecovery"]))
    assert restored["project"]["id"] == project["id"]
    assert restored["outcome"] == calculated["outcome"]

    rename = edit_payload(restored["project"])
    rename["map_points"][1]["user_name"] = project["route_nodes"][1]["name"] + " / 北"
    rename["map_points"][2]["user_name"] = "訓練地点2"
    renamed = json.loads(local.dispatch("confirmRoute", rename))
    assert renamed["readiness"]["calculationIsCurrent"]
    assert renamed["project"]["sections"] == restored["project"]["sections"]
    assert renamed["outcome"]["summary"] == calculated["outcome"]["summary"]
    for index, name in [(1, project["route_nodes"][1]["name"] + " / 北"), (2, "訓練地点2")]:
        original = restored["project"]["route_nodes"][index]
        assert renamed["project"]["route_nodes"][index] == {
            **original, "name": name, "name_source": "USER",
        }
        assert any(
            row["to_node_id"] == original["id"] and row["to_name"].startswith(name)
            for row in renamed["outcome"]["display_rows"]
        )

    recovery = renamed["workingRecovery"]
    assert recovery["last_calculation"] == calculated["workingRecovery"]["last_calculation"]
    for outcome in (recovery["outcome"], recovery["last_calculation"]["outcome"]):
        reopened = json.loads(local.dispatch("bootstrap", {**recovery, "outcome": outcome}))
        assert reopened["outcome"] == renamed["outcome"]
        assert reopened["workingRecovery"]["last_calculation"] == recovery["last_calculation"]


@pytest.mark.parametrize("reorder", [False, True])
def test_draft_name_in_stale_nav_log_preserves_calculation(local, reorder):
    calculated, update = calculate_map_route(local, False)
    project = calculated["project"]
    edit = edit_payload(project)
    points = edit["map_points"]
    points[1]["user_name"] = "訓練地点"
    if reorder:
        points[1], points[2] = points[2], points[1]
    else:
        update["sections"][0]["planned_altitude_ft_msl"] += 2000
        local.dispatch("updateProject", update)
    changed = json.loads(local.dispatch("confirmRoute", edit))
    assert not changed["readiness"]["calculationIsCurrent"]
    assert "RECALCULATION_REQUIRED" in {item["code"] for item in changed["readiness"]["issues"]}
    assert changed["workingRecovery"]["last_calculation"] == (
        calculated["workingRecovery"]["last_calculation"]
    )
    assert changed["outcome"]["summary"] == calculated["outcome"]["summary"]
    for outcome in (changed["outcome"], changed["workingRecovery"]["outcome"]):
        assert any(
            row["to_node_id"] == project["route_nodes"][1]["id"] and row["to_name"] == "訓練地点"
            for row in outcome["display_rows"]
        )


def test_renamed_intermediate_airport_becomes_arrival(local):
    project = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"), {**point("RJFO", airport="RJFO"), "user_name": "通過空港"},
        point("TO", airport="RJFS"),
    ])))["project"]
    via = project["route_nodes"][1]
    assert via["name"] == "通過空港"
    edit = edit_payload(project)
    edit["map_points"].pop()
    edit["map_points"][-1]["airport_id"] = "RJFO"
    changed = json.loads(local.dispatch("confirmRoute", edit))["project"]
    arrival = changed["route_nodes"][-1]
    assert arrival["name"] == "RJFO"
    assert arrival["name_source"] == "GENERATED"
    for field in ("id", "latitude_deg", "longitude_deg"):
        assert arrival[field] == via[field]


def test_direct_airports_and_repeated_airport_occurrences(local):
    state = json.loads(
        local.dispatch(
            "confirmRoute", payload([point("FROM", airport="RJFM"), point("TO", airport="RJFO")])
        )
    )
    assert len(state["project"]["route_nodes"]) == 2
    assert state["project"]["metadata"]["ui_state"]["arrival_plan"] is None
    local.dispatch(
        "bootstrap",
        {
            "version": 1,
            "project": None,
            "outcome": None,
            "destination_wind": None,
            "import_result": None,
            "import_filename": None,
        },
    )
    state = json.loads(
        local.dispatch(
            "confirmRoute",
            payload(
                [
                    point("FROM", airport="RJFM"),
                    point("via", airport="RJFO"),
                    point("WP1"),
                    point("via", airport="RJFO"),
                    point("TO", airport="RJFM"),
                ]
            ),
        )
    )
    nodes = state["project"]["route_nodes"]
    assert len(nodes) == 5
    assert nodes[1]["name"] == nodes[3]["name"] == "RJFO"
    assert nodes[1]["id"] != nodes[3]["id"]


@pytest.mark.parametrize("entry", ["map", "edit", "kml", "kmz", "stale", "blocked", "fuel_caution"])
def test_two_leg_route_calculation_and_recovery_without_phase_edits(local, entry, monkeypatch):
    points = [
        point("FROM", airport="RJFO"),
        point("VREP", 33.029605, 130.444088),
        point("TO", airport="RJFS"),
    ]
    if entry in {"kml", "kmz"}:
        kml = (
            '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString>'
            '<coordinates>131.737,33.479,0 130.444088,33.029605,0 '
            '130.302,33.15,0</coordinates></LineString></Placemark></kml>'
        )
        if entry == "kmz":
            content = io.BytesIO()
            with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("doc.kml", kml)
            request = {"filename": "two-leg.kmz",
                       "content_base64": base64.b64encode(content.getvalue()).decode()}
        else:
            request = {"filename": "two-leg.kml", "kml_text": kml}
        imported = json.loads(local.dispatch("importRoute", request))
        candidate = imported["import"]["candidates"][0]
        points = [point(f"P{index}", lat, lon)
                  for index, (lat, lon) in enumerate(candidate["routeCoordinates"])]
        points[0]["airport_id"] = candidate["departureAirportId"]
        points[-1]["airport_id"] = candidate["destinationAirportId"]
    if entry == "edit":
        original = json.loads(local.dispatch("confirmRoute", payload([
            points[0], point("TURN", 33.4, 131.1), *points[1:],
        ])))
        request = edit_payload(original["project"])
        request["map_points"].pop(1)
    else:
        request = payload(points)
    state = json.loads(local.dispatch("confirmRoute", request))
    project = state["project"]
    assert [section["phase"] for section in project["sections"]] == [
        "CLIMB", "VISUAL_ARRIVAL",
    ]
    update = {
        **{key: INPUT["confirm"][key] for key in (
            "flight_date", "departure_time_jst", "weather_mode", "ftd_weather",
            "default_variation_deg_east",
        )},
        "total_usable_fuel_gal": 1 if entry == "fuel_caution" else 90,
        "selected_pattern_altitude_ft_msl": 1000,
        "visual_reporting_point_node_id": project["route_nodes"][1]["id"],
        "sections": [
            {
                "section_id": section["id"],
                "planned_altitude_ft_msl": 6500 if index == 0 else 2500,
                # Older clients may send a phase. It no longer controls the basis.
                **({"phase": "CRUISE"} if entry == "stale" else {}),
            }
            for index, section in enumerate(project["sections"])
        ],
    }
    local.dispatch("updateProject", update)
    calculated = json.loads(local.dispatch("calculate"))
    assert calculated["readiness"]["calculationIsCurrent"]
    if entry == "fuel_caution":
        assert any(
            issue["code"] == "INSUFFICIENT_FUEL" and issue["severity"] == "WARNING"
            for issue in calculated["outcome"]["issues"]
        )
        assert local.session.last_calculation is not None
        plan = json.loads(local.dispatch("seaPlan"))
        assert len(plan["intervals"]) == 1
        cropped = plan["intervals"][0]
        assert (cropped["from_name"], cropped["to_name"]) == ("RCA", "EOC")
        key = cropped["key"]
        evaluated = json.loads(local.dispatch("updateSea", {
            "project_id": project["id"],
            "geometry_key": plan["geometry_key"],
            "terrain": {key: {
                "complete": True, "evaluated": True, "maximum_m": 610,
                "required": 1, "valid": 1,
            }},
        }))
        assert key in evaluated["project"]["metadata"]["sea"]["records"]
        recalculated = json.loads(local.dispatch("calculate"))
        assert key in recalculated["project"]["metadata"]["sea"]["records"]
        restored = json.loads(local.dispatch("bootstrap", recalculated["workingRecovery"]))
        assert key in restored["project"]["metadata"]["sea"]["records"]
        assert restored["sea"]["intervals"] == evaluated["sea"]["intervals"]
        assert local.session.last_calculation is not None
        return
    assert [zone["phase"] for zone in calculated["outcome"]["sections"]] == [
        "CLIMB", "CRUISE", "DESCENT", "VISUAL_ARRIVAL",
    ]
    assert calculated["verticalProfile"] is not None
    assert len(calculated["project"]["route_nodes"]) == 3
    assert len(calculated["project"]["sections"]) == 2
    sea_intervals = calculated["sea"]["intervals"]
    assert [(item["from_name"], item["to_name"]) for item in sea_intervals] == [("RCA", "EOC")]
    cruise = calculated["outcome"]["sections"][1]
    assert sea_intervals[0]["coordinates"] == [
        [cruise["from_longitude_deg"], cruise["from_latitude_deg"]],
        [cruise["to_longitude_deg"], cruise["to_latitude_deg"]],
    ]
    assert [row["row_type"] for row in calculated["outcome"]["display_rows"]].count(
        "PHYSICAL_LEG_SUMMARY",
    ) == 2
    restored = json.loads(local.dispatch("bootstrap", calculated["workingRecovery"]))
    assert restored["project"] == calculated["project"]
    assert restored["outcome"] == calculated["outcome"]
    assert restored["verticalProfile"] == calculated["verticalProfile"]
    assert restored["sea"] == calculated["sea"]
    assert restored["readiness"]["calculationIsCurrent"]
    recalculated = json.loads(local.dispatch("calculate"))
    assert recalculated["outcome"]["summary"] == calculated["outcome"]["summary"]
    assert recalculated["outcome"]["fuel_plan"] == calculated["outcome"]["fuel_plan"]
    assert recalculated["verticalProfile"] == calculated["verticalProfile"]


    # A rename, unchanged autosave and explicit recalculation must retain the
    # cropped terrain rather than silently replacing it with unevaluated data.
    interval = recalculated["sea"]["intervals"][0]
    evaluated = json.loads(local.dispatch("updateSea", {
        "project_id": project["id"],
        "geometry_key": recalculated["sea"]["geometry_key"],
        "terrain": {interval["key"]: {
            "complete": True, "evaluated": True, "maximum_m": 610,
            "required": 1, "valid": 1,
        }},
    }))
    expected = evaluated["sea"]["intervals"][0]
    assert expected["terrain"]["evaluated"]
    for action, request in [
        ("renameRouteNode", {"node_id": project["route_nodes"][1]["id"], "name": "訓練地点"}),
        ("updateProject", update),
        ("updateAndRecalculate", update),
    ]:
        result = json.loads(local.dispatch(action, request))
        assert result["readiness"]["calculationIsCurrent"], action
        assert result["sea"]["intervals"] == [expected], action

    def stored_terrain():
        assert local.session.project is not None
        return local.session.project.metadata["sea"]["records"]

    key = interval["key"]
    if entry == "stale":
        stale = json.loads(local.dispatch("updateProject", {**update, "total_usable_fuel_gal": 87}))
        assert not stale["readiness"]["calculationIsCurrent"]
        assert key not in {item["key"] for item in stale["sea"]["intervals"]}
        assert key in stored_terrain(), "fuel-only autosave removed cropped terrain"
        local.dispatch("bootstrap", stale["workingRecovery"])
        assert key in stored_terrain(), "reload removed cropped terrain"
        acquired = json.loads(local.dispatch("seaPlan"))
        local.dispatch("updateSea", {
            "project_id": project["id"], "geometry_key": acquired["geometry_key"],
            "terrain": {acquired["intervals"][0]["key"]: {
                "complete": True, "evaluated": True, "maximum_m": 950,
                "required": 1, "valid": 1,
            }},
        })
        assert key in stored_terrain(), "full-route preflight update removed cropped terrain"
    elif entry == "blocked":
        assert local.session.outcome is not None
        blocked = local.session.outcome.model_copy(update={
            "sections": [],
            "issues": [Issue(code="FORECAST_PREPARE_FAILED", severity=IssueSeverity.BLOCKER,
                             message="Forecast unavailable")],
        })
        with monkeypatch.context() as patch:
            patch.setattr(local.app, "_calculate_outcome", lambda *args, **kwargs: (blocked, None))
            failed = json.loads(local.dispatch("calculate"))
        assert failed["readiness"]["calculationIsCurrent"]
        assert local.session.outcome is not None and not local.session.outcome.sections
        assert key in stored_terrain(), "blocked recalculation removed cropped terrain"
        local.dispatch("bootstrap", failed["workingRecovery"])
        assert key in stored_terrain(), "reload after blocked recalculation removed cropped terrain"

    if entry in {"stale", "blocked"}:
        retried = json.loads(local.dispatch("updateAndRecalculate", update))
        assert retried["readiness"]["calculationIsCurrent"]
        assert retried["sea"]["intervals"] == [expected]
        edited = edit_payload(retried["project"])
        edited["map_points"][1]["longitude_deg"] += 0.08
        local.dispatch("confirmRoute", edited)
        assert key not in stored_terrain(), "changed leg retained its old terrain record"


@pytest.mark.parametrize(
    "points",
    [
        [],
        [point("FROM", airport="RJFM")],
        [point("WP1"), point("TO", airport="RJFM")],
        [point("FROM", airport="RJFM"), point("WP1")],
        [point("FROM", airport="RJFM"), point("bad", float("nan")), point("TO", airport="RJFO")],
    ],
)
def test_invalid_map_routes_rejected(points):
    with pytest.raises(ValueError):
        ConfirmRouteRequest.model_validate(payload(points))


def test_map_route_preserves_every_click_including_consecutive_airports(local):
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"), point("repeat", airport="RJFM"),
        point("WP1"), point("WP2"),
        point("via", airport="RJFO"), point("return", airport="RJFM"),
        point("TO", airport="RJFO"), point("repeat TO", airport="RJFO"),
    ])))
    nodes = state["project"]["route_nodes"]
    assert [node["name"] for node in nodes] == [
        "RJFM", "RJFM", "WP1", "WP2", "RJFO", "RJFM", "RJFO", "RJFO",
    ]
    assert len({node["id"] for node in nodes}) == 8


def test_identical_airports_rejected_before_creating_project(local):
    from autonavlog.web.facade import WebApplicationError
    with pytest.raises(WebApplicationError) as failure:
        local.dispatch("confirmRoute", payload([
            point("FROM", airport="RJFM"), point("TO", airport="RJFM"),
        ]))
    assert failure.value.code == "ROUTE_INCOMPLETE"
    assert json.loads(local.dispatch("bootstrap"))["project"] is None


def test_map_reference_slots_keep_generated_provenance(local):
    from autonavlog.storage.rjfm_reference import RjfmReferencePack
    pack = RjfmReferencePack.from_directory(ROOT / "data/reference/rjfm")
    umk = pack.points["UMK"].position
    omaru = pack.points["OMARU"].position
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"),
        point("WP1", float(umk.latitude_deg), float(umk.longitude_deg)),
        point("WP2", float(omaru.latitude_deg), float(omaru.longitude_deg)),
        point("TO", airport="RJFO"),
    ])))
    nodes = state["project"]["route_nodes"]
    assert [node["name"] for node in nodes][1:3] == ["UMK", "OMARU"]
    assert all(node["name_source"] == "GENERATED" for node in nodes)
    assert all(node["source"] != "KML/KMZ Point" for node in nodes)


def test_exact_arbitrary_destination_coordinate_does_not_snap_or_drop(local):
    destination = local.app.airports.get("RJFO")
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"),
        point("WP1", float(destination.latitude_deg), float(destination.longitude_deg)),
        point("TO", airport="RJFO"),
    ])))
    assert [node["name"] for node in state["project"]["route_nodes"]] == ["RJFM", "WP1", "RJFO"]


def reference_point():
    snapshot = json.loads((ROOT / "data/reference/vrep.json").read_text())[0]
    return {
        **point(snapshot["name"], snapshot["latitude_deg"], snapshot["longitude_deg"]),
        "reference_snapshot": snapshot,
    }


def test_reference_occurrences_snapshots_save_reload_and_master_independence(local):
    selected = reference_point()
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFC"), selected, selected,
        point("WP1", 30.5, 130.5), selected, point("TO", airport="RJFG"),
    ])))
    nodes = state["project"]["route_nodes"]
    assert len(nodes) == 6
    occurrences = [node for node in nodes if node["reference_snapshot"]]
    assert len({node["id"] for node in occurrences}) == 3
    assert all(node["reference_snapshot"] == selected["reference_snapshot"] for node in occurrences)
    # A saved snapshot may be older than today's catalog; hydration must never resolve it anew.
    recovery = state["workingRecovery"]
    for node in recovery["project"]["route_nodes"]:
        if node["reference_snapshot"]:
            node["reference_snapshot"]["source"]["effective_date"] = "2000-01-01"
    restored = json.loads(local.dispatch("bootstrap", recovery))
    restored_nodes = restored["project"]["route_nodes"]
    assert [node["id"] for node in restored_nodes] == [node["id"] for node in nodes]
    for node in restored_nodes:
        if node["reference_snapshot"]:
            assert node["reference_snapshot"]["source"]["effective_date"] == "2000-01-01"
            assert node["latitude_deg"] == selected["latitude_deg"]
            assert node["longitude_deg"] == selected["longitude_deg"]


@pytest.mark.parametrize("change", [
    {"airport_id": "RJFC"}, {"latitude_deg": 1}, {"name": "wrong"},
    {"longitude_deg": 1},
])
def test_reference_snapshot_mismatch_rejected(change):
    with pytest.raises(ValueError):
        ConfirmRouteRequest.model_validate(payload([
            point("FROM", airport="RJFC"), {**reference_point(), **change},
            point("TO", airport="RJFG"),
        ]))


def test_reference_cannot_be_an_endpoint():
    selected = reference_point()
    for points in ([selected, point("TO", airport="RJFG")],
                   [point("FROM", airport="RJFC"), selected]):
        with pytest.raises(ValueError):
            ConfirmRouteRequest.model_validate(payload(points))


def edit_payload(project):
    nodes = sorted(project["route_nodes"], key=lambda node: node["sequence"])
    points = [
        dict(
            point(
                node["name"],
                node["latitude_deg"],
                node["longitude_deg"],
                project["departure_airport_id"]
                if index == 0
                else project["destination_airport_id"]
                if index == len(nodes) - 1
                else None,
            ),
            original_node_id=node["id"],
        )
        for index, node in enumerate(nodes)
    ]
    return dict(payload(points), edit_project_id=project["id"])


def test_route_edit_noop_keeps_project_and_last_calculation(local):
    state = json.loads(
        local.dispatch(
            "confirmRoute",
            payload(
                [
                    point("FROM", airport="RJFO"),
                    point("WP1"),
                    point("WP2", 32.3, 130.5),
                    point("TO", airport="RJFS"),
                ]
            ),
        )
    )
    before = state["project"]
    after = json.loads(local.dispatch("confirmRoute", edit_payload(before)))
    assert after["project"] == before
    assert (
        after["workingRecovery"]["last_calculation"] == state["workingRecovery"]["last_calculation"]
    )


def test_route_edit_preserves_unchanged_directed_sections_and_their_checkpoints(local):
    state = json.loads(
        local.dispatch(
            "confirmRoute",
            payload(
                [
                    point("FROM", airport="RJFO"),
                    point("WP1"),
                    point("WP2", 32.3, 130.5),
                    point("TO", airport="RJFS"),
                ]
            ),
        )
    )
    sections = state["project"]["sections"]
    state = json.loads(
        local.dispatch(
            "replaceCheckPoints",
            {
                "check_points": [
                    dict(
                        name=f"CP{index}",
                        latitude_deg=32.2,
                        longitude_deg=130.4,
                        linked_section_id=section["id"],
                    )
                    for index, section in enumerate(sections)
                ]
            },
        )
    )
    before = state["project"]
    request = edit_payload(before)
    request["map_points"].pop(2)
    after = json.loads(local.dispatch("confirmRoute", request))["project"]
    assert after["id"] == before["id"]
    assert after["flight_date"] == before["flight_date"]
    assert after["total_usable_fuel_gal"] == before["total_usable_fuel_gal"]
    assert after["sections"][0] == before["sections"][0]
    assert after["sections"][1]["id"] not in {section["id"] for section in before["sections"]}
    assert [reference["name"] for reference in after["visual_references"]] == ["CP0"]


@pytest.mark.parametrize("invalid", ["project", "unknown_node", "duplicate_node"])
def test_route_edit_rejects_wrong_identity_without_mutation(local, invalid):
    from uuid import uuid4

    from autonavlog.web.facade import WebApplicationError

    before = json.loads(
        local.dispatch(
            "confirmRoute",
            payload(
                [
                    point("FROM", airport="RJFO"),
                    point("WP1"),
                    point("TO", airport="RJFS"),
                ]
            ),
        )
    )["project"]
    request = edit_payload(before)
    if invalid == "project":
        request["edit_project_id"] = str(uuid4())
    elif invalid == "unknown_node":
        request["map_points"][1]["original_node_id"] = str(uuid4())
    else:
        request["map_points"][1]["original_node_id"] = request["map_points"][0]["original_node_id"]
    with pytest.raises(WebApplicationError):
        local.dispatch("confirmRoute", request)
    assert json.loads(local.dispatch("bootstrap"))["project"] == before


def test_noop_edit_preserves_explicit_no_vrep_policy(local):
    request = payload([
        point("FROM", airport="RJFO"), point("WP1"), point("TO", airport="RJFS"),
    ])
    request["use_penultimate_as_vrep"] = False
    before = json.loads(local.dispatch("confirmRoute", request))["project"]
    reconfirm = edit_payload(before)
    reconfirm["use_penultimate_as_vrep"] = True
    after = json.loads(local.dispatch("confirmRoute", reconfirm))["project"]
    assert after == before
    assert after["metadata"]["ui_state"]["arrival_plan"] is None


def test_existing_long_name_survives_reload_noop_and_rebuild(local):
    local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFO"), point("WP1"),
        point("WP2", 32.3, 130.5), point("TO", airport="RJFS"),
    ]))
    long_name = "既存" * 100
    local.session.project.route_nodes[1].name = long_name
    state = json.loads(local.dispatch("bootstrap"))
    restored = json.loads(local.dispatch("bootstrap", state["workingRecovery"]))
    before = restored["project"]
    assert before["route_nodes"][1]["name"] == long_name
    assert json.loads(local.dispatch("confirmRoute", edit_payload(before)))["project"] == before
    request = edit_payload(before)
    request["map_points"].pop(2)
    after = json.loads(local.dispatch("confirmRoute", request))["project"]
    assert after["route_nodes"][1]["name"] == long_name
    assert after["route_nodes"][1]["id"] == before["route_nodes"][1]["id"]


@pytest.mark.parametrize("identity", ["none", "unknown", "existing"])
def test_long_new_names_cannot_borrow_original_identity(local, identity):
    from uuid import uuid4

    from autonavlog.web.facade import WebApplicationError

    before = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFO"), point("WP1"), point("TO", airport="RJFS"),
    ])))["project"]
    request = edit_payload(before)
    request["map_points"][1]["name"] = "x" * 101
    if identity == "none":
        request["map_points"][1].pop("original_node_id")
    elif identity == "unknown":
        request["map_points"][1]["original_node_id"] = str(uuid4())
    with pytest.raises((ValueError, WebApplicationError)):
        local.dispatch("confirmRoute", request)
    assert json.loads(local.dispatch("bootstrap"))["project"] == before


def test_fresh_map_cannot_use_forged_identity_for_long_name(local):
    from uuid import uuid4

    from autonavlog.web.facade import WebApplicationError

    points = [point("FROM", airport="RJFO"), point("x" * 101), point("TO", airport="RJFS")]
    with pytest.raises(ValueError):
        ConfirmRouteRequest.model_validate(payload(points))
    points[1]["original_node_id"] = str(uuid4())
    with pytest.raises(WebApplicationError):
        local.dispatch("confirmRoute", payload(points))
    assert json.loads(local.dispatch("bootstrap"))["project"] is None


@pytest.mark.parametrize("departure_origin", ["AIRPORT", "VOR"])
def test_route_edit_keeps_reference_occurrences_and_departure_origin(local, departure_origin):
    selected = reference_point()
    request = payload([
        point("FROM", airport="RJFM"), selected, selected,
        point("WP1", 32.5, 131.5), point("TO", airport="RJFO"),
    ])
    request["departure_origin"] = departure_origin
    initial = json.loads(local.dispatch("confirmRoute", request))
    project = initial["project"]
    edit = edit_payload(project)
    edit["departure_origin"] = departure_origin
    for selected_point, node in zip(edit["map_points"], project["route_nodes"], strict=True):
        selected_point["reference_snapshot"] = node["reference_snapshot"]
    unchanged = json.loads(local.dispatch("confirmRoute", edit))
    assert unchanged["project"] == project
    edit["map_points"].insert(-1, reference_point())
    changed = json.loads(local.dispatch("confirmRoute", edit))["project"]
    assert changed["route_nodes"][0] == project["route_nodes"][0]
    assert (changed["metadata"]["ui_state"]["departure_vor"]
            == project["metadata"]["ui_state"]["departure_vor"])
    assert changed["route_nodes"][1:3] == project["route_nodes"][1:3]
    assert changed["route_nodes"][-2]["reference_snapshot"] == selected["reference_snapshot"]
    assert len({node["id"] for node in changed["route_nodes"]}) == len(changed["route_nodes"])


def test_draft_names_follow_occurrences_and_keep_reference_snapshots(local):
    selected = reference_point()
    initial = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"), selected, {**selected, "user_name": "  訓練地点  "},
        {**point("RJFO", airport="RJFO"), "user_name": "通過空港"},
        point("TO", airport="RJFS"),
    ])))
    project = initial["project"]
    nodes = project["route_nodes"]
    assert nodes[1]["name"] == selected["name"]
    assert nodes[2]["name"] == "訓練地点"
    assert nodes[2]["name_source"] == "USER"
    assert nodes[2]["reference_snapshot"] == selected["reference_snapshot"]
    assert nodes[3]["name"] == "通過空港"
    edit = edit_payload(project)
    points = edit["map_points"]
    for index in (1, 2):
        points[index]["reference_snapshot"] = selected["reference_snapshot"]
    points[1]["user_name"] = "別名"
    points[1], points[2] = points[2], points[1]
    changed = json.loads(local.dispatch("confirmRoute", edit))
    restored = json.loads(local.dispatch("bootstrap", changed["workingRecovery"]))
    after = restored["project"]["route_nodes"]
    assert after[1] == {**nodes[2], "sequence": 1}
    assert after[2] == {**nodes[1], "sequence": 2, "name": "別名", "name_source": "USER"}


@pytest.mark.parametrize("index,name", [(0, "始点"), (-1, "終点"), (1, "   "), (1, "点" * 101)])
def test_invalid_draft_rename(index, name):
    points = [point("FROM", airport="RJFM"), reference_point(), point("TO", airport="RJFO")]
    points[index]["user_name"] = name
    with pytest.raises(ValueError):
        ConfirmRouteRequest.model_validate(payload(points))


def test_route_edit_preserves_user_renamed_reference_snapshot(local):
    selected = reference_point()
    initial = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFM"), selected, point("TO", airport="RJFO"),
    ])))
    node = initial["project"]["route_nodes"][1]
    renamed = json.loads(local.dispatch("renameRouteNode", {
        "node_id": node["id"], "name": "訓練地点",
    }))
    project = renamed["project"]
    edit = edit_payload(project)
    edit["map_points"][1]["reference_snapshot"] = node["reference_snapshot"]
    unchanged = json.loads(local.dispatch("confirmRoute", edit))
    assert unchanged["project"] == project
    malformed = json.loads(json.dumps(edit))
    malformed["map_points"][1]["name"] = "偽装"
    with pytest.raises(ValueError, match="更新対象の経路点の情報が正しくありません。"):
        local.dispatch("confirmRoute", malformed)


def test_route_edit_promoted_airport_uses_saved_vor_before_matching_legs(local):
    initial = json.loads(local.dispatch("confirmRoute", {
        **payload([point("FROM", airport="RJOB"), point("again", airport="RJOB"),
                   point("CP", 34.5, 133.5), point("TO", airport="RJFO")]),
        "departure_origin": "VOR",
    }))
    project = initial["project"]
    edit = edit_payload(project)
    edit["departure_origin"] = "VOR"
    edit["map_points"].pop(0)
    edit["map_points"][0]["airport_id"] = "RJOB"
    changed = json.loads(local.dispatch("confirmRoute", edit))["project"]
    vor = project["metadata"]["ui_state"]["departure_vor"]
    first = changed["route_nodes"][0]
    assert ((first["latitude_deg"], first["longitude_deg"])
            == (vor["latitude_deg"], vor["longitude_deg"]))
    assert first["name"] == vor["identifier"]
    assert first["id"] != project["route_nodes"][1]["id"]
    assert changed["sections"][0]["id"] != project["sections"][1]["id"]
    assert changed["metadata"]["ui_state"]["departure_vor"] == vor


def test_route_edit_keeps_adopted_airports_across_catalog_updates(local):
    initial = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJOB"), point("CP", 34.5, 133.5),
        point("TO", airport="RJFO"),
    ])))
    recovery = initial["workingRecovery"]
    project = recovery["project"]
    adopted = project["metadata"]["ui_state"]["reference_data_snapshot"]
    for index, side in [(0, "departure_airport"), (-1, "destination_airport")]:
        project["route_nodes"][index]["latitude_deg"] += 0.001
        adopted[side]["latitude_deg"] = project["route_nodes"][index]["latitude_deg"]
        adopted[side]["source_revision"] = "adopted-older-catalog"
    adopted["destination_airport"]["pattern_altitude_ft_msl"] = 2300
    restored = json.loads(local.dispatch("bootstrap", recovery))
    project = restored["project"]
    edit = edit_payload(project)
    unchanged = json.loads(local.dispatch("confirmRoute", edit))
    assert unchanged["project"] == project
    edit["map_points"].insert(-1, point("new", 34.0, 133.0))
    changed = json.loads(local.dispatch("confirmRoute", edit))["project"]
    assert changed["route_nodes"][0] == project["route_nodes"][0]
    assert changed["route_nodes"][-1]["id"] == project["route_nodes"][-1]["id"]
    assert changed["metadata"]["ui_state"]["reference_data_snapshot"] == adopted
    arrival = changed["metadata"]["ui_state"]["arrival_plan"]
    assert arrival["selected_pattern_altitude_ft_msl"] == 2300
    assert changed["sections"][-1]["planned_altitude_ft_msl"] >= 2300


@pytest.mark.parametrize("middle", [1, 2, 3])
def test_appending_destination_reassigns_arrival_tail_without_losing_planning(local, middle):
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFO"),
        *[point(f"WP{i}", 33.3 - i * 0.1, 131.5 - i * 0.1) for i in range(middle)],
        point("TO", airport="RJFS"),
    ])))
    before = state["project"]
    request = edit_payload(before)
    request["map_points"][-1]["airport_id"] = "RJFS"
    request["map_points"].append(point("new TO", airport="RJFK"))
    after = json.loads(local.dispatch("confirmRoute", request))["project"]
    phases = [section["phase"] for section in after["sections"]]
    assert phases == ["CLIMB", *(["CRUISE"] * (middle - 1)), "DESCENT", "VISUAL_ARRIVAL"]
    for old, retained in zip(before["sections"], after["sections"], strict=False):
        assert retained["id"] == old["id"]
        assert retained["planned_altitude_ft_msl"] == old["planned_altitude_ft_msl"]
        for key, value in old.items():
            if key != "phase":
                assert retained[key] == value
    calculated = json.loads(local.dispatch("calculate"))
    assert not any(issue["code"] == "FLIGHT_PHASE_SEQUENCE_INVALID"
                   for issue in calculated["outcome"]["issues"])


def test_issue350_return_reconfirmation_and_edit_keep_dedicated_descent(local, monkeypatch):
    monkeypatch.setattr("autonavlog.web.facade.build_rjfm_inbound_guidance", lambda *a, **k: None)
    local.dispatch("confirmRoute", {
        **payload([
            point("FROM", airport="RJFO"), point("ENROUTE", 32.7, 131.6),
            point("OMARU", 32.16255070087476, 131.47036916946163),
            point("TO", airport="RJFM"),
        ]),
        "total_usable_fuel_gal": 90,
        "all_leg_altitude_ft_msl": 4500,
    })
    calculated = json.loads(local.dispatch("calculate"))
    assert calculated["readiness"]["calculationIsCurrent"]
    project = calculated["project"]
    unchanged = json.loads(local.dispatch("confirmRoute", edit_payload(project)))
    assert unchanged["project"] == project
    assert unchanged["readiness"]["calculationIsCurrent"]
    edit = edit_payload(project)
    edit["map_points"][1]["latitude_deg"] += 0.01
    changed = json.loads(local.dispatch("confirmRoute", edit))
    assert not changed["readiness"]["calculationIsCurrent"]
    assert [s["phase"] for s in changed["project"]["sections"]] == [
        "CLIMB", "CRUISE", "CRUISE", "DESCENT", "VISUAL_ARRIVAL",
    ]
    assert changed["project"]["sections"][-3:] == project["sections"][-3:]
    assert changed["outcome"]["sections"] == calculated["outcome"]["sections"]
    recalculated = json.loads(local.dispatch("calculate"))
    assert recalculated["readiness"]["calculationIsCurrent"]
    assert "FLIGHT_PHASE_SEQUENCE_INVALID" not in {
        i["code"] for i in recalculated["outcome"]["issues"]
    }


def test_legacy_phase_assignment_is_normalized_without_rewriting_last_calculation(local):
    local.dispatch("confirmRoute", payload([
        point("FROM", airport="RJFO"),
        point("TURN", 33.25, 131.2),
        point("VREP", 33.029605, 130.444088),
        point("TO", airport="RJFS"),
    ]))
    project = local.session.project
    local.dispatch("replaceCheckPoints", {"check_points": [{
        "name": "CP", "latitude_deg": 33.36, "longitude_deg": 131.45,
        "linked_section_id": str(project.sections[0].id),
    }]})
    calculated = json.loads(local.dispatch("calculate"))

    recovery = WorkingRecovery.model_validate(calculated["workingRecovery"])
    assert recovery.project is not None and recovery.last_calculation is not None
    last = recovery.last_calculation
    for legacy in (recovery.project, last.project):
        first = legacy.sections[0]
        first.phase = FlightPhase.CRUISE
        first.manual_tas_kt = 145.0
        first.manual_temperature_c = 12.0
        first.manual_wind_direction_deg = 270
        first.manual_wind_speed_kt = 11.0
        # A phase-specific component takes precedence over the scalar fallback.
        first.manual_wind_by_phase[FlightPhase.CRUISE] = ManualWindOverride(speed_kt=15)
    ui = local.session.readiness_service.ui_state(last.project)
    last.calculation_fingerprint = local.session.readiness_service.fingerprints(
        last.project, last.outcome, ui
    ).calculation_input
    for legacy in (recovery.project, last.project):
        legacy.metadata["ui_state"]["calculated_against_fingerprint"] = last.calculation_fingerprint
    saved = recovery.model_dump(mode="json")

    restored = json.loads(local.dispatch("bootstrap", saved))
    active = restored["project"]
    assert not restored["readiness"]["calculationIsCurrent"]
    assert restored["workingRecovery"]["last_calculation"] == saved["last_calculation"]
    assert active["route_nodes"] == saved["project"]["route_nodes"]
    assert active["visual_references"] == saved["project"]["visual_references"]
    assert active["ftd_weather"] == saved["project"]["ftd_weather"]
    for after, before in zip(active["sections"], saved["project"]["sections"], strict=True):
        assert after["id"] == before["id"]
        assert after["planned_altitude_ft_msl"] == before["planned_altitude_ft_msl"]
    first = active["sections"][0]
    assert first["phase"] == "CLIMB"
    assert first["manual_tas_kt_by_phase"] == {"CRUISE": 145}
    assert first["manual_temperature_c_by_phase"] == {"CRUISE": 12}
    assert first["manual_wind_by_phase"] == {
        "CRUISE": {"direction_deg_from": 270, "speed_kt": 15},
    }
    assert all(first[key] is None for key in (
        "manual_tas_kt", "manual_temperature_c", "manual_wind_direction_deg",
        "manual_wind_speed_kt",
    ))
    reopened = json.loads(local.dispatch("bootstrap", restored["workingRecovery"]))
    assert reopened["project"] == active
    recalculated = json.loads(local.dispatch("calculate"))
    assert recalculated["readiness"]["calculationIsCurrent"]
    assert any(zone["phase"] == "DESCENT" for zone in recalculated["outcome"]["sections"])


@pytest.mark.parametrize("destination, expected", [("RJCB", 1500), ("RJCC", 1100), ("RJFT", 1700)])
def test_national_pattern_and_legacy_project(local, destination, expected):
    origin = "RJCB" if destination == "RJCC" else "RJCC"
    airport = local.app.reference_catalog.airports[destination]
    points = [
        point(origin, airport=origin),
        point("VREP", airport.latitude_deg + 0.06, airport.longitude_deg),
        point(destination, airport=destination),
    ]
    request = payload(points)
    if destination == "RJCC":
        request["flight_date"] = "2030-01-01"
    state = json.loads(local.dispatch("confirmRoute", request))
    ui = state["project"]["metadata"]["ui_state"]
    assert ui["arrival_plan"]["selected_pattern_altitude_ft_msl"] == expected
    assert ui["arrival_plan"]["selected_pattern_altitude_source"] == "AUTOMATIC"
    if destination == "RJFT":
        return
    recovery = state["workingRecovery"]
    old = recovery["project"]["metadata"]["ui_state"]
    old["arrival_plan"].update(
        selected_pattern_altitude_ft_msl=None, selected_pattern_altitude_source=None,
    )
    recovery["project"]["sections"][-1]["planned_altitude_ft_msl"] = 3000
    restored = json.loads(local.dispatch("bootstrap", recovery))
    assert restored["project"]["sections"][-1]["planned_altitude_ft_msl"] == expected + 500
    result = json.loads(local.dispatch("calculate"))
    assert not [i for i in result["readiness"]["issues"] if i["severity"] == "BLOCKER"]
    assert result["outcome"]["arrival_altitude"]["selected_pattern_altitude_ft_msl"] == expected
    assert 9 < result["outcome"]["sections"][0]["variation_deg_east"]["automatic_value"] < 11
    assert result["workingRecovery"]["last_calculation"] is not None
    warnings = [
        i for i in result["outcome"]["issues"] if i["code"] == "VARIATION_DATE_OUT_OF_RANGE"
    ]
    if destination == "RJCC":
        assert len(warnings) == 1 and "2029-12-31" in warnings[0]["message"]
    else:
        assert not warnings
    old["arrival_plan"].update(
        selected_pattern_altitude_ft_msl=1800, selected_pattern_altitude_source="MANUAL",
    )
    local.dispatch("bootstrap", recovery)
    manual = json.loads(local.dispatch("calculate"))["outcome"]["arrival_altitude"]
    assert manual["selected_pattern_altitude_ft_msl"] == 1800
    assert manual["selected_pattern_altitude_source"] == "MANUAL"


@pytest.mark.parametrize("first, retry", [
    ("2026-09-11", "2030-01-01"), ("2030-01-01", "2026-09-11"),
])
def test_blocked_recalculation_keeps_displayed_variation_notice(local, first, retry):
    state = json.loads(local.dispatch("confirmRoute", {
        **payload([point("RJCC", airport="RJCC"), point("VREP", 42.72, 143.05),
                   point("RJCB", airport="RJCB")]),
        "flight_date": first,
    }))
    previous = json.loads(local.dispatch("calculate"))["outcome"]
    project = state["project"]
    failed = json.loads(local.dispatch("updateAndRecalculate", {
        **{key: INPUT["confirm"][key] for key in (
            "departure_time_jst", "weather_mode", "ftd_weather", "default_variation_deg_east",
        )},
        "flight_date": retry,
        "total_usable_fuel_gal": 90,
        "selected_pattern_altitude_ft_msl": 1500,
        "visual_reporting_point_node_id": project["route_nodes"][1]["id"],
        "sections": [
            {"section_id": section["id"], "planned_altitude_ft_msl": 9000 if i == 0 else 2000}
            for i, section in enumerate(project["sections"])
        ],
    }))
    assert any(i["code"] == "DESCENT_CRUISE_CAS_SOURCE_UNAVAILABLE" and i["severity"] == "BLOCKER"
               for i in failed["outcome"]["issues"])
    assert failed["outcome"]["sections"] == previous["sections"]

    def notices(outcome):
        return [i for i in outcome["issues"] if i["code"] == "VARIATION_DATE_OUT_OF_RANGE"]

    assert bool(notices(previous)) == (first == "2030-01-01")
    assert bool(notices(failed["workingRecovery"]["outcome"])) == (retry == "2030-01-01")
    assert notices(failed["outcome"]) == notices(previous)


def test_duplicate_cp_rejected_before_add_or_edit_is_committed(local):
    state = json.loads(local.dispatch("confirmRoute", payload([
        point("RJCC", airport="RJCC"), point("VREP", 42.72, 143.05),
        point("RJCB", airport="RJCB"),
    ])))
    cp = dict(name="A", latitude_deg=42.75, longitude_deg=142.1,
              linked_section_id=state["project"]["sections"][0]["id"])
    other = dict(cp, name="B", longitude_deg=142.3)
    local.dispatch("replaceCheckPoints", {"check_points": [cp, other]})
    previous = local.session.project.model_copy(deep=True)
    for index, ref in enumerate(previous.visual_references):
        (cp if index == 0 else other)["id"] = str(ref.id)
    for changed in ([cp, other, dict(cp, name="C", id=None)],
                    [cp, dict(other, longitude_deg=cp["longitude_deg"])]):
        with pytest.raises(ValueError, match="Abeam"):
            local.dispatch("replaceCheckPoints", {"check_points": changed})
        assert local.session.project == previous

    # A saved project can already have a collision unrelated to the edited CP.
    legacy = previous.visual_references[0].model_copy(update={"id": uuid4(), "name": "C"})
    local.session.project.visual_references.append(legacy)
    payloads = [cp, dict(other, name="renamed"), dict(cp, id=str(legacy.id), name="C")]
    local.dispatch("replaceCheckPoints", {"check_points": payloads})
    assert local.session.project.visual_references[1].name == "renamed"
