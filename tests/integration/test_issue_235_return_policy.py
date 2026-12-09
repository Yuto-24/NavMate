"""Agreed OMARU return: real geometry, separate descent clock, parent boundary at ARITA."""

import json
from pathlib import Path

import pytest

from autonavlog.application.arrival import ARITA_COORDINATE
from autonavlog.domain.calculation import CalculationOutcome
from autonavlog.local import LocalApplication
from autonavlog.nav.geodesy import geodesic_leg

ROOT = Path(__file__).resolve().parents[2]
INPUT = json.loads((ROOT / "tests/fixtures/issue_117_ftd.json").read_text())["confirm"]


@pytest.mark.parametrize("mode", ["line", "map"])
@pytest.mark.parametrize("via_arita", [False, True])
@pytest.mark.parametrize("explicit_umk", [False, True])
@pytest.mark.parametrize("rate", [500, 1000])
def test_return_completion_geometry_descent_and_restore(
    mode, via_arita, explicit_umk, rate, monkeypatch
):
    monkeypatch.setattr("autonavlog.web.facade.build_rjfm_inbound_guidance", lambda *a, **k: None)
    local = LocalApplication(ROOT / "data")
    # Explicit input locations differ slightly from masters and must be retained.
    umk = (
        (31.985237767624444, 131.42439852046251)
        if explicit_umk
        else (31.982164, 131.431643)
    )
    arita = (
        (ARITA_COORDINATE[0] + 0.0001, ARITA_COORDINATE[1] + 0.0001)
        if via_arita
        else ARITA_COORDINATE
    )
    points = [
        ("RJFO", 33.47949406702627, 131.7371201529664),
        ("ENROUTE", 32.7, 131.6),
        ("小丸", 32.16255070087476, 131.47036916946163),
        *([("手動UMK", *umk)] if explicit_umk else []),
        *([("有田", *arita)] if via_arita else []),
        ("RJFM", 31.8772222222, 131.4486111111),
    ]
    try:
        request = {**INPUT, "candidate_kind": mode, "descent_rate_fpm": rate}
        if mode == "line":
            coordinates = " ".join(f"{lon},{lat},0" for _, lat, lon in points)
            labels = "".join(
                f"<Placemark><name>{name}</name><Point><coordinates>{lon},{lat},0</coordinates></Point></Placemark>"
                for name, lat, lon in points[1:-1]
            )
            kml = f'<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><LineString><coordinates>{coordinates}</coordinates></LineString></Placemark>{labels}</Document></kml>'
            local.dispatch("importRoute", {"filename": "return.kml", "kml_text": kml})
        else:
            request["map_points"] = [
                {
                    "name": name,
                    "latitude_deg": lat,
                    "longitude_deg": lon,
                    "airport_id": name if name in {"RJFO", "RJFM"} else None,
                }
                for name, lat, lon in points
            ]
        confirmed = json.loads(local.dispatch("confirmRoute", request))
        p = confirmed["project"]
        assert len(p["route_nodes"]) == 6
        assert [s["phase"] for s in p["sections"]] == [
            "CLIMB", "CRUISE", "CRUISE", "DESCENT", "VISUAL_ARRIVAL",
        ]
        nodes = p["route_nodes"][1:]
        assert (nodes[2]["latitude_deg"], nodes[2]["longitude_deg"]) == umk
        assert (nodes[3]["latitude_deg"], nodes[3]["longitude_deg"]) == arita
        assert nodes[3]["role"] == "VISUAL_REPORTING_POINT"
        if mode == "line":
            assert nodes[1]["name"] == "小丸"
            if explicit_umk:
                assert nodes[2]["name"] == "手動UMK"
            if via_arita:
                assert nodes[3]["name"] == "有田"
        descent_input = confirmed["altitudeGuidance"]["sections"][-2]
        assert descent_input["inputMode"] == "RJFM_INBOUND_UMK_TO_ARITA_FIXED"
        assert descent_input["fixedAltitudeFtMsl"] == 4500
        assert not descent_input["appliesToCruisingAltitudeInput"]
        assert not descent_input["requiresReview"]
        assert descent_input["candidateAltitudesFtMsl"] == []
        update = {
            key: INPUT[key]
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
            visual_reporting_point_node_id=nodes[3]["id"],
            descent_rate_fpm=rate,
        )
        if via_arita and explicit_umk:
            update.update(
                arrival_altitude_mode="MANUAL_NON_STANDARD_ENTRY",
                manual_vrep_altitude_ft_msl=2500,
                manual_vrep_reason="retained manual input",
            )
        local.dispatch("updateProject", update)
        calculated = json.loads(local.dispatch("calculate"))
        assert calculated["readiness"]["calculationIsCurrent"]
        assert "FLIGHT_PHASE_SEQUENCE_INVALID" not in {
            issue["code"] for issue in calculated["outcome"]["issues"]
        }
        for issues in (calculated["outcome"]["issues"], calculated["readiness"]["issues"]):
            assert "RJFM_INBOUND_DIRECT_DISTANCE_SHORTFALL" not in {
                issue["code"] for issue in issues
            }
        outcome = CalculationOutcome.model_validate_json(json.dumps(calculated["outcome"]))
        profile = calculated["verticalProfile"]
        assert profile is not None
        profile_descent = [s for s in profile["segments"] if s["phase"] == "DESCENT"]
        assert profile_descent[0]["points"][0]["altitude_ft_msl"] == 4500
        assert profile_descent[-1]["points"][-1]["altitude_ft_msl"] == pytest.approx(1500)
        assert (
            profile_descent[-1]["points"][-1]["elapsed_seconds"]
            - profile_descent[0]["points"][0]["elapsed_seconds"]
        ) == pytest.approx(360 if rate == 500 else 180)
        visual_arrival = [s for s in profile["segments"] if s["phase"] == "VISUAL_ARRIVAL"]
        assert visual_arrival[0]["points"][0] == profile_descent[-1]["points"][-1]
        assert visual_arrival[-1]["points"][-1]["altitude_ft_msl"] == pytest.approx(
            calculated["project"]["metadata"]["ui_state"][
                "reference_data_snapshot"
            ]["destination_airport"]["elevation_ft_msl"]
        )
        if via_arita and explicit_umk:
            assert (
                calculated["project"]["metadata"]["ui_state"]["arrival_plan"][
                    "manual_vrep_altitude_ft_msl"
                ]
                == 2500
            )
            assert outcome.arrival_altitude.adopted_altitude_ft_msl == 1500
        descent = [
            z
            for z in outcome.sections
            if z.performance_metadata.get("type") == "rjfm_inbound_operational_descent"
        ]
        assert sum(z.zone_ete_seconds.adopted() for z in descent) == pytest.approx(
            360 if rate == 500 else 180
        )
        assert sum(z.section_fuel_gal.adopted() for z in descent) == pytest.approx(
            1.2 if rate == 500 else 0.6
        )
        assert all(z.performance_metadata["target_altitude_ft_msl"] == 1500 for z in descent)
        assert all(z.performance_metadata["deceleration_duration_seconds"] == 0 for z in descent)
        assert sum(
            z.zone_distance_nm.adopted() / z.ground_speed_kt.adopted() * 3600 for z in descent
        ) != pytest.approx(360 if rate == 500 else 180)
        rows = outcome.display_rows
        inbound, arrival = [r for r in rows if r.row_type == "PHYSICAL_LEG_SUMMARY"][-2:]
        assert (str(inbound.from_node_id), str(inbound.to_node_id)) == (
            nodes[1]["id"],
            nodes[3]["id"],
        )
        assert (str(arrival.from_node_id), str(arrival.to_node_id)) == (
            nodes[3]["id"],
            nodes[4]["id"],
        )
        assert inbound.tc.state == inbound.mc.state == "BLANK"
        inbound_children = [
            r
            for r in rows[inbound.sequence + 1 : arrival.sequence]
            if r.row_type == "CALCULATION_ZONE"
        ]
        arrival_children = [
            r for r in rows[arrival.sequence + 1 :] if r.row_type == "CALCULATION_ZONE"
        ]
        assert [str(c.section_id) for c in inbound_children] == [
            s["id"] for s in p["sections"][2:4]
        ]
        assert arrival_children == []
        # The final visual section uses the usual summary and airport information row.
        course_rows = [*inbound_children, arrival]
        for row, start, end in zip(course_rows, nodes[1:-1], nodes[2:], strict=True):
            geometry = geodesic_leg(
                start["latitude_deg"],
                start["longitude_deg"],
                end["latitude_deg"],
                end["longitude_deg"],
            )
            zone = next(z for z in outcome.sections if z.sequence == row.source_result_sequence)
            assert zone.zone_distance_nm.adopted() == pytest.approx(geometry.distance_nm)
            assert row.tc.effective_value == pytest.approx(geometry.initial_true_course_deg)
            assert row.mc.effective_value == pytest.approx(zone.magnetic_course_deg.adopted())
        for field in ("distance", "ete", "fuel"):
            assert float(getattr(inbound, field).text.split(" / ")[0]) == pytest.approx(
                sum(float(getattr(c, field).text) for c in inbound_children)
            )
        assert inbound_children[-1].pa.effective_value == 1500
        info = [r for r in outcome.display_rows if r.row_type == "DESTINATION_INFO"]
        assert len(info) == 1
        assert [r for r in rows[arrival.sequence + 1 :] if r.to_name == "RJFM"] == info
        assert info[0].to_name == "RJFM"
        assert info[0].pa.effective_value == pytest.approx(
            visual_arrival[-1]["points"][-1]["altitude_ft_msl"]
        )
        assert all(
            getattr(info[0], field).state == "BLANK" for field in ("distance", "ete", "fuel")
        )
        assert info[0].toat.effective_value is not None
        restored = json.loads(local.dispatch("bootstrap", calculated["workingRecovery"]))
        assert restored["readiness"]["calculationIsCurrent"]
        assert restored["project"]["route_nodes"] == calculated["project"]["route_nodes"]
        assert restored["outcome"] == calculated["outcome"]
        assert restored["verticalProfile"] == profile
        local.dispatch("updateProject", {**update, "total_usable_fuel_gal": 89})
        recalculated = json.loads(local.dispatch("calculate"))
        assert recalculated["readiness"]["calculationIsCurrent"]
        assert len(recalculated["project"]["route_nodes"]) == 6
    finally:
        local.close()


@pytest.mark.parametrize("version, seconds", [("V1", 420), ("V2", 360), ("V3", 360)])
def test_explicit_arita_legacy_result_becomes_stale(monkeypatch, version, seconds):
    from unittest.mock import patch

    from autonavlog.domain.planning import RjfmInboundPlan

    monkeypatch.setattr("autonavlog.web.facade.build_rjfm_inbound_guidance", lambda *a, **k: None)
    local = LocalApplication(ROOT / "data")
    try:
        # Keep prior calculations readable but stale under the new input contract.
        old = (
            "RJFM_INBOUND_OMARU_UMK_VREP_V1" if version == "V1"
            else f"RJFM_INBOUND_OMARU_UMK_ARITA_{version}"
        )
        with (
            patch("autonavlog.application.project_fingerprints.RJFM_INBOUND_RULE_VERSION", old),
            patch("autonavlog.application.calculation_service.CalculationService._omaru_approach_index",
                  return_value=None),
            patch(
                "autonavlog.application.rjfm_inbound_plan.RjfmInboundPlan",
                side_effect=lambda **kw: RjfmInboundPlan(rule_version=old, **kw),
            ),
            patch(
                "autonavlog.application.calculation_service.is_arita_node",
                return_value=version != "V1",
            ),
        ):
            INBOUND_KML = (
                (ROOT / "tests/fixtures/issue_125_inbound.kml")
                .read_text()
                .replace(
                    "131.48740082335098,31.786185910330968", "131.3535165268158,31.94977931375621"
                )
                .replace("SHIRAHAMA", "ARITA")
            )
            local.dispatch("importRoute", {"filename": "old.kml", "kml_text": INBOUND_KML})
            state = json.loads(local.dispatch("confirmRoute", INPUT))
            update = {
                key: INPUT[key]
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
                visual_reporting_point_node_id=state["project"]["route_nodes"][-2]["id"],
            )
            local.dispatch("updateProject", update)
            saved = json.loads(local.dispatch("calculate"))
            assert saved["readiness"]["calculationIsCurrent"]
            old_descent = [
                z
                for z in saved["outcome"]["sections"]
                if z["performance_metadata"].get("type") == "rjfm_inbound_operational_descent"
            ]
            assert old_descent[0]["performance_metadata"]["planned_duration_seconds"] == seconds
        restored = json.loads(local.dispatch("bootstrap", saved["workingRecovery"]))
        assert not restored["readiness"]["calculationIsCurrent"]
        assert restored["outcome"]["sections"] == saved["outcome"]["sections"]
        current = json.loads(local.dispatch("calculate"))
        assert current["readiness"]["calculationIsCurrent"]
        descent = [
            z
            for z in current["outcome"]["sections"]
            if z["performance_metadata"].get("type") == "rjfm_inbound_operational_descent"
        ]
        assert descent[0]["performance_metadata"]["planned_duration_seconds"] == 360
    finally:
        local.close()
